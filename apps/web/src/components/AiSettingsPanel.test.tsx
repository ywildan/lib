// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AiSettingsPanel from './AiSettingsPanel.js';
import { en } from '../i18n/en.js';
import { I18nProvider } from '../i18n/index.js';
import { ToastProvider } from './ui/Toast.js';

const savedProfile = {
  id: 'profile-direct',
  userId: 'user-1',
  name: 'Browser-only provider',
  baseUrl: 'https://provider.example/v1',
  hasApiKey: false,
  apiKeyHint: null,
  chatModel: 'mock-model',
  embedModel: '',
  params: {
    temperature: 0.3,
    maxOutputTokens: 2048,
    contextWindow: 32768,
    timeoutMs: 120000,
    browserDirect: true,
  },
  customHeaderKeys: [],
  supportsTools: 'auto',
  browserDirect: true,
  hints: [],
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('AI provider profile browser-direct storage', () => {
  it('saves browser keys and custom headers only in per-profile localStorage', async () => {
    const requests: Array<{ url: string; method: string; body?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      requests.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });

      if (url === '/api/ai/profiles' && method === 'GET') {
        const hasProfile = requests.some((request) => request.method === 'POST');
        return new Response(JSON.stringify({ profiles: hasProfile ? [savedProfile] : [] }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/ai/profiles' && method === 'POST') {
        return new Response(JSON.stringify({ profile: savedProfile }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: { message: 'unexpected request' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider locale="en" onLocaleChange={() => undefined}>
        <ToastProvider>
          <AiSettingsPanel />
        </ToastProvider>
      </I18nProvider>
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText(en['settings.ai.baseUrl']), {
      target: { value: 'https://provider.example/v1' },
    });
    fireEvent.change(screen.getByLabelText(en['settings.ai.apiKey']), {
      target: { value: 'browser-only-api-secret' },
    });
    fireEvent.change(screen.getByLabelText(en['settings.ai.chatModel']), {
      target: { value: 'mock-model' },
    });

    const customHeadersInput = screen.getByPlaceholderText(
      '{"HTTP-Referer":"https://studyshelf.local"}'
    );
    fireEvent.change(customHeadersInput, {
      target: { value: '{"X-Private-Header":"header-only-secret"}' },
    });

    const browserDirectLabel = screen.getByText(en['settings.ai.browserDirect']);
    const browserDirectCheckbox = browserDirectLabel.closest('label')?.querySelector('input');
    expect(browserDirectCheckbox).not.toBeNull();
    fireEvent.click(browserDirectCheckbox!);

    fireEvent.submit(screen.getByRole('button', { name: en['common.save'] }).closest('form')!);

    await waitFor(() =>
      expect(requests.some((request) => request.method === 'POST')).toBe(true)
    );
    const post = requests.find((request) => request.method === 'POST')!;
    const payload = JSON.parse(post.body || '{}') as Record<string, unknown>;
    expect(payload).toMatchObject({ browserDirect: true, clearApiKey: true, customHeaders: {} });
    expect(payload).not.toHaveProperty('apiKey');
    expect(post.body).not.toContain('browser-only-api-secret');
    expect(post.body).not.toContain('header-only-secret');
    expect(localStorage.getItem('ss_browser_direct_key:profile-direct')).toBe(
      'browser-only-api-secret'
    );
    expect(localStorage.getItem('ss_browser_direct_headers:profile-direct')).toBe(
      '{"X-Private-Header":"header-only-secret"}'
    );
  });
});
