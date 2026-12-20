import type { ImportEdge, ProjectFile, ProjectGraph } from './types';

function normalizeDir(filePath: string): string {
  const parts = filePath.split('/');
  parts.pop();
  return parts.join('/');
}

function resolveRelativePath(fromFile: string, specifier: string, availablePaths: Set<string>): string | null {
  const baseDir = normalizeDir(fromFile);
  const rawParts = (baseDir ? `${baseDir}/${specifier}` : specifier).split('/');
  const resolvedParts: string[] = [];

  for (const part of rawParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolvedParts.pop();
      continue;
    }
    resolvedParts.push(part);
  }

  const candidateBase = resolvedParts.join('/');
  const candidates = [
    candidateBase,
    `${candidateBase}.ts`,
    `${candidateBase}.tsx`,
    `${candidateBase}.js`,
    `${candidateBase}.jsx`,
    `${candidateBase}.mjs`,
    `${candidateBase}.py`,
    `${candidateBase}.php`,
    `${candidateBase}.h`,
    `${candidateBase}.hpp`,
    `${candidateBase}/index.ts`,
    `${candidateBase}/index.tsx`,
    `${candidateBase}/index.js`,
    `${candidateBase}/__init__.py`,
  ];

  for (const c of candidates) {
    if (availablePaths.has(c)) return c;
  }
  return null;
}

function resolvePythonModule(fromFile: string, moduleSpec: string, availablePaths: Set<string>): string | null {
  if (moduleSpec.startsWith('.')) {
    const clean = moduleSpec.replace(/^\.+/, '');
    const dots = moduleSpec.length - clean.length;
    const prefix = dots > 1 ? '../'.repeat(dots - 1) : './';
    return resolveRelativePath(fromFile, `${prefix}${clean.replace(/\./g, '/')}`, availablePaths);
  }
  const asPath = moduleSpec.replace(/\./g, '/');
  for (const candidate of [`${asPath}.py`, `${asPath}/__init__.py`]) {
    if (availablePaths.has(candidate)) return candidate;
  }
  return null;
}

function findCircularDependencies(edges: ImportEdge[]): string[][] {
  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge.resolvedFile) continue;
    const list = adj.get(edge.fromFile) ?? [];
    if (!list.includes(edge.resolvedFile)) {
      list.push(edge.resolvedFile);
    }
    adj.set(edge.fromFile, list);
  }

  const cycles: string[][] = [];
  const seenKeys = new Set<string>();
  const visiting = new Set<string>();
  const visited = new Set<string>();

  function dfs(node: string, stack: string[]) {
    if (visiting.has(node)) {
      const idx = stack.indexOf(node);
      if (idx !== -1) {
        const cycle = [...stack.slice(idx), node];
        const key = [...cycle].slice(0, -1).sort().join('->');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          cycles.push(cycle);
        }
      }
      return;
    }
    if (visited.has(node)) return;

    visiting.add(node);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      dfs(next, stack);
    }
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  }

  for (const node of adj.keys()) {
    dfs(node, []);
  }

  return cycles;
}

