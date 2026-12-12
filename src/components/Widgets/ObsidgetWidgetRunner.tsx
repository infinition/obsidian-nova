import React, { useEffect, useRef } from 'react';
import type { WebOSAPI } from '../../types';

interface ObsidgetWidgetRunnerProps {
  id: string;
  html?: string;
  css?: string;
  js?: string;
  isEditing: boolean;
  api: WebOSAPI;
  maxWidth?: { value: number; unit: 'percent' | 'pixel' };
  onSizeChange?: (size: { width: number; height: number }) => void;
}

const splitOnDelimiters = (content: string, maxSplits = 3) => {
  const lines = content.split('\n');
  const sections: string[] = [];
  let current: string[] = [];
  let splitCount = 0;
  for (const line of lines) {
    if (line.trim() === '---' && splitCount < maxSplits) {
      sections.push(current.join('\n'));
      current = [];
      splitCount += 1;
    } else {
      current.push(line);
    }
  }
  sections.push(current.join('\n'));
  return sections;
};

const parseCSV = (text: string, delimiter = ',') => {
  if (!text) return [];
  const lines = text.split('\n').filter((line) => line.trim());
  if (lines.length === 0) return [];
  const headers = lines[0].split(delimiter).map((header) => header.trim());
  return lines.slice(1).map((line) => {
    const values = line.split(delimiter);
    const obj: Record<string, string> = {};
    headers.forEach((header, index) => {
      obj[header] = values[index]?.trim() ?? '';
    });
    return obj;
  });
};

const stringifyCSV = (data: Array<Record<string, string>>, delimiter = ',') => {
  if (!data || data.length === 0) return '';
  const headers = Object.keys(data[0]);
  const csvLines = [headers.join(delimiter)];
  data.forEach((row) => {
    csvLines.push(headers.map((header) => row[header]).join(delimiter));
  });
  return csvLines.join('\n');
};

const setElementHtml = (target: HTMLElement, rawHtml: string) => {
  const parsed = new DOMParser().parseFromString(rawHtml, 'text/html');
  const nodes = Array.from(parsed.body.childNodes).map((node) => document.importNode(node, true));
  target.replaceChildren(...nodes);
};

