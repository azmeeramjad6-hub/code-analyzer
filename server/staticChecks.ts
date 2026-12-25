import { execFile } from 'child_process';
import { transform } from 'esbuild';
import os from 'os';
import type { CodeIssue, ProjectFile, StaticCheckResult } from '../src/shared/types';

function mapEsbuildLoader(language: string, filePath: string): 'ts' | 'tsx' | 'js' | 'jsx' | 'css' | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts') || language === 'typescript') return 'ts';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs') || language === 'javascript') return 'js';
  if (lower.endsWith('.css') || language === 'css') return 'css';
  return null;
}

/**
 * Pure AST-only Python analysis script. NEVER executes submitted user code.
 * Reads source text from stdin and prints structured JSON syntax + AST diagnostics.
 */
const PYTHON_AST_SCRIPT = `
import ast, json, sys

src = sys.stdin.read()
out = {"ok": True, "error": None, "issues": []}

try:
    tree = ast.parse(src)
except SyntaxError as e:
    out["ok"] = False
    out["error"] = {
        "message": f"{e.msg}" if e.msg else "SyntaxError",
        "line": e.lineno,
        "column": e.offset,
    }
    print(json.dumps(out))
    sys.exit(0)

# Collect top-level duplicate function/class definitions & function signatures
top_defs = {}
top_classes = {}
func_sigs = {}

def _collect_target_names(target, scope):
    if isinstance(target, ast.Name):
        scope.add(target.id)
    elif isinstance(target, (ast.Tuple, ast.List)):
        for elt in target.elts:
            _collect_target_names(elt, scope)
    elif isinstance(target, ast.Starred):
        _collect_target_names(target.value, scope)

for node in tree.body:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        if node.name in top_defs:
            out["issues"].append({
                "kind": "duplicate_def",
                "title": f"Duplicate function definition '{node.name}'",
                "category": "logic",
                "severity": "high",
                "confidence": "confirmed",
                "line": node.lineno,
                "rootCause": f"Function '{node.name}' was already defined on line {top_defs[node.name]} and is overwritten here.",
                "explanation": "Re-defining a function with the same name silently replaces the earlier implementation.",
                "recommendedSolution": "Rename one of the functions or combine their behavior.",
            })
        else:
            top_defs[node.name] = node.lineno
            pos_count = len(node.args.posonlyargs) + len(node.args.args)
            req_pos = max(0, pos_count - len(node.args.defaults))
            func_sigs[node.name] = {
                "min": req_pos,
                "max": None if node.args.vararg else pos_count,
                "has_kw": bool(node.args.kwarg),
            }
    elif isinstance(node, ast.ClassDef):
        if node.name in top_classes:
            out["issues"].append({
                "kind": "duplicate_class",
                "title": f"Duplicate class definition '{node.name}'",
                "category": "logic",
                "severity": "high",
                "confidence": "confirmed",
                "line": node.lineno,
                "rootCause": f"Class '{node.name}' was already defined on line {top_classes[node.name]} and is overwritten here.",
                "explanation": "Re-defining a class with the same name silently replaces the earlier class definition.",
                "recommendedSolution": "Rename one class or merge the definitions.",
            })
        else:
            top_classes[node.name] = node.lineno

def check_block_unreachable(stmts):
    for idx, stmt in enumerate(stmts):
        if isinstance(stmt, (ast.Return, ast.Raise, ast.Break, ast.Continue)):
            if idx + 1 < len(stmts):
                dead = stmts[idx + 1]
                out["issues"].append({
                    "kind": "unreachable",
                    "title": "Unreachable code after control-flow exit",
                    "category": "logic",
                    "severity": "medium",
                    "confidence": "confirmed",
                    "line": dead.lineno,
                    "rootCause": f"Statement on line {dead.lineno} immediately follows a return/raise/break/continue statement.",
                    "explanation": "This code can never execute under normal control flow and often indicates a misplaced statement or logic error.",
                    "recommendedSolution": "Remove the dead statement or move it before the terminating statement.",
                })
            break
        for child_attr in ("body", "orelse", "finalbody"):
            child = getattr(stmt, child_attr, None)
            if isinstance(child, list):
                check_block_unreachable(child)
        if hasattr(stmt, "handlers"):
            for h in stmt.handlers:
                check_block_unreachable(h.body)

check_block_unreachable(tree.body)

# Scope-aware undefined variable / missing import detector
import builtins as _py_builtins
BUILTIN_NAMES = set(dir(_py_builtins)) | {"__name__", "__file__", "__doc__", "__package__"}

def _seed_block_bindings(stmts, scope):
    for s in stmts:
        if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            scope.add(s.name)
        elif isinstance(s, ast.Import):
            for alias in s.names:
                scope.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(s, ast.ImportFrom):
            for alias in s.names:
                if alias.name == "*":
                    scope.add("__star_import__")
                else:
                    scope.add(alias.asname or alias.name)
        elif isinstance(s, ast.Assign):
            for t in s.targets:
                _collect_target_names(t, scope)
        elif isinstance(s, ast.AugAssign):
            _collect_target_names(s.target, scope)
        elif isinstance(s, ast.AnnAssign):
            _collect_target_names(s.target, scope)
        elif isinstance(s, (ast.For, ast.AsyncFor)):
            _collect_target_names(s.target, scope)
            _seed_block_bindings(s.body, scope)
            _seed_block_bindings(s.orelse, scope)
        elif isinstance(s, (ast.With, ast.AsyncWith)):
            for item in s.items:
                if item.optional_vars is not None:
                    _collect_target_names(item.optional_vars, scope)
            _seed_block_bindings(s.body, scope)
        elif isinstance(s, ast.If):
            _seed_block_bindings(s.body, scope)
            _seed_block_bindings(s.orelse, scope)
        elif isinstance(s, ast.While):
            _seed_block_bindings(s.body, scope)
            _seed_block_bindings(s.orelse, scope)
        elif isinstance(s, ast.Try):
            _seed_block_bindings(s.body, scope)
            _seed_block_bindings(s.orelse, scope)
            _seed_block_bindings(s.finalbody, scope)
            for h in s.handlers:
                if h.name:
                    scope.add(h.name)
                _seed_block_bindings(h.body, scope)
        elif hasattr(ast, "Match") and isinstance(s, ast.Match):
            for case in s.cases:
                _seed_pattern_bindings(case.pattern, scope)
                _seed_block_bindings(case.body, scope)
    for node in stmts:
        for sub in ast.walk(node):
            if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda, ast.ListComp, ast.SetComp, ast.GeneratorExp, ast.DictComp)):
                continue
            if hasattr(ast, "NamedExpr") and isinstance(sub, ast.NamedExpr):
                _collect_target_names(sub.target, scope)

def _seed_pattern_bindings(pat, scope):
    if pat is None:
        return
    if hasattr(ast, "MatchAs") and isinstance(pat, ast.MatchAs):
        if pat.name:
            scope.add(pat.name)
        _seed_pattern_bindings(pat.pattern, scope)
    elif hasattr(ast, "MatchStar") and isinstance(pat, ast.MatchStar) and pat.name:
        scope.add(pat.name)
    elif hasattr(ast, "MatchMapping") and isinstance(pat, ast.MatchMapping):
        if pat.rest:
            scope.add(pat.rest)
        for p in pat.patterns:
            _seed_pattern_bindings(p, scope)
    elif hasattr(ast, "MatchSequence") and isinstance(pat, ast.MatchSequence):
        for p in pat.patterns:
            _seed_pattern_bindings(p, scope)
    elif hasattr(ast, "MatchClass") and isinstance(pat, ast.MatchClass):
        for p in pat.patterns:
            _seed_pattern_bindings(p, scope)
        for p in pat.kwd_patterns:
            _seed_pattern_bindings(p, scope)
    elif hasattr(ast, "MatchOr") and isinstance(pat, ast.MatchOr):
        for p in pat.patterns:
            _seed_pattern_bindings(p, scope)

reported_undef = set()

def _visit_expr_or_stmt(node, scopes):
    def is_defined(name):
        if name in BUILTIN_NAMES:
            return True
        for sc in reversed(scopes):
            if "__star_import__" in sc or name in sc:
                return True
        return False

    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        for dec in node.decorator_list:
            _visit_expr_or_stmt(dec, scopes)
        for d in node.args.defaults:
            _visit_expr_or_stmt(d, scopes)
        for d in node.args.kw_defaults:
            if d is not None:
                _visit_expr_or_stmt(d, scopes)
        fn_scope = set()
        for arg in node.args.posonlyargs + node.args.args + node.args.kwonlyargs:
            fn_scope.add(arg.arg)
        if node.args.vararg:
            fn_scope.add(node.args.vararg.arg)
        if node.args.kwarg:
            fn_scope.add(node.args.kwarg.arg)
        _seed_block_bindings(node.body, fn_scope)
        scopes.append(fn_scope)
        for s in node.body:
            _visit_expr_or_stmt(s, scopes)
        scopes.pop()
        return

    if isinstance(node, ast.ClassDef):
        for b in node.bases:
            _visit_expr_or_stmt(b, scopes)
        for kw in node.keywords:
            _visit_expr_or_stmt(kw.value, scopes)
        cls_scope = set()
        _seed_block_bindings(node.body, cls_scope)
        scopes.append(cls_scope)
        for s in node.body:
            _visit_expr_or_stmt(s, scopes)
        scopes.pop()
        return

    if isinstance(node, ast.Lambda):
        lam_scope = set()
        for arg in node.args.posonlyargs + node.args.args + node.args.kwonlyargs:
            lam_scope.add(arg.arg)
        if node.args.vararg:
            lam_scope.add(node.args.vararg.arg)
        if node.args.kwarg:
            lam_scope.add(node.args.kwarg.arg)
        scopes.append(lam_scope)
        _visit_expr_or_stmt(node.body, scopes)
        scopes.pop()
        return

    if isinstance(node, (ast.ListComp, ast.SetComp, ast.GeneratorExp, ast.DictComp)):
        comp_scope = set()
        scopes.append(comp_scope)
        for gen in node.generators:
            _visit_expr_or_stmt(gen.iter, scopes[:-1] or scopes)
            _collect_target_names(gen.target, comp_scope)
            for cond in gen.ifs:
                _visit_expr_or_stmt(cond, scopes)
        if isinstance(node, ast.DictComp):
            _visit_expr_or_stmt(node.key, scopes)
            _visit_expr_or_stmt(node.value, scopes)
        else:
            _visit_expr_or_stmt(node.elt, scopes)
        scopes.pop()
        return

    if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
        if not is_defined(node.id):
            key = (node.lineno, node.id)
            if key not in reported_undef:
                reported_undef.add(key)
                out["issues"].append({
                    "kind": "undefined_name",
                    "title": f"Undefined variable or missing import '{node.id}'",
                    "category": "runtime",
                    "severity": "critical",
                    "confidence": "confirmed",
                    "line": node.lineno,
                    "rootCause": f"Identifier '{node.id}' is referenced on line {node.lineno} without being imported, parameterized, or assigned in scope.",
                    "explanation": f"Executing this line will raise NameError: name '{node.id}' is not defined.",
                    "recommendedSolution": f"Import '{node.id}', pass it as a parameter, or define it before use.",
                })
        return

    if isinstance(node, ast.Call):
        if isinstance(node.func, ast.Name) and node.func.id in func_sigs:
            sig = func_sigs[node.func.id]
            has_star = any(isinstance(a, ast.Starred) for a in node.args)
            if not has_star and len(node.keywords) == 0:
                argc = len(node.args)
                if argc < sig["min"] or (sig["max"] is not None and argc > sig["max"]):
                    expected_str = f"{sig['min']}" if sig["min"] == sig["max"] else f"{sig['min']}..{sig['max']}"
                    out["issues"].append({
                        "kind": "arg_count",
                        "title": f"Incorrect argument count in call to '{node.func.id}()'",
                        "category": "runtime",
                        "severity": "critical",
                        "confidence": "confirmed",
                        "line": node.lineno,
                        "rootCause": f"Call passes {argc} positional argument(s) to '{node.func.id}()', which expects {expected_str}.",
                        "explanation": "Calling a function with too few or too many positional arguments raises TypeError at runtime.",
                        "recommendedSolution": f"Update the call on line {node.lineno} to pass the expected {expected_str} argument(s).",
                    })

    for child in ast.iter_child_nodes(node):
        _visit_expr_or_stmt(child, scopes)

mod_scope = set()
_seed_block_bindings(tree.body, mod_scope)
_visit_expr_or_stmt(tree, [mod_scope])

# Walk AST for literal division by zero and inconsistent return paths
for node in ast.walk(tree):
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Div, ast.FloorDiv, ast.Mod)):
        if isinstance(node.right, ast.Constant) and isinstance(node.right.value, (int, float)) and node.right.value == 0:
            out["issues"].append({
                "kind": "div_zero",
                "title": "Guaranteed division by zero",
                "category": "runtime",
                "severity": "critical",
                "confidence": "confirmed",
                "line": node.lineno,
                "rootCause": "Divisor is the literal value 0.",
                "explanation": "Executing this expression will always raise ZeroDivisionError.",
                "recommendedSolution": "Replace the zero divisor or guard the operation before dividing.",
            })

    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        def direct_returns(stmts, found_val, found_none):
            for s in stmts:
                if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    continue
                if isinstance(s, ast.Return):
                    if s.value is not None:
                        found_val.append(s.lineno)
                    else:
                        found_none.append(s.lineno)
                for attr in ("body", "orelse", "finalbody"):
                    sub = getattr(s, attr, None)
                    if isinstance(sub, list):
                        direct_returns(sub, found_val, found_none)
                if hasattr(s, "handlers"):
                    for h in s.handlers:
                        direct_returns(h.body, found_val, found_none)

        val_rets, none_rets = [], []
        direct_returns(node.body, val_rets, none_rets)

        def always_returns(stmts):
            if not stmts:
                return False
            last = stmts[-1]
            if isinstance(last, (ast.Return, ast.Raise)):
                return True
            if isinstance(last, ast.If):
                return bool(last.orelse) and always_returns(last.body) and always_returns(last.orelse)
            if isinstance(last, ast.Try):
                if last.finalbody and always_returns(last.finalbody):
                    return True
                body_ret = always_returns(last.body) and (not last.orelse or always_returns(last.orelse))
                handlers_ret = all(always_returns(h.body) for h in last.handlers)
                return body_ret and handlers_ret
            return False

        if val_rets and not always_returns(node.body):
            out["issues"].append({
                "kind": "missing_return",
                "title": f"Function '{node.name}' may implicitly return None",
                "category": "logic",
                "severity": "medium",
                "confidence": "possible",
                "line": node.lineno,
                "rootCause": f"'{node.name}' returns a value on at least one branch (line {val_rets[0]}) but can reach the end without returning.",
                "explanation": "Callers expecting a value may receive None on uncovered input branches, causing downstream TypeError or AttributeError.",
                "recommendedSolution": "Ensure every branch returns an explicit value or raises an exception if the input is invalid.",
            })

print(json.dumps(out))
`;

