import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DeepSeekConfigError,
  DeepSeekHttpError,
  extractJsonObject,
  getDeepSeekBaseUrl,
  getDeepSeekModelName,
  inspectDeepSeekKey,
  mapDeepSeekError,
  normalizeApiKey,
} from './deepseek';

test('extractJsonObject parses plain JSON, fenced JSON, and JSON surrounded by prose', () => {
  assert.deepEqual(extractJsonObject('{"summary":"ok","issues":[]}'), {
    summary: 'ok',
    issues: [],
  });

  assert.deepEqual(
    extractJsonObject('```json\n{"summary":"fenced","issues":[]}\n```'),
    { summary: 'fenced', issues: [] }
  );

  assert.deepEqual(
    extractJsonObject('Here is the JSON result:\n{"summary":"wrapped","issues":[]}\nDone.'),
    { summary: 'wrapped', issues: [] }
  );

  assert.throws(() => extractJsonObject('[1, 2, 3]'));
  assert.throws(() => extractJsonObject('not json at all'));
});

test('mapDeepSeekError maps config, auth, balance, rate limit, model, and timeout errors cleanly', () => {
  assert.equal(mapDeepSeekError(new DeepSeekConfigError('missing')).status, 503);
  assert.equal(mapDeepSeekError(new DeepSeekHttpError(401, 'Unauthorized')).status, 401);
  assert.equal(mapDeepSeekError(new DeepSeekHttpError(402, 'Insufficient Balance')).status, 402);
  assert.equal(mapDeepSeekError(new DeepSeekHttpError(429, 'Rate limit')).status, 429);
  assert.equal(mapDeepSeekError(new DeepSeekHttpError(404, 'Not Found')).status, 404);
  assert.equal(mapDeepSeekError(new Error('The operation was aborted due to timeout')).status, 504);
});

test('DeepSeek config defaults normalize base URL and model name', () => {
  const prevUrl = process.env.DEEPSEEK_BASE_URL;
  const prevModel = process.env.DEEPSEEK_MODEL;
  try {
    delete process.env.DEEPSEEK_BASE_URL;
    delete process.env.DEEPSEEK_MODEL;
    assert.equal(getDeepSeekBaseUrl(), 'https://api.deepseek.com');
    assert.equal(getDeepSeekModelName(), 'deepseek-chat');

    process.env.DEEPSEEK_BASE_URL = 'https://api.deepseek.com///';
    process.env.DEEPSEEK_MODEL = 'deepseek-reasoner';
    assert.equal(getDeepSeekBaseUrl(), 'https://api.deepseek.com');
    assert.equal(getDeepSeekModelName(), 'deepseek-reasoner');
  } finally {
    if (prevUrl === undefined) delete process.env.DEEPSEEK_BASE_URL;
    else process.env.DEEPSEEK_BASE_URL = prevUrl;
    if (prevModel === undefined) delete process.env.DEEPSEEK_MODEL;
    else process.env.DEEPSEEK_MODEL = prevModel;
  }
});

test('normalizeApiKey strips quotes, whitespace, and Bearer prefix', () => {
  assert.equal(normalizeApiKey('  "sk-abc123"  '), 'sk-abc123');
  assert.equal(normalizeApiKey("'Bearer sk-abc123'"), 'sk-abc123');
  assert.equal(normalizeApiKey('Bearer   sk-abc123\n'), 'sk-abc123');
  assert.equal(normalizeApiKey(undefined), '');
});

test('inspectDeepSeekKey flags placeholders, wrong-provider keys, and auto-routes Groq keys safely', () => {
  assert.equal(inspectDeepSeekKey('', 'https://api.deepseek.com').status, 'missing');
  assert.equal(inspectDeepSeekKey('MY_DEEPSEEK_API_KEY', 'https://api.deepseek.com').status, 'placeholder');
  assert.equal(inspectDeepSeekKey('sk-or-v1-fakekey', 'https://api.deepseek.com').status, 'openrouter_mismatch');
  assert.equal(inspectDeepSeekKey('sk-or-v1-fakekey', 'https://openrouter.ai/api/v1').status, 'ready');
  assert.equal(inspectDeepSeekKey('AIzaFakeKey123', 'https://api.deepseek.com').status, 'google_key_mismatch');
  assert.equal(inspectDeepSeekKey('sk-proj-fakekey', 'https://api.deepseek.com').status, 'openai_key_mismatch');
  assert.equal(inspectDeepSeekKey('sk-abc def', 'https://api.deepseek.com').status, 'invalid_format');
  assert.equal(inspectDeepSeekKey('sk-validformat1234', 'https://api.deepseek.com').status, 'ready');

  const groqCheck = inspectDeepSeekKey('gsk_fakekey1234');
  assert.equal(groqCheck.status, 'ready');
  assert.equal(groqCheck.provider, 'groq');
  assert.equal(groqCheck.autoRoutedFromGroqKey, true);

  assert.deepEqual(
    extractJsonObject('<think>internal reasoning</think>\n{"summary":"clean","issues":[]}'),
    { summary: 'clean', issues: [] }
  );
});