export const ObsidgetWidgetRunner: React.FC<ObsidgetWidgetRunnerProps> = ({
  id,
  html,
  css,
  js,
  isEditing,
  api,
  maxWidth,
  onSizeChange
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const lastInitRef = useRef<{ id: string; html?: string; css?: string; js?: string } | null>(null);
  const resizeRafRef = useRef<number | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const container = containerRef.current;
    if (!container) return;

    const last = lastInitRef.current;
    const isSame =
      last && last.id === id && last.html === html && last.css === css && last.js === js;

    const shadow = container.shadowRoot ?? container.attachShadow({ mode: 'open' });
    if (!isSame) {
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }
      shadow.replaceChildren();
      shadow.adoptedStyleSheets = [];
    }

    let rootElement = shadow.querySelector('[data-root="widget-root"]') as HTMLDivElement | null;
    if (!rootElement) {
      rootElement = document.createElement('div');
      rootElement.setAttribute('data-root', 'widget-root');
    }

    if (!isSame) {
      const sheet = new CSSStyleSheet();
      // MODIFICATION ICI : overflow: hidden pour forcer le calcul JS à gérer la taille
      sheet.replaceSync(`
:host {
  display: block; position: relative; width: 100%; height: 100%;
  box-sizing: border-box; min-width: 0; min-height: 0;
  overflow: hidden;
}
[data-root="widget-root"] > * {
  min-width: 0; min-height: 0;
}
${css || ''}`);
      shadow.adoptedStyleSheets = [sheet];

      setElementHtml(rootElement, (html || '') + '<slot></slot>');
      shadow.appendChild(rootElement);
      lastInitRef.current = { id, html, css, js };
    }

    const instanceId = id;

    if (maxWidth) {
      if (maxWidth.unit === 'percent' && maxWidth.value < 100) {
        container.style.maxWidth = `${maxWidth.value}%`;
        container.classList.add('mx-auto');
      } else if (maxWidth.unit === 'pixel') {
        container.style.maxWidth = `${maxWidth.value}px`;
        container.classList.add('mx-auto');
      } else {
        container.style.removeProperty('max-width');
        container.classList.remove('mx-auto');
      }
    }

    const escapeSelector = (value: string) => {
      if (typeof (window as unknown as { CSS?: { escape?: (val: string) => string } }).CSS?.escape === 'function') {
        return (window as unknown as { CSS: { escape: (val: string) => string } }).CSS.escape(value);
      }
      return value.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
    };

    const findById = (targetId: string) => {
      const selector = `#${escapeSelector(targetId)}`;
      return (
        (rootElement.querySelector(selector) as HTMLElement | null) ||
        (shadow.querySelector(selector) as HTMLElement | null) ||
        (document.getElementById(targetId) as HTMLElement | null)
      );
    };

    const rootProxy = new Proxy(shadow as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (prop === 'getElementById') {
          return (id: string) => findById(id);
        }
        if (prop === 'querySelector') return rootElement.querySelector.bind(rootElement);
        if (prop === 'querySelectorAll') return rootElement.querySelectorAll.bind(rootElement);
        return target[prop as string];
      }
    });

    const documentProxy = {
      getElementById: (id: string) => findById(id),
      querySelector: (selector: string) =>
        rootElement.querySelector(selector) || shadow.querySelector(selector) || document.querySelector(selector),
      querySelectorAll: (selector: string) => rootElement.querySelectorAll(selector),
      addEventListener: document.addEventListener.bind(document),
      removeEventListener: document.removeEventListener.bind(document),
      createElement: document.createElement.bind(document),
      body: document.body,
      head: document.head,
      documentElement: document.documentElement
    };

    const safeWindow = new Proxy(window, {
      get(target, prop) {
        if (prop === 'open') {
          return () => null;
        }
        return (target as Record<string, unknown>)[prop as string];
      }
    });

    const widgetApi = {
      root: rootProxy,
      instanceId,
      app: api.getObsidianApp(),
      document: documentProxy,
      window: safeWindow,
      saveState: async (data: unknown) => {
        await api.saveWidgetState(instanceId, data);
      },
      getState: async () => api.loadWidgetState(instanceId),
      reportInitialSize: (width: number, height: number) => {
        if (width > 0 && height > 0 && onSizeChange) onSizeChange({ width, height });
      },
      requestUrl: api.requestUrl,
      getFrontmatter: async (path?: string) => api.getFrontmatter(path),
      updateFrontmatter: async (data: Record<string, unknown>, path?: string) =>
        api.updateFrontmatter(data, path),
      getFiles: async (extension?: string) => api.getFiles(extension),
      listVaultTree: async () => api.listVaultTree(),
      readFile: async (path: string) => api.readFile(path),
      writeFile: async (path: string, contents: string) => api.writeFile(path, contents),
      parseCSV,
      stringifyCSV,
      getWidgetState: async (widgetId: string, path?: string) => {
        const targetPath = path;
        if (!targetPath) return null;
        const content = await api.readFile(targetPath);
        if (!content) return null;
        const regex = new RegExp('```widget\\s*\\nID:\\s*' + widgetId + '\\s*\\n([\\s\\S]*?)\\n```', 'i');
        const match = content.match(regex);
        if (!match) return null;
        const blockContent = match[1];
        const sections = splitOnDelimiters(blockContent, 3);
        if (sections.length < 4) return null;
        try {
          return JSON.parse(sections[3].trim());
        } catch {
          return null;
        }
      },
      updateWidgetState: async (widgetId: string, data: unknown, path?: string) => {
        const targetPath = path;
        if (!targetPath) return;
        const content = await api.readFile(targetPath);
        if (!content) return;
        const regex = new RegExp(`(` + '```widget\\s*\\nID:\\s*' + widgetId + '\\s*\\n)([\\s\\S]*?)(?=\\n```)', 'i');
        const match = content.match(regex);
        if (!match) return;
        const prefix = match[1];
        const blockContent = match[2];
        const sections = splitOnDelimiters(blockContent, 3);
        const isLinked =
          sections[0]?.includes('ID:') &&
          sections.length >= 2 &&
          !sections[1]?.trim() &&
          (sections.length < 3 || !sections[2]?.trim());
        const finalSections = ['', '', '', ''];
        if (isLinked) {
          finalSections[0] = sections[0];
          finalSections[3] = sections[sections.length - 1];
        } else if (sections.length === 4) {
          finalSections[0] = sections[0];
          finalSections[1] = sections[1];
          finalSections[2] = sections[2];
          finalSections[3] = sections[3];
        } else if (sections.length === 3) {
          finalSections[0] = sections[0];
          finalSections[1] = sections[1];
          finalSections[3] = sections[2];
        } else if (sections.length === 2) {
          finalSections[0] = sections[0];
          finalSections[3] = sections[1];
        } else {
          finalSections[0] = sections[0];
        }
        finalSections[3] = `\n${JSON.stringify(data, null, 2)}\n`;
        const newBlockContent = isLinked
          ? `${finalSections[0].trim()}\n---\n---\n---\n${finalSections[3].trim()}\n`
          : [
            finalSections[0].trim(),
            finalSections[1].trim(),
            finalSections[2].trim(),
            finalSections[3].trim()
          ].join('\n---\n') + '\n';
        const updated = content.replace(match[0], prefix + newBlockContent);
        await api.writeFile(targetPath, updated);
      },
      requestResize: (cols: number, rows: number) => {
        if (api.requestResize) {
          api.requestResize(instanceId, cols, rows);
        }
      },
      getGridInfo: () => {
        if (api.getGridInfo) {
          return api.getGridInfo();
        }
        return { gridCols: 20, gridRowHeight: 60, gap: 16 }; // Fallback
      }
    };

    try {
      const widgetContext: Record<string, unknown> = {};
      const apiProxy = new Proxy(widgetApi, {
        get(target, prop) {
          if (prop in widgetContext) return widgetContext[prop as string];
          if (prop in target) return (target as Record<string, unknown>)[prop as string];
          return (window as unknown as Record<string, unknown>)[prop as string];
        },
        set(target, prop, value) {
          widgetContext[prop as string] = value;
          (target as Record<string, unknown>)[prop as string] = value;
          return true;
        }
      });

      if (js && !isSame) {
        const functionNames: string[] = [];
        const functionRegex = /(?:async\s+)?function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/g;
        let match;
        while ((match = functionRegex.exec(js)) !== null) {
          if (match[1] !== 'init') functionNames.push(match[1]);
        }
        if (js.includes('function init')) functionNames.push('init');
        const functionExports = functionNames
          .map((name) => `if (typeof ${name} === 'function') api.${name} = ${name};`)
          .join('\n');
        const wrappedScript = `
          ${js}
          try { ${functionExports} } catch(e) {}
        `;
        const scriptFn = new Function('api', `with(api) { ${wrappedScript} }`);
        try {
          requestAnimationFrame(() => {
            if (cancelled) return;
            scriptFn(apiProxy);
          });
        } catch (err) {
          console.error(`Obsidget widget "${id}" script error:`, err);
        }
      }

      if (!isSame) {
        const elements = shadow.querySelectorAll('*');
        elements.forEach((el) => {
          const attrs = el.attributes;
          if (!attrs) return;
          for (let i = 0; i < attrs.length; i += 1) {
            const attr = attrs[i];
            if (attr.name.startsWith('on') && attr.name !== 'on') {
              const eventName = attr.name.substring(2);
              const code = attr.value;
              el.addEventListener(eventName, (event) => {
                try {
                  const eventFunc = new Function('api', 'event', `with(api) { ${code} }`);
                  eventFunc(apiProxy, event);
                } catch (err) {
                  console.error(`Obsidget widget "${id}" event error:`, err);
                }
              });
              el.removeAttribute(attr.name);
            }
          }
        });
      }
    } catch (err) {
      console.error(`Obsidget widget "${id}" runtime init failed:`, err);
    }

    const handleLinkClick = (e: Event) => {
      const path = e.composedPath?.() ?? (e.target ? [(e.target as Node)] : []);
      for (let i = 0; i < path.length; i += 1) {
        const el = path[i] as HTMLElement;
        if (el?.tagName !== 'A') continue;
        const href = el.getAttribute?.('href');
        if (!href) continue;
        e.preventDefault();
        const trimmed = href.trim().toLowerCase();
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('//')) {
          e.stopPropagation();
        }
        return;
      }
    };
    container.addEventListener('click', handleLinkClick, true);

    if (!isSame) {
      cleanupRef.current = () => {
        shadow.replaceChildren();
        shadow.adoptedStyleSheets = [];
      };
    }

    return () => {
      cancelled = true;
      container.removeEventListener('click', handleLinkClick, true);
      if (cleanupRef.current) cleanupRef.current();
      cleanupRef.current = null;
    };
  }, [api, css, html, id, js, maxWidth]);

  // --------------- LOGIQUE HYBRIDE : Largeur Auto / Hauteur Manuelle ---------------
  useEffect(() => {
    if (!onSizeChange) return;
    const container = containerRef.current;
    if (!container) return;
    const shadow = container.shadowRoot;
    const rootElement = shadow?.querySelector('[data-root="widget-root"]') as HTMLDivElement | null;
    if (!rootElement) return;
    
    lastSizeRef.current = null;

    // MODIFICATION ICI : Calcul de la taille réelle (Hauteur ET Largeur)
    const getContentSize = () => {
      let maxHeight = rootElement.scrollHeight;
      let maxWidth = rootElement.scrollWidth;

      // On scanne tous les éléments pour trouver le contenu le plus large/haut
      const elements = rootElement.querySelectorAll<HTMLElement>('*');
      elements.forEach((el) => {
        const h = Math.max(el.scrollHeight, el.offsetHeight);
        if (h > maxHeight) maxHeight = h;

        const w = Math.max(el.scrollWidth, el.offsetWidth);
        if (w > maxWidth) maxWidth = w;
      });
      return { width: maxWidth, height: maxHeight };
    };

    const emitSize = (rectOverride?: DOMRectReadOnly) => {
      const rect = rectOverride ?? rootElement.getBoundingClientRect();
      const contentSize = getContentSize();

      // Si resize manuel (rectOverride), on utilise cette taille.
      // Sinon, on prend le MAX entre la taille actuelle de la boîte et le contenu interne.
      // C'est ce qui fait que la poignée "suit" le contenu.
      const width = rectOverride ? rect.width : Math.max(rect.width, contentSize.width);
      const height = rectOverride ? rect.height : Math.max(rect.height, contentSize.height);

      if (width <= 0 || height <= 0) return;
      
      const last = lastSizeRef.current;
      if (last && Math.abs(last.width - width) < 0.5 && Math.abs(last.height - height) < 0.5) return;
      
      lastSizeRef.current = { width, height };
      onSizeChange({ width, height });
    };

    const scheduleEmit = () => {
      if (resizeRafRef.current != null) {
        window.cancelAnimationFrame(resizeRafRef.current);
      }
      resizeRafRef.current = window.requestAnimationFrame(() => {
        resizeRafRef.current = null;
        emitSize();
      });
    };

    scheduleEmit();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry?.contentRect) {
          emitSize(entry.contentRect);
          return;
        }
        scheduleEmit();
      });
      resizeObserver.observe(rootElement);
      // On observe aussi le premier enfant car souvent c'est lui qui change de taille en CSS
      const firstChild = rootElement.firstElementChild as HTMLElement | null;
      if (firstChild) {
        resizeObserver.observe(firstChild);
      }
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => scheduleEmit());
      mutationObserver.observe(rootElement, { childList: true, subtree: true, characterData: true });
    }

    const pollId = window.setInterval(() => {
      emitSize();
    }, 500);

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.clearInterval(pollId);
      if (resizeRafRef.current != null) {
        window.cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
    };
  }, [css, html, id, js, onSizeChange]);

  return (
    <div className="w-full h-full min-w-0 min-h-0 relative">
      <div
        ref={containerRef}
        className="w-full h-full min-w-0 min-h-0 overflow-hidden"
        onPointerDown={(event) => !isEditing && !event.altKey && event.stopPropagation()}
        onTouchStart={(event) => !isEditing && !event.altKey && event.stopPropagation()}
      />
      {isEditing && <div className="absolute inset-0 z-10 bg-transparent cursor-move" />}
    </div>
  );
};