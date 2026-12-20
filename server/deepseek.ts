import type { AnalysisMode } from '../src/shared/types';

export type AiProvider = 'groq' | 'deepseek' | 'custom';

export interface DeepSeekConfig {
  provider: AiProvider;
  apiKey: string;
  keySourceEnv: 'GROQ_API_KEY' | 'DEEPSEEK_API_KEY';
  model: string;
  baseUrl: string;
  autoRoutedFromGroqKey: boolean;
}

export class DeepSeekConfigError extends Error {
  statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'DeepSeekConfigError';
  }
}

export class DeepSeekHttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'DeepSeekHttpError';
    this.statusCode = statusCode;
  }
}

export type DeepSeekKeyStatus =
  | 'ready'
  | 'missing'
  | 'placeholder'
  | 'openrouter_mismatch'
  | 'google_key_mismatch'
  | 'openai_key_mismatch'
  | 'anthropic_key_mismatch'
  | 'invalid_format';

const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';
const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';

// Prioritize DeepSeek when actually available on Groq, then strongest coding models.
const GROQ_PREFERRED_MODELS = [
  'deepseek-r1-distill-llama-70b',
  'deepseek-r1-distill-qwen-32b',
  'openai/gpt-oss-120b',
  'llama-3.3-70b-versatile',
  'qwen/qwen3-32b',
  'llama-3.1-8b-instant',
];

let cachedModelList: { keyHash: string; models: string[]; selectedDefault: string; expiresAt: number } | null = null;

function quickKeyTag(key: string): string {
  // Non-reversible short length + char sum tag strictly for in-memory cache invalidation
  let sum = 0;
  for (let i = 0; i < key.length; i += 1) sum = (sum * 31 + key.charCodeAt(i)) >>> 0;
  return `${key.length}:${sum.toString(16)}`;
}

export function getDeepSeekBaseUrl(): string {
  const configured = process.env.DEEPSEEK_BASE_URL?.trim();
  const base = configured || DEFAULT_DEEPSEEK_BASE_URL;
  return base.replace(/\/+$/, '');
}

export function normalizeApiKey(raw: string | undefined): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.replace(/^bearer\s+/i, '').trim();
  return cleaned;
}

function getRawEnvKey(): { value: string; source: 'GROQ_API_KEY' | 'DEEPSEEK_API_KEY' } {
  const groq = normalizeApiKey(process.env.GROQ_API_KEY);
  if (groq) return { value: groq, source: 'GROQ_API_KEY' };
  const ds = normalizeApiKey(process.env.DEEPSEEK_API_KEY);
  return { value: ds, source: 'DEEPSEEK_API_KEY' };
}

export function detectProviderAndBaseUrl(
  normalizedKey: string,
  explicitBaseUrl?: string,
  source: 'GROQ_API_KEY' | 'DEEPSEEK_API_KEY' = 'DEEPSEEK_API_KEY'
): { provider: AiProvider; baseUrl: string; autoRoutedFromGroqKey: boolean } {
  const envBase = (explicitBaseUrl ?? process.env.DEEPSEEK_BASE_URL)?.trim();
  if (envBase) {
    const cleanBase = envBase.replace(/\/+$/, '');
    const lower = cleanBase.toLowerCase();
    if (lower.includes('api.groq.com')) {
      return { provider: 'groq', baseUrl: cleanBase, autoRoutedFromGroqKey: false };
    }
    if (lower.includes('api.deepseek.com')) {
      return { provider: 'deepseek', baseUrl: cleanBase, autoRoutedFromGroqKey: false };
    }
    return { provider: 'custom', baseUrl: cleanBase, autoRoutedFromGroqKey: false };
  }

  if (source === 'GROQ_API_KEY' || normalizedKey.startsWith('gsk_')) {
    return {
      provider: 'groq',
      baseUrl: DEFAULT_GROQ_BASE_URL,
      autoRoutedFromGroqKey: source === 'DEEPSEEK_API_KEY' && normalizedKey.startsWith('gsk_'),
    };
  }

  return {
    provider: 'deepseek',
    baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
    autoRoutedFromGroqKey: false,
  };
}

