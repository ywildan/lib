import { assertSafeAiUrl } from './ssrf.js';

export interface ProviderConnectionConfig {
  baseUrl: string;
  apiKey?: string | null;
  customHeaders?: Record<string, string>;
  timeoutSecs?: number;
  allowPrivateUrls: boolean;
  fetchImpl?: typeof fetch;
  skipDnsLookup?: boolean;
}

export interface OpenAiToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type OpenAiChatMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: OpenAiToolCall[];
    }
  | {
      role: 'tool';
      tool_call_id: string;
      content: string;
    };

export interface ChatCompletionPayload {
  model: string;
  messages: OpenAiChatMessage[];
  temperature?: number;
  max_tokens?: number;
  tools?: OpenAiToolSpec[];
  tool_choice?: 'auto' | 'none';
  stream?: boolean;
}

export class AiProviderError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isToolUnsupported: boolean;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    isToolUnsupported = false
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isToolUnsupported = isToolUnsupported;
  }
}

function buildHeaders(cfg: ProviderConnectionConfig): Headers {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const reserved = new Set([
    'authorization',
    'connection',
    'content-length',
    'content-type',
    'host',
    'proxy-authorization',
    'transfer-encoding',
  ]);
  for (const [name, value] of Object.entries(cfg.customHeaders || {})) {
    const normalizedName = name.trim().toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(normalizedName) || reserved.has(normalizedName)) {
      throw new AiProviderError(
        400,
        'AI_INVALID_HEADER',
        'A custom HTTP header uses a reserved or invalid name.'
      );
    }
    if (/[\r\n]/.test(value)) {
      throw new AiProviderError(
        400,
        'AI_INVALID_HEADER',
        'A custom HTTP header contains invalid line breaks.'
      );
    }
    headers.set(name, value);
  }
  if (cfg.apiKey && cfg.apiKey.trim()) {
    headers.set('Authorization', `Bearer ${cfg.apiKey.trim()}`);
  }
  return headers;
}

function mapHttpError(status: number, bodyText: string): AiProviderError {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === 'string') detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
    else if (parsed.message) detail = parsed.message;
  } catch {
    detail = bodyText.slice(0, 200);
  }

  const lower = detail.toLowerCase();
  const isToolErr =
    (status === 400 || status === 422 || status === 501) &&
    (lower.includes('tool') || lower.includes('function'));

  if (status === 401 || status === 403) {
    return new AiProviderError(
      status,
      'AI_AUTH_ERROR',
      `Authentication failed (${status}). Check your provider credentials.`
    );
  }
  if (status === 404) {
    return new AiProviderError(
      status,
      'AI_NOT_FOUND',
      'Provider endpoint or model not found (404). Check your Base URL or model name.'
    );
  }
  if (status === 429) {
    return new AiProviderError(
      status,
      'AI_RATE_LIMITED',
      'Rate limited by AI provider (429). Please wait and retry.'
    );
  }
  return new AiProviderError(
    status,
    isToolErr ? 'AI_TOOLS_UNSUPPORTED' : 'AI_UPSTREAM_ERROR',
    isToolErr
      ? `AI provider does not support the requested tools (HTTP ${status}).`
      : `AI provider returned HTTP ${status}.`,
    isToolErr
  );
}

async function guardUrl(url: string, cfg: ProviderConnectionConfig): Promise<void> {
  await assertSafeAiUrl(url, {
    allowPrivateUrls: cfg.allowPrivateUrls,
    lookupFn: cfg.skipDnsLookup
      ? (async () => [{ address: '93.184.216.34', family: 4 }]) as never
      : undefined,
  });
}

export async function fetchProviderModels(
  cfg: ProviderConnectionConfig
): Promise<string[]> {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const url = `${base}/models`;
  await guardUrl(url, cfg);

  const f = cfg.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), (cfg.timeoutSecs ?? 30) * 1000);
  try {
    const res = await f(url, {
      method: 'GET',
      redirect: 'error',
      headers: buildHeaders(cfg),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw mapHttpError(res.status, await res.text());
    }
    const json = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const list = json.data ?? json.models ?? [];
    return list
      .map((m) => m.id || (m as { name?: string }).name || '')
      .filter(Boolean);
  } finally {
    clearTimeout(timer);
  }
}

export async function testProviderConnection(
  cfg: ProviderConnectionConfig,
  model: string
): Promise<{ ok: boolean; latencyMs: number; model: string }> {
  const started = Date.now();
  await createChatCompletion(cfg, {
    model,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    max_tokens: 12,
    temperature: 0,
  });
  return {
    ok: true,
    latencyMs: Math.max(1, Date.now() - started),
    model,
  };
}