export interface PythonAstAnalysis {
  syntax: StaticCheckResult;
  issues: CodeIssue[];
}

export async function runPythonAstCheck(file: ProjectFile): Promise<PythonAstAnalysis> {
  return new Promise((resolve) => {
    const child = execFile(
      'python3',
      ['-I', '-S', '-c', PYTHON_AST_SCRIPT],
      { timeout: 3000, maxBuffer: 1_000_000, env: {}, cwd: os.tmpdir() },
      (error, stdout) => {
        if (error && !stdout) {
          resolve({
            syntax: {
              filePath: file.path,
              language: file.language,
              status: 'unsupported',
              message: 'Python AST parser unavailable in this environment; inspected by AI model only.',
            },
            issues: [],
          });
          return;
        }
        try {
          const data = JSON.parse(stdout) as {
            ok: boolean;
            error?: { message: string; line?: number; column?: number } | null;
            issues?: Array<{
              kind: string;
              title: string;
              category: CodeIssue['category'];
              severity: CodeIssue['severity'];
              confidence: CodeIssue['confidence'];
              line: number;
              rootCause: string;
              explanation: string;
              recommendedSolution: string;
            }>;
          };

          if (!data.ok && data.error) {
            resolve({
              syntax: {
                filePath: file.path,
                language: file.language,
                status: 'failed',
                message: `SyntaxError: ${data.error.message}`,
                line: data.error.line,
                column: data.error.column,
              },
              issues: [],
            });
            return;
          }

          const lines = file.content.split('\n');
          const mappedIssues: CodeIssue[] = (data.issues ?? []).map((item, idx) => ({
            id: `py-ast-${item.kind}-${idx + 1}`,
            title: item.title,
            category: item.category,
            severity: item.severity,
            confidence: item.confidence,
            source: 'static-rule',
            verificationState: 'syntax-checked',
            fileName: file.path,
            lineNumber: item.line,
            endLineNumber: item.line,
            problematicCode: (lines[item.line - 1] ?? '').trim(),
            rootCause: item.rootCause,
            explanation: item.explanation,
            recommendedSolution: item.recommendedSolution,
            correctedCode: '',
          }));

          resolve({
            syntax: {
              filePath: file.path,
              language: file.language,
              status: 'passed',
              message: 'Python AST syntax parse succeeded (no runtime execution).',
            },
            issues: mappedIssues,
          });
        } catch {
          resolve({
            syntax: {
              filePath: file.path,
              language: file.language,
              status: 'unsupported',
              message: 'Could not read Python AST output.',
            },
            issues: [],
          });
        }
      }
    );

    if (child.stdin) {
      child.stdin.write(file.content);
      child.stdin.end();
    }
  });
}

