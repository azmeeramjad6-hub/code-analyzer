export interface LanguageInfo {
  id: string;
  label: string;
  hljs: string;
  extensions: string[];
}

export const SUPPORTED_LANGUAGES: LanguageInfo[] = [
  { id: 'typescript', label: 'TypeScript', hljs: 'typescript', extensions: ['.ts', '.tsx', '.mts', '.cts'] },
  { id: 'javascript', label: 'JavaScript', hljs: 'javascript', extensions: ['.js', '.jsx', '.mjs', '.cjs'] },
  { id: 'python', label: 'Python', hljs: 'python', extensions: ['.py', '.pyw'] },
  { id: 'html', label: 'HTML', hljs: 'xml', extensions: ['.html', '.htm'] },
  { id: 'css', label: 'CSS', hljs: 'css', extensions: ['.css', '.scss', '.sass', '.less'] },
  { id: 'java', label: 'Java', hljs: 'java', extensions: ['.java'] },
  { id: 'c', label: 'C', hljs: 'c', extensions: ['.c', '.h'] },
  { id: 'cpp', label: 'C++', hljs: 'cpp', extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hh'] },
  { id: 'csharp', label: 'C#', hljs: 'csharp', extensions: ['.cs'] },
  { id: 'php', label: 'PHP', hljs: 'php', extensions: ['.php', '.phtml'] },
  { id: 'sql', label: 'SQL', hljs: 'sql', extensions: ['.sql'] },
  { id: 'go', label: 'Go', hljs: 'go', extensions: ['.go'] },
  { id: 'rust', label: 'Rust', hljs: 'rust', extensions: ['.rs'] },
  { id: 'kotlin', label: 'Kotlin', hljs: 'kotlin', extensions: ['.kt', '.kts'] },
  { id: 'swift', label: 'Swift', hljs: 'swift', extensions: ['.swift'] },
  { id: 'json', label: 'JSON', hljs: 'json', extensions: ['.json'] },
  { id: 'yaml', label: 'YAML', hljs: 'yaml', extensions: ['.yaml', '.yml'] },
  { id: 'xml', label: 'XML', hljs: 'xml', extensions: ['.xml', '.svg', '.plist', '.csproj'] },
  { id: 'bash', label: 'Shell', hljs: 'bash', extensions: ['.sh', '.bash', '.zsh'] },
  { id: 'markdown', label: 'Markdown', hljs: 'markdown', extensions: ['.md', '.mdx'] },
  { id: 'dockerfile', label: 'Dockerfile', hljs: 'dockerfile', extensions: [] },
  { id: 'plaintext', label: 'Plain Text', hljs: 'plaintext', extensions: ['.txt', '.log', '.env', '.ini', '.toml'] },
];

export function getLanguageInfo(id: string): LanguageInfo {
  return SUPPORTED_LANGUAGES.find((lang) => lang.id === id) ?? SUPPORTED_LANGUAGES[SUPPORTED_LANGUAGES.length - 1];
}

export function detectLanguageByFileName(fileName: string): string | null {
  const lower = fileName.trim().toLowerCase();
  const base = lower.split('/').pop() ?? lower;

  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile';
  if (base === 'makefile') return 'bash';
  if (base === '.env' || base.startsWith('.env.')) return 'plaintext';

  const dotIdx = base.lastIndexOf('.');
  if (dotIdx === -1) return null;
  const ext = base.slice(dotIdx);

  for (const lang of SUPPORTED_LANGUAGES) {
    if (lang.extensions.includes(ext)) {
      return lang.id;
    }
  }
  return null;
}

export function detectLanguageByContent(content: string): string {
  const sample = content.trim();
  if (!sample) return 'plaintext';

  // Shebang
  if (/^#!.*\b(bash|sh|zsh)\b/.test(sample)) return 'bash';
  if (/^#!.*\bpython/.test(sample)) return 'python';
  if (/^#!.*\bnode/.test(sample)) return 'javascript';

  // JSON
  if ((sample.startsWith('{') && sample.endsWith('}')) || (sample.startsWith('[') && sample.endsWith(']'))) {
    try {
      JSON.parse(sample);
      return 'json';
    } catch {
      if (/^\s*"[^"]+"\s*:/.test(sample)) return 'json';
    }
  }

  // HTML / XML
  if (/<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(sample)) return 'html';
  if (/^<\?xml|<\/[a-zA-Z][\w:-]*>/.test(sample)) return 'xml';

  // PHP
  if (/<\?php\b/.test(sample)) return 'php';

  // SQL
  if (/\b(SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE)\b/is.test(sample)) {
    return 'sql';
  }

  // Dockerfile
  if (/^\s*(FROM|WORKDIR|COPY|RUN|CMD|ENTRYPOINT)\s+/m.test(sample) && /^\s*FROM\s+\S+/m.test(sample)) {
    return 'dockerfile';
  }

  // Python
  if (
    /^\s*(def\s+\w+\s*\(|class\s+\w+.*:|async\s+def\s+\w+\s*\(|from\s+[\w.]+\s+import\s+|import\s+[\w.]+)/m.test(sample) &&
    !sample.includes('function ') &&
    !sample.includes('=>') &&
    !/;\s*$/m.test(sample.split('\n').slice(0, 6).join('\n'))
  ) {
    return 'python';
  }

  // Rust
  if (/\bfn\s+\w+\s*\(|\blet\s+mut\s+|\bimpl\s+\w+|\bpub\s+struct\s+|println!\s*\(/.test(sample)) return 'rust';

  // Go
  if (/^\s*package\s+\w+/m.test(sample) && (/\bfunc\s+/.test(sample) || /\bfmt\./.test(sample))) return 'go';

  // Kotlin
  if (/\bfun\s+\w+\s*\(|\bval\s+\w+\s*:|\bvar\s+\w+\s*:/.test(sample) && !sample.includes('func ')) return 'kotlin';

  // Swift
  if (/\bimport\s+(Foundation|SwiftUI|UIKit)\b|\bfunc\s+\w+\([^)]*\)\s*(->|\{)|\blet\s+\w+:\s*[A-Z]/.test(sample)) {
    return 'swift';
  }

  // C#
  if (/\busing\s+System\b|\bnamespace\s+\w+|\bConsole\.WriteLine\b/.test(sample)) return 'csharp';

  // Java
  if (/\bpublic\s+class\s+\w+|\bSystem\.out\.println\b|\bpublic\s+static\s+void\s+main\b/.test(sample)) return 'java';

  // C++ / C
  if (/#include\s*<[^>]+>/.test(sample)) {
    if (/\b(std::|cout|cin|vector<|iostream|template\s*<|nullptr)\b/.test(sample)) return 'cpp';
    return 'c';
  }

  // TypeScript vs JavaScript
  if (
    /\b(interface\s+\w+|type\s+\w+\s*=|:\s*(string|number|boolean|unknown|any|void|Promise<|Record<)|as\s+const|<\w+>)/.test(sample) &&
    /\b(import|export|const|let|function|class|async|=>)\b/.test(sample)
  ) {
    return 'typescript';
  }
  if (/\b(import\s+.+\s+from|export\s+(default|const|function|class)|const\s+\w+\s*=|require\(|console\.log|=>)\b/.test(sample)) {
    return 'javascript';
  }

  // CSS
  if (/[.#]?[a-zA-Z][\w-]*\s*\{[^}]*:\s*[^;]+;/.test(sample) && !sample.includes('function ')) return 'css';

  // YAML
  if (/^[a-zA-Z_][\w-]*:\s*(.+|\n\s+-)/m.test(sample) && !sample.includes('{') && !sample.includes(';')) return 'yaml';

  // Shell
  if (/^\s*(echo\s+|export\s+[A-Z_]+=|if\s+\[|sudo\s+|apt-get\s+|curl\s+)/m.test(sample)) return 'bash';

  return 'plaintext';
}

export function detectLanguage(fileName: string, content: string): string {
  const byExt = detectLanguageByFileName(fileName);
  if (byExt && byExt !== 'plaintext') {
    return byExt;
  }
  const byContent = detectLanguageByContent(content);
  if (byContent !== 'plaintext') {
    return byContent;
  }
  return byExt ?? 'plaintext';
}
