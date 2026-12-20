import React from 'react';
import hljs from 'highlight.js';
import { getLanguageInfo } from '../shared/languageDetect';

const ALLOWED_CLASS_REGEX = /^hljs-[a-z0-9_]+$/i;

function unescapeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Safely parses highlight.js HTML output into React nodes without dangerouslySetInnerHTML.
 */
function parseHljsToReactNodes(html: string): React.ReactNode[] {
  const tokens = html.split(/(<\/?span[^>]*>)/g);
  const stack: Array<{ className: string; children: React.ReactNode[] }> = [
    { className: '', children: [] },
  ];
  let keyCounter = 0;

  for (const token of tokens) {
    if (!token) continue;

    if (token.startsWith('<span')) {
      const match = token.match(/class="([^"]*)"/);
      const rawClasses = match ? match[1].split(/\s+/) : [];
      const safeClasses = rawClasses.filter((cls) => ALLOWED_CLASS_REGEX.test(cls)).join(' ');
      stack.push({ className: safeClasses, children: [] });
    } else if (token === '</span>') {
      if (stack.length > 1) {
        const closed = stack.pop()!;
        const parent = stack[stack.length - 1];
        keyCounter += 1;
        parent.children.push(
          <span key={`tok-${keyCounter}`} className={closed.className || undefined}>
            {closed.children}
          </span>
        );
      }
    } else {
      const parent = stack[stack.length - 1];
      parent.children.push(unescapeHtmlEntities(token));
    }
  }

  return stack[0].children;
}

export function highlightCodeToNodes(code: string, languageId: string): React.ReactNode[] {
  if (!code) return [];
  const info = getLanguageInfo(languageId);

  try {
    const html =
      info.hljs !== 'plaintext' && hljs.getLanguage(info.hljs)
        ? hljs.highlight(code, { language: info.hljs, ignoreIllegals: true }).value
        : escapePlain(code);
    return parseHljsToReactNodes(html);
  } catch {
    return [code];
  }
}

function escapePlain(code: string): string {
  return code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