export function analyzeProjectGraph(files: ProjectFile[]): ProjectGraph {
  const availablePaths = new Set(files.map((f) => f.path));
  const edges: ImportEdge[] = [];
  const externalPackagesSet = new Set<string>();
  const sqlTablesSet = new Set<string>();

  for (const file of files) {
    const lines = file.content.split('\n');

    // Parse package.json dependencies directly
    if (file.name.toLowerCase() === 'package.json') {
      try {
        const pkg = JSON.parse(file.content) as Record<string, Record<string, string>>;
        for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
          const deps = pkg[section];
          if (deps && typeof deps === 'object') {
            for (const depName of Object.keys(deps)) {
              externalPackagesSet.add(depName);
            }
          }
        }
      } catch {
        // Invalid JSON handled by static syntax checker
      }
      continue;
    }

    lines.forEach((lineText, idx) => {
      const lineNum = idx + 1;
      const trimmed = lineText.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return;

      // JS / TS import & require
      if (['javascript', 'typescript'].includes(file.language)) {
        const matches = [
          ...lineText.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g),
          ...lineText.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g),
          ...lineText.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
        ];
        for (const m of matches) {
          const spec = m[1];
          if (spec.startsWith('.')) {
            edges.push({
              fromFile: file.path,
              specifier: spec,
              resolvedFile: resolveRelativePath(file.path, spec, availablePaths),
              kind: 'relative',
              line: lineNum,
            });
          } else if (!spec.startsWith('node:')) {
            const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
            externalPackagesSet.add(pkgName);
            edges.push({
              fromFile: file.path,
              specifier: spec,
              resolvedFile: null,
              kind: 'package',
              line: lineNum,
            });
          }
        }
      }

      // Python imports
      if (file.language === 'python' && !trimmed.startsWith('#')) {
        const fromMatch = trimmed.match(/^from\s+(\.*[\w.]*)\s+import\s+/);
        if (fromMatch) {
          const mod = fromMatch[1];
          const resolved = resolvePythonModule(file.path, mod, availablePaths);
          const isRel = mod.startsWith('.');
          if (!isRel && !resolved) {
            externalPackagesSet.add(mod.split('.')[0]);
          }
          edges.push({
            fromFile: file.path,
            specifier: mod,
            resolvedFile: resolved,
            kind: isRel || resolved ? 'relative' : 'package',
            line: lineNum,
          });
        } else {
          const impMatch = trimmed.match(/^import\s+([\w.]+)/);
          if (impMatch) {
            const mod = impMatch[1];
            const resolved = resolvePythonModule(file.path, mod, availablePaths);
            if (!resolved) externalPackagesSet.add(mod.split('.')[0]);
            edges.push({
              fromFile: file.path,
              specifier: mod,
              resolvedFile: resolved,
              kind: resolved ? 'relative' : 'package',
              line: lineNum,
            });
          }
        }
      }

      // C / C++ includes
      if (['c', 'cpp'].includes(file.language)) {
        const incMatch = trimmed.match(/^#include\s*"([^"]+)"/);
        if (incMatch) {
          edges.push({
            fromFile: file.path,
            specifier: incMatch[1],
            resolvedFile: resolveRelativePath(file.path, incMatch[1], availablePaths),
            kind: 'include',
            line: lineNum,
          });
        }
      }

      // PHP require / include
      if (file.language === 'php') {
        const phpMatch = lineText.match(/\b(?:require|include)(?:_once)?\s*\(?['"]([^'"]+)['"]\)?/);
        if (phpMatch) {
          edges.push({
            fromFile: file.path,
            specifier: phpMatch[1],
            resolvedFile: resolveRelativePath(file.path, phpMatch[1], availablePaths),
            kind: 'relative',
            line: lineNum,
          });
        }
      }

      // SQL table references (inside .sql or embedded SQL queries)
      if (
        file.language === 'sql' ||
        /\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM|JOIN\s+)/i.test(lineText)
      ) {
        const tableMatches = lineText.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-zA-Z_][\w.]*)/gi);
        for (const tm of tableMatches) {
          const tbl = tm[1].toLowerCase();
          if (!['select', 'where', 'set', 'values', 'dual', 'unnest'].includes(tbl)) {
            sqlTablesSet.add(tbl);
            if (file.language === 'sql') {
              edges.push({
                fromFile: file.path,
                specifier: tbl,
                resolvedFile: null,
                kind: 'sql-table',
                line: lineNum,
              });
            }
          }
        }
      }
    });
  }

  const unresolvedImports = edges.filter(
    (e) => (e.kind === 'relative' || e.kind === 'include') && !e.resolvedFile
  );
  const circularDependencies = findCircularDependencies(edges);

  return {
    edges,
    unresolvedImports,
    circularDependencies,
    externalPackages: Array.from(externalPackagesSet).sort(),
    sqlTablesReferenced: Array.from(sqlTablesSet).sort(),
  };
}