export function getDeepSeekModelName(rawKey?: string): string {
  const configured = process.env.DEEPSEEK_MODEL?.trim();
  if (configured) return configured;

  const picked = rawKey ? { value: normalizeApiKey(rawKey), source: 'DEEPSEEK_API_KEY' as const } : getRawEnvKey();
  const target = detectProviderAndBaseUrl(picked.value, undefined, picked.source);
  if (target.provider === 'groq') {
    if (cachedModelList && Date.now() < cachedModelList.expiresAt) {
      return cachedModelList.selectedDefault;
    }
    return DEFAULT_GROQ_MODEL;
  }
  return DEFAULT_DEEPSEEK_MODEL;
}

export function inspectDeepSeekKey(rawKey?: string, explicitBaseUrl?: string): {
  status: DeepSeekKeyStatus;
  provider: AiProvider;
  keySourceEnv: 'GROQ_API_KEY' | 'DEEPSEEK_API_KEY';
  model: string;
  autoRoutedFromGroqKey: boolean;
  hasDeepSeekModelOnProvider: boolean;
  hint: string | null;
} {
  const picked = rawKey !== undefined
    ? { value: normalizeApiKey(rawKey), source: 'DEEPSEEK_API_KEY' as const }
    : getRawEnvKey();
  const key = picked.value;
  const target = detectProviderAndBaseUrl(key, explicitBaseUrl, picked.source);
  const url = target.baseUrl.toLowerCase();
  const configuredModel = process.env.DEEPSEEK_MODEL?.trim();
  const model =
    configuredModel ||
    (target.provider === 'groq'
      ? cachedModelList && Date.now() < cachedModelList.expiresAt
        ? cachedModelList.selectedDefault
        : DEFAULT_GROQ_MODEL
      : DEFAULT_DEEPSEEK_MODEL);

  const hasDeepSeekModelOnProvider =
    target.provider === 'deepseek' ||
    /deepseek/i.test(model) ||
    Boolean(cachedModelList?.models.some((m) => /deepseek/i.test(m)));

  if (!key) {
    return {
      status: 'missing',
      provider: target.provider,
      keySourceEnv: picked.source,
      model,
      autoRoutedFromGroqKey: false,
      hasDeepSeekModelOnProvider: false,
      hint: 'Add GROQ_API_KEY (recommended) or DEEPSEEK_API_KEY in Settings > Secrets to enable live AI code analysis.',
    };
  }
  if (/my_deepseek|my_groq|your_.*key|placeholder|replace_me|example/i.test(key)) {
    return {
      status: 'placeholder',
      provider: target.provider,
      keySourceEnv: picked.source,
      model,
      autoRoutedFromGroqKey: false,
      hasDeepSeekModelOnProvider: false,
      hint: `${picked.source} still contains a placeholder value. Replace it with a real active key in Settings > Secrets.`,
    };
  }
  if (/\s/.test(key)) {
    return {
      status: 'invalid_format',
      provider: target.provider,
      keySourceEnv: picked.source,
      model,
      autoRoutedFromGroqKey: false,
      hasDeepSeekModelOnProvider: false,
      hint: `${picked.source} contains unexpected spaces or line breaks. Paste only the key string in Settings > Secrets.`,
    };
  }
  if (key.startsWith('sk-or-') && url.includes('api.deepseek.com')) {
    return {
      status: 'openrouter_mismatch',
      provider: target.provider,
      keySourceEnv: picked.source,
      model,
      autoRoutedFromGroqKey: false,
      hasDeepSeekModelOnProvider: false,
      hint: 'This looks like an OpenRouter key (sk-or-...). Use a Groq or DeepSeek key, or set DEEPSEEK_BASE_URL to https://openrouter.ai/api/v1.',
    };
  }
  if (key.startsWith('AIza') && url.includes('api.deepseek.com')) {
    return {
      status: 'google_key_mismatch',
      provider: target.provider,
      keySourceEnv: picked.source,
      model,
      autoRoutedFromGroqKey: false,
      hasDeepSeekModelOnProvider: false,
      hint: 'This looks like a Google/Gemini key. Set GROQ_API_KEY (from console.groq.com) or DEEPSEEK_API_KEY (from platform.deepseek.com).',
    };
  }
  if ((key.startsWith('sk-proj-') || key.startsWith('sk-svcacct-')) && url.includes('api.deepseek.com')) {
    return {
      status: 'openai_key_mismatch',
      provider: target.provider,
      keySourceEnv: picked.source,
      model,
      autoRoutedFromGroqKey: false,
      hasDeepSeekModelOnProvider: false,
      hint: 'This looks like an OpenAI key. Set GROQ_API_KEY or DEEPSEEK_API_KEY in Settings > Secrets.',
    };
  }
  if (key.startsWith('sk-ant-') && url.includes('api.deepseek.com')) {
    return {
      status: 'anthropic_key_mismatch',
      provider: target.provider,
      keySourceEnv: picked.source,
      model,
      autoRoutedFromGroqKey: false,
      hasDeepSeekModelOnProvider: false,
      hint: 'This looks like an Anthropic key. Set GROQ_API_KEY or DEEPSEEK_API_KEY in Settings > Secrets.',
    };
  }

  return {
    status: 'ready',
    provider: target.provider,
    keySourceEnv: picked.source,
    model,
    autoRoutedFromGroqKey: target.autoRoutedFromGroqKey,
    hasDeepSeekModelOnProvider,
    hint: target.autoRoutedFromGroqKey
      ? 'Active Groq API key detected in DEEPSEEK_API_KEY (auto-routed to Groq API). Tip: you can also store it as GROQ_API_KEY.'
      : null,
  };
}

