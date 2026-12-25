import type { ProjectFile, ProjectGraph } from './types.ts';
import { DEFAULT_CHUNK_MAX_BYTES, DEFAULT_CHUNK_MAX_FILES } from './validation.ts';

export interface ProjectChunk {
  index: number;
  total: number;
  files: ProjectFile[];
  totalBytes: number;
  contextSummary: string;
}

function byteSize(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Splits a large project into context-aware analysis chunks while keeping
 * closely related files together when possible.
 */
export function buildProjectChunks(
  files: ProjectFile[],
  graph?: ProjectGraph,
  maxBytes = DEFAULT_CHUNK_MAX_BYTES,
  maxFiles = DEFAULT_CHUNK_MAX_FILES
): ProjectChunk[] {
  if (files.length === 0) return [];

  const fileIndexSummary = files
    .map((f) => `${f.path} (${f.language}, ${f.content.split('\n').length} lines)`)
    .join(', ');

  const adjacency = new Map<string, Set<string>>();
  if (graph) {
    for (const edge of graph.edges) {
      if (edge.resolvedFile) {
        if (!adjacency.has(edge.fromFile)) adjacency.set(edge.fromFile, new Set());
        adjacency.get(edge.fromFile)!.add(edge.resolvedFile);
        if (!adjacency.has(edge.resolvedFile)) adjacency.set(edge.resolvedFile, new Set());
        adjacency.get(edge.resolvedFile)!.add(edge.fromFile);
      }
    }
  }

  // Group files in dependency-friendly order via simple BFS traversal.
  const ordered: ProjectFile[] = [];
  const visited = new Set<string>();
  const byPath = new Map(files.map((f) => [f.path, f]));

  for (const file of files) {
    if (visited.has(file.path)) continue;
    const queue = [file.path];
    visited.add(file.path);
    while (queue.length > 0) {
      const current = queue.shift()!;
      const resolved = byPath.get(current);
      if (resolved) ordered.push(resolved);
      const neighbors = adjacency.get(current);
      if (!neighbors) continue;
      for (const n of neighbors) {
        if (!visited.has(n) && byPath.has(n)) {
          visited.add(n);
          queue.push(n);
        }
      }
    }
  }

  const rawBuckets: Array<{ files: ProjectFile[]; totalBytes: number }> = [];
  let currentFiles: ProjectFile[] = [];
  let currentBytes = 0;

  for (const file of ordered) {
    const fileBytes = byteSize(file.content);
    const exceeds =
      currentFiles.length > 0 &&
      (currentFiles.length >= maxFiles || currentBytes + fileBytes > maxBytes);

    if (exceeds) {
      rawBuckets.push({ files: currentFiles, totalBytes: currentBytes });
      currentFiles = [];
      currentBytes = 0;
    }

    currentFiles.push(file);
    currentBytes += fileBytes;
  }

  if (currentFiles.length > 0) {
    rawBuckets.push({ files: currentFiles, totalBytes: currentBytes });
  }

  const total = rawBuckets.length;
  return rawBuckets.map((bucket, index) => {
    const bucketPaths = new Set(bucket.files.map((f) => f.path));
    const relatedExternals: string[] = [];
    if (graph) {
      for (const edge of graph.edges) {
        if (bucketPaths.has(edge.fromFile) && edge.resolvedFile && !bucketPaths.has(edge.resolvedFile)) {
          relatedExternals.push(`${edge.fromFile}:${edge.line} -> ${edge.resolvedFile}`);
        }
      }
    }
    const fullManifest = fileIndexSummary;
    const manifestDisplay =
      fullManifest.length > 2200
        ? `${fullManifest.slice(0, 2200)} ... (manifest trimmed for token budget; all ${files.length} files are still queued across ${total} chunk(s))`
        : fullManifest;

    const contextSummary = [
      `Chunk ${index + 1} of ${total} (${bucket.files.length} file(s)).`,
      `Full project manifest (${files.length} file(s)): ${manifestDisplay}`,
      relatedExternals.length > 0
        ? `Cross-chunk imports referenced by this chunk: ${relatedExternals.slice(0, 20).join('; ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      index,
      total,
      files: bucket.files,
      totalBytes: bucket.totalBytes,
      contextSummary,
    };
  });
}

/**
 * Slices a single oversized source file into overlapping line-range sections
 * so very large files can still be inspected transparently without silent truncation.
 */
export function splitOversizedFile(
  content: string,
  maxChunkChars = 32_000,
  overlapLines = 15
): Array<{ startLine: number; endLine: number; text: string }> {
  const lines = content.split('\n');
  if (content.length <= maxChunkChars) {
    return [{ startLine: 1, endLine: lines.length, text: content }];
  }

  const segments: Array<{ startLine: number; endLine: number; text: string }> = [];
  let start = 0;

  while (start < lines.length) {
    let chars = 0;
    let end = start;
    while (end < lines.length && (chars + lines[end].length + 1 <= maxChunkChars || end === start)) {
      chars += lines[end].length + 1;
      end += 1;
    }
    segments.push({
      startLine: start + 1,
      endLine: end,
      text: lines.slice(start, end).join('\n'),
    });
    if (end >= lines.length) break;
    start = Math.max(start + 1, end - overlapLines);
  }

  return segments;
}