export async function createChatCompletion(
  cfg: ProviderConnectionConfig,
  payload: ChatCompletionPayload,
  externalSignal?: AbortSignal
): Promise<{
  content: string;
  toolCalls: OpenAiToolCall[];
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}> {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const url = `${base}/chat/completions`;
  await guardUrl(url, cfg);

  const f = cfg.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), (cfg.timeoutSecs ?? 120) * 1000);
  if (externalSignal) {
    externalSignal.addEventListener('abort', () => ctrl.abort(), { once: true });
  }

  try {
    const res = await f(url, {
      method: 'POST',
      redirect: 'error',
      headers: buildHeaders(cfg),
      body: JSON.stringify({ ...payload, stream: false }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw mapHttpError(res.status, await res.text());
    }
    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: OpenAiToolCall[];
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };
    const msg = json.choices?.[0]?.message;
    return {
      content: msg?.content ?? '',
      toolCalls: msg?.tool_calls ?? [],
      usage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens ?? 0,
            completionTokens: json.usage.completion_tokens ?? 0,
            totalTokens: json.usage.total_tokens ?? 0,
          }
        : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function streamChatCompletion(
  cfg: ProviderConnectionConfig,
  payload: ChatCompletionPayload,
  onDeltaToken: (token: string) => void,
  externalSignal?: AbortSignal
): Promise<{
  content: string;
  toolCalls: OpenAiToolCall[];
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}> {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const url = `${base}/chat/completions`;
  await guardUrl(url, cfg);

  const f = cfg.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), (cfg.timeoutSecs ?? 120) * 1000);
  if (externalSignal) {
    externalSignal.addEventListener('abort', () => ctrl.abort(), { once: true });
  }

  try {
    const res = await f(url, {
      method: 'POST',
      redirect: 'error',
      headers: buildHeaders(cfg),
      body: JSON.stringify({ ...payload, stream: true }),
      signal: ctrl.signal,
    });

    if (!res.ok) {
      throw mapHttpError(res.status, await res.text());
    }

    const contentType = res.headers.get('content-type') || '';
    // Fallback if upstream ignored stream=true and returned JSON directly
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as {
        choices?: Array<{
          message?: { content?: string | null; tool_calls?: OpenAiToolCall[] };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };
      const text = json.choices?.[0]?.message?.content ?? '';
      if (text) onDeltaToken(text);
      return {
        content: text,
        toolCalls: json.choices?.[0]?.message?.tool_calls ?? [],
        usage: json.usage
          ? {
              promptTokens: json.usage.prompt_tokens ?? 0,
              completionTokens: json.usage.completion_tokens ?? 0,
              totalTokens: json.usage.total_tokens ?? 0,
            }
          : undefined,
      };
    }

    if (!res.body) {
      return { content: '', toolCalls: [] };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    const toolCallMap = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();
    let usage:
      | { promptTokens: number; completionTokens: number; totalTokens: number }
      | undefined;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) continue;
        const dataPayload = line.slice(5).trim();
        if (dataPayload === '[DONE]') continue;

        try {
          const parsed = JSON.parse(dataPayload) as {
            choices?: Array<{
              delta?: {
                content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
            usage?: {
              prompt_tokens?: number;
              completion_tokens?: number;
              total_tokens?: number;
            };
          };

          const delta = parsed.choices?.[0]?.delta;
          if (delta?.content) {
            fullContent += delta.content;
            onDeltaToken(delta.content);
          }

          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const cur = toolCallMap.get(idx) ?? {
                id: tc.id || `call_${idx}`,
                name: '',
                arguments: '',
              };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.arguments += tc.function.arguments;
              toolCallMap.set(idx, cur);
            }
          }

          if (parsed.usage) {
            usage = {
              promptTokens: parsed.usage.prompt_tokens ?? 0,
              completionTokens: parsed.usage.completion_tokens ?? 0,
              totalTokens: parsed.usage.total_tokens ?? 0,
            };
          }
        } catch {
          // ignore malformed partial comment line
        }
      }
    }

    const toolCalls: OpenAiToolCall[] = Array.from(toolCallMap.entries())
      .sort(([a], [b]) => a - b)
      .map(([, v]) => ({
        id: v.id,
        type: 'function',
        function: { name: v.name, arguments: v.arguments || '{}' },
      }));

    return { content: fullContent, toolCalls, usage };
  } finally {
    clearTimeout(timer);
  }
}

export async function createProviderEmbeddings(
  cfg: ProviderConnectionConfig,
  model: string,
  inputs: string[]
): Promise<number[][]> {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const url = `${base}/embeddings`;
  await guardUrl(url, cfg);

  const f = cfg.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), (cfg.timeoutSecs ?? 60) * 1000);
  try {
    const res = await f(url, {
      method: 'POST',
      redirect: 'error',
      headers: buildHeaders(cfg),
      body: JSON.stringify({ model, input: inputs }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw mapHttpError(res.status, await res.text());
    }
    const json = (await res.json()) as {
      data?: Array<{ embedding: number[]; index?: number }>;
    };
    return (json.data ?? [])
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((d) => d.embedding);
  } finally {
    clearTimeout(timer);
  }
}