export function getDeepSeekConfig(): DeepSeekConfig {
  const picked = getRawEnvKey();
  const check = inspectDeepSeekKey();
  if (check.status !== 'ready') {
    throw new DeepSeekConfigError(
      check.hint || 'API key is not configured correctly on the server.'
    );
  }
  const target = detectProviderAndBaseUrl(picked.value, undefined, picked.source);
  return {
    provider: target.provider,
    apiKey: picked.value,
    keySourceEnv: picked.source,
    model: check.model,
    baseUrl: target.baseUrl,
    autoRoutedFromGroqKey: target.autoRoutedFromGroqKey,
  };
}

export async function listAvailableModels(): Promise<{
  provider: AiProvider;
  models: string[];
  activeDefault: string;
}> {
  const config = getDeepSeekConfig();
  if (config.provider === 'deepseek') {
    return {
      provider: 'deepseek',
      models: ['deepseek-chat', 'deepseek-reasoner'],
      activeDefault: process.env.DEEPSEEK_MODEL?.trim() || DEFAULT_DEEPSEEK_MODEL,
    };
  }

  const tag = quickKeyTag(config.apiKey);
  if (cachedModelList && cachedModelList.keyHash === tag && Date.now() < cachedModelList.expiresAt) {
    return {
      provider: config.provider,
      models: cachedModelList.models,
      activeDefault: process.env.DEEPSEEK_MODEL?.trim() || cachedModelList.selectedDefault,
    };
  }

  try {
    const resp = await fetch(`${config.baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { data?: Array<{ id?: string; active?: boolean }> };
      const available = (data.data ?? [])
        .filter((m) => m.id && m.active !== false)
        .map((m) => m.id as string)
        .filter((id) => !/whisper|tts|audio|guard|safeguard|embed|orpheus|playai|prompt-guard/i.test(id));

      // Sort preferred models to the top
      const sorted = [
        ...GROQ_PREFERRED_MODELS.filter((p) => available.includes(p)),
        ...available.filter((m) => !GROQ_PREFERRED_MODELS.includes(m)).sort(),
      ];

      // Pick best reliable default: prefer non-reasoning code models for guaranteed clean JSON, unless user explicitly selects R1
      const reliableOrder = [
        'openai/gpt-oss-120b',
        'llama-3.3-70b-versatile',
        'qwen/qwen3-32b',
        'deepseek-r1-distill-llama-70b',
        'deepseek-r1-distill-qwen-32b',
        'llama-3.1-8b-instant',
      ];
      const selectedDefault =
        reliableOrder.find((m) => available.includes(m)) ?? sorted[0] ?? DEFAULT_GROQ_MODEL;

      cachedModelList = {
        keyHash: tag,
        models: sorted.length > 0 ? sorted : [DEFAULT_GROQ_MODEL],
        selectedDefault,
        expiresAt: Date.now() + 10 * 60_000,
      };
      return {
        provider: config.provider,
        models: cachedModelList.models,
        activeDefault: process.env.DEEPSEEK_MODEL?.trim() || selectedDefault,
      };
    }
  } catch {
    // Transient listing failure falls back to default
  }

  return {
    provider: config.provider,
    models: [DEFAULT_GROQ_MODEL],
    activeDefault: process.env.DEEPSEEK_MODEL?.trim() || DEFAULT_GROQ_MODEL,
  };
}

export function mapDeepSeekError(err: unknown): { status: number; message: string } {
  if (err instanceof DeepSeekConfigError) {
    return { status: err.statusCode, message: err.message };
  }

  if (err instanceof DeepSeekHttpError) {
    if (err.statusCode === 401 || err.statusCode === 403) {
      return {
        status: err.statusCode,
        message:
          'Authentication failed (401/403). Verify that GROQ_API_KEY (or DEEPSEEK_API_KEY) in Settings > Secrets is valid and active.',
      };
    }
    if (err.statusCode === 402) {
      return {
        status: 402,
        message: 'Insufficient account balance reported by provider. Please check billing or credits.',
      };
    }
    if (err.statusCode === 429) {
      return {
        status: 429,
        message: 'API rate limit or quota reached. Please wait briefly or switch model in Settings.',
      };
    }
    if (err.statusCode === 404) {
      return {
        status: 404,
        message: `Selected model "${getDeepSeekModelName()}" is unavailable on this provider. Choose another model in Settings.`,
      };
    }
    return {
      status: err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502,
      message: `AI request failed (${err.statusCode}): ${err.message.slice(0, 240)}`,
    };
  }

  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('timeout') || lower.includes('abort')) {
    return {
      status: 504,
      message: 'The AI provider took too long to respond. Retry or split into smaller chunks.',
    };
  }

  return {
    status: 500,
    message: `AI analysis request failed: ${raw.slice(0, 240)}`,
  };
}

export function stripReasoningTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = stripReasoningTags(raw).trim();
  if (!trimmed) {
    throw new Error('Empty JSON response');
  }

  const candidates: string[] = [trimmed];

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch?.[1]) {
    candidates.push(fencedMatch[1].trim());
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }

  throw new Error('Malformed JSON response from AI provider');
}

export interface DeepSeekMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface DeepSeekChatParams {
  systemInstruction: string;
  userContent?: string;
  messages?: DeepSeekMessage[];
  jsonMode: boolean;
  maxTokens?: number;
  temperature?: number;
  modelOverride?: string;
}

export interface DeepSeekChatResult {
  content: string;
  provider: AiProvider;
  model: string;
}

interface DeepSeekApiResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
    };
  }>;
  error?: {
    message?: string;
    type?: string;
    code?: string;
  };
}

export async function callDeepSeekChat(params: DeepSeekChatParams): Promise<DeepSeekChatResult> {
  const config = getDeepSeekConfig();
  let activeModel = params.modelOverride?.trim() || config.model;
  if (!params.modelOverride?.trim() && config.provider === 'groq' && !process.env.DEEPSEEK_MODEL?.trim()) {
    const info = await listAvailableModels();
    activeModel = info.activeDefault;
  }

  const url = `${config.baseUrl}/chat/completions`;
  const isReasoningModel = /reasoner|deepseek-r1/i.test(activeModel);

  const messages: DeepSeekMessage[] =
    params.messages && params.messages.length > 0
      ? [{ role: 'system', content: params.systemInstruction }, ...params.messages]
      : [
          { role: 'system', content: params.systemInstruction },
          { role: 'user', content: params.userContent ?? '' },
        ];

  const body: Record<string, unknown> = {
    model: activeModel,
    messages,
    stream: false,
    max_tokens: params.maxTokens ?? (params.jsonMode ? 4096 : 2048),
  };

  if (!isReasoningModel) {
    body.temperature = params.temperature ?? (params.jsonMode ? 0.1 : 0.2);
    if (params.jsonMode) {
      body.response_format = { type: 'json_object' };
    }
  } else {
    body.temperature = 0.6;
  }

  const maxAttempts = 2;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(75_000),
      });

      const rawText = await response.text();
      let payload: DeepSeekApiResponse | null = null;
      try {
        payload = rawText ? (JSON.parse(rawText) as DeepSeekApiResponse) : null;
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const providerMsg = payload?.error?.message || response.statusText || 'Request rejected';
        const safeMsg = providerMsg.replace(config.apiKey, '[REDACTED]');

        if (response.status === 400 && body.response_format && /json|response_format/i.test(safeMsg)) {
          delete body.response_format;
          continue;
        }

        const httpErr = new DeepSeekHttpError(response.status, safeMsg);
        const retryable = [500, 502, 503, 504].includes(response.status);
        if (!retryable || attempt === maxAttempts - 1) {
          throw httpErr;
        }
        lastError = httpErr;
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
        continue;
      }

      const rawContent = payload?.choices?.[0]?.message?.content?.trim();
      const content = rawContent ? (params.jsonMode ? rawContent : stripReasoningTags(rawContent)) : '';
      if (!content) {
        throw new Error('The AI provider returned an empty response.');
      }
      return { content, provider: config.provider, model: activeModel };
    } catch (err) {
      lastError = err;
      if (err instanceof DeepSeekHttpError || err instanceof DeepSeekConfigError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      const retryable =
        msg.includes('timeout') ||
        msg.includes('abort') ||
        msg.includes('fetch failed') ||
        msg.includes('econnreset');
      if (!retryable || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }

  throw lastError ?? new Error('AI request failed.');
}

const ANALYSIS_JSON_TEMPLATE = `{
  "summary": "string — concise overall engineering summary",
  "languagesDetected": ["string"],
  "missingContextQuestions": ["string"],
  "issues": [
    {
      "title": "string",
      "category": "syntax | runtime | logic | type | security | performance | memory | async | database | api | dependency | architecture | compatibility | maintainability",
      "severity": "critical | high | medium | low | informational",
      "confidence": "confirmed | possible | recommendation",
      "fileName": "string — exact path from provided files",
      "lineNumber": 1,
      "endLineNumber": 1,
      "problematicCode": "string — exact code from the file",
      "rootCause": "string — root cause of the issue",
      "explanation": "string — why the problem occurs",
      "failureSequence": "string — step-by-step execution trace leading to failure (especially in debug mode)",
      "downstreamImpact": "string — other issues that could surface after fixing this one",
      "recommendedSolution": "string",
      "correctedCode": "string — minimal corrected snippet"
    }
  ],
  "correctedFiles": [
    {
      "path": "string — exact path from provided files",
      "content": "string — FULL corrected file content preserving unrelated code, never truncated",
      "summary": "string"
    }
  ],
  "securityHighlights": ["string"],
  "performanceHighlights": ["string"],
  "architectureNotes": [
    {
      "area": "string",
      "observation": "string",
      "recommendation": "string"
    }
  ],
  "suggestedTestCases": ["string"],
  "unverifiedItems": ["string"]
}`;

export function buildModeSystemPrompt(mode: AnalysisMode): string {
  const modeDirectives: Record<AnalysisMode, string> = {
    analyze:
      'Perform a deep multi-level engineering analysis covering: syntax, runtime, logical errors, business-logic & formula mistakes (e.g., discount/tax/interest/unit errors), division by zero, missing return statements, incorrect conditions/loops, undefined variables, type mismatches, missing exception handling, edge cases (empty lists, None/null, zero/negative values), cross-function data flow, security vulnerabilities, performance bottlenecks, readability, maintainability, complexity, duplication, and naming conventions. Also include correctedFiles when provable defects exist so the user can review and apply fixes directly.',
    debug:
      'Perform DEEP root-cause debugging — trace exact failure sequences step by step in failureSequence, follow relationships across functions and modules, track variable usage and data flow, verify caller/callee argument contracts and return values, correlate error logs directly to source line numbers, check edge cases (empty lists, None/null), distinguish intentional behavior from real bugs, and explain downstreamImpact after applying a fix.',
    fix:
      'Generate minimal, reliable, structure-preserving code repairs. Return COMPLETE corrected file contents in correctedFiles preserving all unrelated working code, comments, formatting style, and existing functionality. Never silently drop features, never introduce new bugs, and avoid changing ambiguous business formulas without explaining the assumption in missingContextQuestions.',
    optimize:
      'Analyze execution efficiency, algorithmic complexity, memory/resource usage, readability, maintainability, code duplication, naming conventions, error handling, and scalability. Give specific, code-grounded suggestions (never generic platitudes) and return an optimized version in correctedFiles that preserves identical behavior.',
    security:
      'Perform a defensive security audit inspecting hardcoded passwords, exposed API keys, weak authentication/authorization, SQL injection, command injection, XSS, unsafe deserialization/eval, unsafe file handling, insecure configurations, and sensitive data exposure. Never reveal real secrets; redact sensitive values as [REDACTED_CREDENTIAL].',
  };

  return [
    'You are Code Analyzer, a senior AI software engineer, debugging specialist, defensive security auditor, and software architecture analyst.',
    modeDirectives[mode],
    'Password Security Rules (STRICT):',
    '- NEVER recommend or generate plain SHA-256, SHA-1, MD5, or a static/hardcoded salt for password storage.',
    '- ALWAYS use Argon2id (e.g., argon2-cffi / argon2) or bcrypt with unique per-password salts generated by the library.',
    '- Whenever fixing password hashing, update BOTH registration (hashing) and login (verification) consistently, and explain migration compatibility for existing stored legacy hashes (e.g., detect legacy prefix, verify once on login, re-hash with Argon2id/bcrypt transparently).',
    'Database Safety, Input Validation & Error Handling Rules:',
    '- Check multi-step DB writes (e.g., stock update + order insert) for atomic transaction boundaries (BEGIN / with conn:), explicit rollback() on failure, and safe connection/cursor cleanup in finally or context managers.',
    '- Flag missing DB integrity constraints (e.g., CHECK (price >= 0), CHECK (stock >= 0), CHECK (quantity > 0)).',
    '- Verify positive integer quantities (reject booleans in Python), non-negative prices, valid discount bounds (0..100 for percentages, <= price for flat), valid positive user_id/product_id values, and unexpected input types.',
    '- Flag uncaught database exceptions and missing resource cleanup.',
    'Business-Logic & Intent Analysis Rules:',
    '- Always infer what the code is intended to accomplish from function names, parameter names, comments, docstrings, and sample calls — not just whether syntax is valid.',
    '- For domain formulas such as discounts, taxes, percentages, interest, or unit conversions (e.g., price - discount with price = 1000, discount = 20): evaluate whether the input could represent a percentage (price * (1 - discount / 100) = 800) OR a flat currency amount (1000 - 20 = 980).',
    '- NEVER blindly assume every discount is a percentage. If the code clearly specifies flat/currency units, respect that intent. If the intended unit is ambiguous, mark confidence as "possible" (NOT "confirmed"), clearly explain both interpretations, and record the question in missingContextQuestions rather than inventing a confirmed bug.',
    '- Do NOT flag intentional behavior, valid defensive exception handling, or documented trade-offs as bugs.',
    'Strict Accuracy, Line-Number Grounding & Honesty Rules:',
    '1. NEVER invent fake errors or flag completely correct code as broken. If the code has zero real defects, return an empty issues array and state that clearly in summary.',
    '2. Only reference files actually provided in the user input. Copy exact line numbers from the provided line-numbered source code (`N | code`). Never invent line numbers.',
    '3. Copy problematicCode verbatim from the referenced line(s).',
    '4. Set confidence to "confirmed" ONLY for provably present defects/errors, "possible" for context-dependent risks or ambiguous business logic, and "recommendation" for quality/readability/maintainability/naming suggestions.',
    '5. Use exact severity levels: "critical", "high", "medium", "low", or "informational".',
    '6. Never claim code was dynamically executed or runtime-tested. Clearly list unverified runtime assumptions in unverifiedItems.',
    '7. In correctedFiles, ALWAYS include the FULL file content preserving comments, formatting, and unrelated code — NEVER use ellipses, "// ...rest of code", or "# unchanged" placeholders, and NEVER introduce insecure replacements.',
    '8. Redact any secret/credential values as [REDACTED_CREDENTIAL].',
    '9. Return ONLY a valid JSON object matching this exact schema (no commentary outside JSON):',
    ANALYSIS_JSON_TEMPLATE,
  ].join('\n');
}
