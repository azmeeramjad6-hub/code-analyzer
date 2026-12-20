export const MAX_FILE_COUNT = 120;
export const MAX_SINGLE_FILE_BYTES = 600_000;
export const MAX_TOTAL_BYTES = 4_000_000;
export const MAX_ZIP_BYTES = 15_000_000;
export const DEFAULT_CHUNK_MAX_BYTES = 42_000;
export const DEFAULT_CHUNK_MAX_FILES = 10;

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.gradle',
  'vendor',
  '.idea',
  '.vscode',
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.pdf', '.zip', '.tar', '.gz', '.7z', '.rar', '.jar', '.war',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm', '.pyc', '.class',
  '.mp3', '.mp4', '.mov', '.avi', '.wav', '.woff', '.woff2', '.ttf', '.eot',
  '.db', '.sqlite', '.sqlite3', '.lockb',
]);

export function sanitizeProjectPath(rawPath: string): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  let normalized = rawPath.replace(/\\/g, '/').trim();
  normalized = normalized.replace(/^[a-zA-Z]:/, '').replace(/^\/+/, '');
  normalized = normalized.replace(/\/+/g, '/');

  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) return null;

  for (const segment of parts) {
    if (segment === '.' || segment === '..' || segment.includes('\0')) {
      return null;
    }
    if (IGNORED_PATH_SEGMENTS.has(segment)) {
      return null;
    }
  }

  return parts.join('/');
}

export function isBinaryFileName(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() ?? lower;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return BINARY_EXTENSIONS.has(base.slice(dotIdx));
}

export function isLikelyBinaryContent(text: string): boolean {
  const sample = text.slice(0, 2000);
  if (!sample.length) return false;
  for (let i = 0; i < sample.length; i += 1) {
    if (sample.charCodeAt(i) === 0) return true;
  }
  return false;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
