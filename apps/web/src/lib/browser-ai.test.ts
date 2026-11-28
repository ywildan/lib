// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiProfile } from '@studyshelf/shared';
import {
  browserDirectKeyStorageKey,
  fetchBrowserDirectModels,
  streamBrowserDirectChat,
} from './browser-ai.js';

const profile: AiProfile = {
  id: 'profile-1',
  userId: 'user-1',
  name: 'Test provider',
  baseUrl: 'https://provider.example/v1',
  hasApiKey: false,
  apiKeyHint: null,
  chatModel: 'mock-chat',
  embedModel: '',
  params: {
    temperature: 0.2,
    maxOutputTokens: 512,
    contextWindow: 4096,
    timeoutMs: 5000,
  },
  customHeaderKeys: [],
  supportsTools: 'auto',
  browserDirect: true,
  isActive: true,
  createdAt: '',
  updatedAt: '',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('browser-direct AI client', () => {
  it('streams directly to the configured endpoint without contacting the StudyShelf API', async () => {
    const text = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const completion = 'data: {"choices":[{"delta":{"content":"Grounded answer"}}]}\r\n\r\n';
        controller.enqueue(text.encode(completion.slice(0, -3)));
        controller.enqueue(text.encode('\n\r'));
        controller.enqueue(text.encode('\ndata: [DONE]\r\n\r\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const tokens: string[] = [];

    const result = await streamBrowserDirectChat({
      profile,
      apiKey: 'browser-only-secret',
      customHeaders: { 'X-StudyShelf-Test': 'direct-header' },
      passages: [
        {
          itemId: 'item-1',
          meetingNumber: 3,
          pageNo: 2,
          pageKind: 'Slide',
          filename: 'normalization.pptx',
          text: 'BCNF requires every determinant to be a superkey.',
        },
      ],
      question: 'Explain BCNF.',
      history: [{ role: 'user', content: 'What is 3NF?' }],
      options: {
        length: 'standard',
        level: 'normal',
        lang: 'en',
        uiLocale: 'en',
      },
      signal: new AbortController().signal,
      onToken: (token) => tokens.push(token),
    });

    expect(result.content).toBe('Grounded answer');
    expect(tokens.join('')).toBe('Grounded answer');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://provider.example/v1/chat/completions'
    );
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.redirect).toBe('error');
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer browser-only-secret');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-studyshelf-test')).toBe('direct-header');
    const requestBody = JSON.parse(String(init.body)) as {
      model: string;
      stream: boolean;
      messages: Array<{ role: string; content: string }>;
    };
    expect(requestBody).toMatchObject({ model: 'mock-chat', stream: true });
    expect(requestBody.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'user',
    ]);
    expect(requestBody.messages[0].content).toContain('<source');
    expect(requestBody.messages[0].content).toContain('BCNF requires');
    expect(requestBody.messages[0].content).not.toContain('browser-only-secret');
    expect(browserDirectKeyStorageKey(profile.id)).toBe('ss_browser_direct_key:profile-1');
  });

  it('supports unauthenticated local endpoints and discovers models directly', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'small-chat' }, { id: 'study-chat' }],
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'OK' } }],
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const models = await fetchBrowserDirectModels({
      baseUrl: 'http://localhost:11434',
    });
    expect(models).toEqual(['small-chat', 'study-chat']);
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:11434/v1/models');
    const modelsInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect(new Headers(modelsInit.headers).has('authorization')).toBe(false);

    const result = await streamBrowserDirectChat({
      profile: { ...profile, baseUrl: 'http://localhost:11434/v1' },
      passages: [],
      question: 'Reply with OK.',
      options: {
        length: 'brief',
        level: 'normal',
        lang: 'en',
        uiLocale: 'en',
      },
      signal: new AbortController().signal,
      onToken: () => undefined,
    });
    expect(result.content).toBe('OK');
    const chatInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(new Headers(chatInit.headers).has('authorization')).toBe(false);
  });

  it('rejects URL credentials and refuses redirects before exposing the browser key', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      streamBrowserDirectChat({
        profile: { ...profile, baseUrl: 'https://user:pass@provider.example/v1' },
        apiKey: 'browser-only-secret',
        passages: [],
        question: 'hello',
        options: {
          length: 'brief',
          level: 'normal',
          lang: 'en',
          uiLocale: 'en',
        },
        signal: new AbortController().signal,
        onToken: () => undefined,
      })
    ).rejects.toThrow('without credentials');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