export async function runStaticSyntaxChecksWithAst(files: ProjectFile[]): Promise<{
  checks: StaticCheckResult[];
  astIssues: CodeIssue[];
}> {
  const checkOne = async (file: ProjectFile): Promise<{ check: StaticCheckResult; issues: CodeIssue[] }> => {
    if (file.language === 'python' || file.path.toLowerCase().endsWith('.py')) {
      const py = await runPythonAstCheck(file);
      return { check: py.syntax, issues: py.issues };
    }

    if (file.language === 'json' || file.path.toLowerCase().endsWith('.json')) {
      try {
        JSON.parse(file.content);
        return {
          check: {
            filePath: file.path,
            language: file.language,
            status: 'passed',
            message: 'Valid JSON syntax (parsed strictly without execution).',
          },
          issues: [],
        };
      } catch (err) {
        return {
          check: {
            filePath: file.path,
            language: file.language,
            status: 'failed',
            message: err instanceof Error ? err.message : 'Invalid JSON syntax',
          },
          issues: [],
        };
      }
    }

    const loader = mapEsbuildLoader(file.language, file.path);
    if (loader) {
      try {
        await transform(file.content, {
          loader,
          sourcefile: file.path,
          legalComments: 'none',
          logLevel: 'silent',
        });
        return {
          check: {
            filePath: file.path,
            language: file.language,
            status: 'passed',
            message: `Static ${loader.toUpperCase()} syntax parse succeeded (no runtime execution).`,
          },
          issues: [],
        };
      } catch (err: unknown) {
        const esErr = err as { errors?: Array<{ text: string; location?: { line?: number; column?: number } }> };
        const first = esErr.errors?.[0];
        return {
          check: {
            filePath: file.path,
            language: file.language,
            status: 'failed',
            message: first?.text ?? (err instanceof Error ? err.message : 'Syntax error'),
            line: first?.location?.line,
            column: first?.location?.column,
          },
          issues: [],
        };
      }
    }

    return {
      check: {
        filePath: file.path,
        language: file.language,
        status: 'unsupported',
        message: `No local parser installed for ${file.language}; inspected statically by AI model only.`,
      },
      issues: [],
    };
  };

  const checks: StaticCheckResult[] = [];
  const astIssues: CodeIssue[] = [];
  const BATCH_SIZE = 4;
  for (let i = 0; i < files.length; i += BATCH_SIZE) {
    const batch = files.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(batch.map(checkOne));
    for (const r of results) {
      checks.push(r.check);
      astIssues.push(...r.issues);
    }
  }

  return { checks, astIssues };
}

export async function runStaticSyntaxChecks(files: ProjectFile[]): Promise<StaticCheckResult[]> {
  const { checks } = await runStaticSyntaxChecksWithAst(files);
  return checks;
}
