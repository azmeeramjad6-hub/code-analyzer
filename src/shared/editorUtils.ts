export interface FoldRange {
  startLine: number; // 1-based
  endLine: number;   // 1-based, inclusive
}

/**
 * Detects foldable code blocks for brace languages (JS/TS/Java/C/C++/Go/Rust/CSS/JSON)
 * and indentation-based languages (Python/YAML).
 */
export function detectFoldRanges(content: string, language: string): FoldRange[] {
  const lines = content.split('\n');
  const ranges: FoldRange[] = [];
  const lowerLang = language.toLowerCase();
  const isIndentBased = lowerLang === 'python' || lowerLang === 'yaml';

  if (isIndentBased) {
    const stack: Array<{ indent: number; startLine: number }> = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const indent = line.search(/\S/);
      while (stack.length > 0 && indent <= stack[stack.length - 1].indent) {
        const opened = stack.pop()!;
        let end = i;
        while (end > opened.startLine && lines[end - 1].trim() === '') end -= 1;
        if (end > opened.startLine) {
          ranges.push({ startLine: opened.startLine, endLine: end });
        }
      }
      if (trimmed.endsWith(':')) {
        stack.push({ indent, startLine: i + 1 });
      }
    }
    while (stack.length > 0) {
      const opened = stack.pop()!;
      let end = lines.length;
      while (end > opened.startLine && lines[end - 1].trim() === '') end -= 1;
      if (end > opened.startLine) {
        ranges.push({ startLine: opened.startLine, endLine: end });
      }
    }
    return ranges.sort((a, b) => a.startLine - b.startLine);
  }

  // Brace / bracket matching for C-family, JS/TS, JSON, CSS, HTML-like scripts
  const stack: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let inSingle = false;
    let inDouble = false;
    let inBacktick = false;
    for (let c = 0; c < line.length; c += 1) {
      const ch = line[c];
      const prev = line[c - 1];
      if (ch === "'" && !inDouble && !inBacktick && prev !== '\\') inSingle = !inSingle;
      else if (ch === '"' && !inSingle && !inBacktick && prev !== '\\') inDouble = !inDouble;
      else if (ch === '`' && !inSingle && !inDouble && prev !== '\\') inBacktick = !inBacktick;
      if (inSingle || inDouble || inBacktick) continue;
      if (ch === '/' && line[c + 1] === '/') break;
      if (ch === '{') {
        stack.push(i + 1);
      } else if (ch === '}' && stack.length > 0) {
        const startLine = stack.pop()!;
        if (i + 1 > startLine) {
          ranges.push({ startLine, endLine: i + 1 });
        }
      }
    }
  }
  return ranges.sort((a, b) => a.startLine - b.startLine);
}

/**
 * Lightweight, safe client-side code formatter that preserves logic and fixes indentation.
 */
export function formatCodeSimple(content: string, language: string, tabSize: number): string {
  const lower = language.toLowerCase();
  const unit = ' '.repeat(tabSize);

  if (lower === 'json') {
    try {
      return `${JSON.stringify(JSON.parse(content), null, tabSize)}\n`;
    } catch {
      return content;
    }
  }

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lower === 'python' || lower === 'yaml') {
    // Trim trailing whitespace and collapse >2 consecutive blank lines
    const out: string[] = [];
    let blanks = 0;
    for (const raw of lines) {
      const trimmedEnd = raw.replace(/\s+$/, '');
      if (trimmedEnd === '') {
        blanks += 1;
        if (blanks <= 1) out.push('');
      } else {
        blanks = 0;
        out.push(trimmedEnd);
      }
    }
    return `${out.join('\n').replace(/\n+$/, '')}\n`;
  }

  // Brace-based auto-indentation formatter
  let depth = 0;
  let blanks = 0;
  const formatted: string[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      blanks += 1;
      if (blanks <= 1) formatted.push('');
      continue;
    }
    blanks = 0;

    if (/^[}\])]/.test(trimmed)) {
      depth = Math.max(0, depth - 1);
    }

    formatted.push(`${unit.repeat(depth)}${trimmed}`);

    // Track net brace depth ignoring quoted literals / line comments
    let opens = 0;
    let closes = 0;
    let inSingle = false;
    let inDouble = false;
    let inBacktick = false;
    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      const prev = trimmed[i - 1];
      if (ch === "'" && !inDouble && !inBacktick && prev !== '\\') inSingle = !inSingle;
      else if (ch === '"' && !inSingle && !inBacktick && prev !== '\\') inDouble = !inDouble;
      else if (ch === '`' && !inSingle && !inDouble && prev !== '\\') inBacktick = !inBacktick;
      if (inSingle || inDouble || inBacktick) continue;
      if (ch === '/' && trimmed[i + 1] === '/') break;
      if (ch === '{') opens += 1;
      else if (ch === '}') closes += 1;
    }
    if (/^[}\])]/.test(trimmed) && closes > 0) closes -= 1;
    depth = Math.max(0, depth + opens - closes);
  }

  return `${formatted.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * Computes auto-indent string for the new line when pressing Enter.
 */
export function computeNextLineIndent(beforeCursor: string, language: string, tabSize: number): string {
  const lastLine = beforeCursor.split('\n').pop() ?? '';
  const match = lastLine.match(/^(\s*)/);
  const currentIndent = match ? match[1] : '';
  const trimmed = lastLine.trimEnd();
  const unit = ' '.repeat(tabSize);
  const lower = language.toLowerCase();

  if ((lower === 'python' || lower === 'yaml') && trimmed.endsWith(':')) {
    return `${currentIndent}${unit}`;
  }
  if (trimmed.endsWith('{') || trimmed.endsWith('(') || trimmed.endsWith('[')) {
    return `${currentIndent}${unit}`;
  }
  return currentIndent;
}
