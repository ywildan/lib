import { normalizeAiBaseUrl, type AiProfile } from '@studyshelf/shared';
import {
  buildSystemPrompt,
  formatContextSourcesXml,
  type SourcePassageForPrompt,
} from '@studyshelf/ai/prompts';

export interface BrowserDirectChatInput {
  profile: AiProfile;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  passages: SourcePassageForPrompt[];
  question: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  options: {
    length: 'brief' | 'standard' | 'detailed';
    level: 'simple' | 'normal' | 'advanced';
    lang: 'ui' | 'match_question' | 'en' | 'id';
    uiLocale: 'en' | 'id';
  };
  signal: AbortSignal;
  onToken: (token: string) => void;
}

export function browserDirectKeyStorageKey(profileId: string): string {
  return `ss_browser_direct_key:${profileId}`;
}

export function browserDirectHeadersStorageKey(profileId: string): string {
  return `ss_browser_direct_headers:${profileId}`;
}

export function parseBrowserDirectHeaders(
  rawHeaders: string | null | undefined
): Record<string, string> | undefined {
  if (!rawHeaders?.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawHeaders);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.values(parsed).some((value) => typeof value !== 'string')
    ) {
      throw new Error('Expected an object of header names and string values.');
    }
    return parsed as Record<string, string>;
  } catch {
    throw new Error('Custom provider headers must be a valid JSON object with string values.');
  }
}

export interface BrowserDirectChatResult {
  content: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

interface CompletionPayload {
  choices?: Array<{
    delta?: { content?: string | null };
    message?: { content?: string | null };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function normalizeUsage(usage: CompletionPayload['usage']) {
  if (!usage) return undefined;
  return {
    promptTokens: usage.prompt_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
  };
}

function completionText(payload: CompletionPayload): string {
  return payload.choices?.[0]?.message?.content ?? '';
}

function validateDirectEndpoint(rawBaseUrl: string): URL {
  let raw: URL;
  try {
    raw = new URL(rawBaseUrl);
  } catch {
    throw new Error('The AI provider Base URL is invalid.');
  }
  if (
    !['http:', 'https:'].includes(raw.protocol) ||
    raw.username ||
    raw.password ||
    raw.hash
  ) {
    throw new Error('The AI provider Base URL must be an HTTP(S) endpoint without credentials.');
  }
  try {
    return new URL(normalizeAiBaseUrl(rawBaseUrl).url);
  } catch {
    throw new Error('The AI provider Base URL is invalid.');
  }
}

function authHeaders(
  apiKey: string | undefined,
  accept: string,
  customHeaders?: Record<string, string>
): Headers {
  const headers = new Headers({ Accept: accept });
  const reserved = new Set([
    'accept',
    'authorization',
    'connection',
    'content-length',
    'content-type',
    'host',
    'transfer-encoding',
  ]);
  for (const [name, value] of Object.entries(customHeaders || {})) {
    const normalizedName = name.trim().toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(normalizedName) || reserved.has(normalizedName)) {
      throw new Error('A custom provider header uses a reserved or invalid header name.');
    }
    if (/[\r\n]/.test(value)) {
      throw new Error('A custom provider header contains invalid line breaks.');
    }
    headers.set(name, value);
  }
  const key = apiKey?.trim();
  if (key) headers.set('Authorization', `Bearer ${key}`);
  return headers;
}

export async function fetchBrowserDirectModels({
  baseUrl: rawBaseUrl,
  apiKey,
  customHeaders,
  timeoutMs = 30000,
}: {
  baseUrl: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  timeoutMs?: number;
}): Promise<string[]> {
  const baseUrl = validateDirectEndpoint(rawBaseUrl);
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(2000, timeoutMs));

  try {
    let response: Response;
    try {
      response = await fetch(`${baseUrl.toString().replace(/\/+$/, '')}/models`, {
        method: 'GET',
        redirect: 'error',
        headers: authHeaders(apiKey, 'application/json', customHeaders),
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) throw new Error('The AI provider request timed out.');
      throw new Error('Could not reach the AI provider. Check its CORS and network settings.');
    }
    if (!response.ok) throw new Error(`The AI provider returned HTTP ${response.status}.`);
    const json = (await response.json()) as {
      data?: Array<{ id?: string; name?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    return (json.data ?? json.models ?? [])
      .map((model) => model.id || model.name || '')
      .filter(Boolean);
  } finally {
    clearTimeout(timeout);
  }
}

function parseSseBlock(block: string): string[] {
  return block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart());
}

/**
 * Calls an OpenAI-compatible provider directly from the browser. The API key is
 * deliberately never sent to StudyShelf's server; redirects are disabled so a
 * provider cannot forward the Authorization header to another origin.
 */
export async function streamBrowserDirectChat({
  profile,
  apiKey,
  customHeaders,
  passages,
  question,
  history = [],
  options,
  signal,
  onToken,
}: BrowserDirectChatInput): Promise<BrowserDirectChatResult> {
  const baseUrl = validateDirectEndpoint(profile.baseUrl);
  const endpoint = `${baseUrl.toString().replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  let timedOut = false;
  const relayAbort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener('abort', relayAbort, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(2000, profile.params.timeoutMs || 120000));

  const system = `${buildSystemPrompt({ ...options, uiLocale: options.uiLocale })}\n\n${formatContextSourcesXml(passages)}`;
  try {
    let response: Response;
    try {
      const requestHeaders = authHeaders(
        apiKey,
        'text/event-stream, application/json',
        customHeaders
      );
      requestHeaders.set('Content-Type', 'application/json');
      response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: requestHeaders,
        body: JSON.stringify({
          model: profile.chatModel,
          messages: [
            { role: 'system', content: system },
            ...history,
            { role: 'user', content: question },
          ],
          temperature: profile.params.temperature,
          max_tokens: profile.params.maxOutputTokens,
          stream: true,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (signal.aborted || timedOut) throw error;
      throw new Error('Could not reach the AI provider. Check its CORS and network settings.');
    }

    if (!response.ok) throw new Error(`The AI provider returned HTTP ${response.status}.`);
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as CompletionPayload;
      const content = completionText(payload);
      if (content) onToken(content);
      return { content, usage: normalizeUsage(payload.usage) };
    }
    if (!response.body) throw new Error('The AI provider returned an empty response.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let usage: BrowserDirectChatResult['usage'];
    let finished = false;

    const processBlock = (block: string) => {
      for (const data of parseSseBlock(block)) {
        if (!data || data === '[DONE]') {
          if (data === '[DONE]') finished = true;
          continue;
        }
        let payload: CompletionPayload;
        try {
          payload = JSON.parse(data) as CompletionPayload;
        } catch {
          continue;
        }
        const delta = payload.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta) {
          content += delta;
          onToken(delta);
        }
        usage = normalizeUsage(payload.usage) ?? usage;
      }
    };

    try {
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          processBlock(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          if (finished) break;
          boundary = buffer.indexOf('\n\n');
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) processBlock(buffer);
    } finally {
      reader.releaseLock();
    }

    return { content, usage };
  } catch (error) {
    if (signal.aborted) throw error;
    if (timedOut) throw new Error('The AI provider request timed out.');
    if (error instanceof Error && error.message.startsWith('The AI provider ')) throw error;
    throw error;
  } finally {
    signal.removeEventListener('abort', relayAbort);
    clearTimeout(timeout);
  }
}
