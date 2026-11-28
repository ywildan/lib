import React, { useCallback, useEffect, useState } from 'react';
import {
  normalizeAiBaseUrl,
  type AiProfile,
  type ToolSupportSetting,
} from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest } from '../lib/api.js';
import {
  browserDirectHeadersStorageKey,
  browserDirectKeyStorageKey,
  fetchBrowserDirectModels,
  parseBrowserDirectHeaders,
  streamBrowserDirectChat,
} from '../lib/browser-ai.js';
import { Icon } from './ui/Icons.js';
import { useToast } from './ui/Toast.js';

export default function AiSettingsPanel() {
  const { t } = useI18n();
  const { pushToast } = useToast();

  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [name, setName] = useState('OpenAI-Compatible Provider');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [chatModel, setChatModel] = useState('');
  const [embedModel, setEmbedModel] = useState('');
  const [temperature, setTemperature] = useState(0.3);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [contextWindow, setContextWindow] = useState(32768);
  const [timeoutSecs, setTimeoutSecs] = useState(120);
  const [supportsTools, setSupportsTools] = useState<ToolSupportSetting>('auto');
  const [browserDirect, setBrowserDirect] = useState(false);
  const [headersJson, setHeadersJson] = useState('');

  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadProfiles = useCallback(async () => {
    const res = await apiRequest<{ profiles: AiProfile[] }>('/api/ai/profiles');
    setProfiles(res.profiles);
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const selectProfileToEdit = (p: AiProfile) => {
    setEditingId(p.id);
    setName(p.name);
    setBaseUrl(p.baseUrl);
    setApiKey('');
    setChatModel(p.chatModel);
    setEmbedModel(p.embedModel || '');
    setTemperature(p.params.temperature);
    setMaxTokens(p.params.maxOutputTokens);
    setContextWindow(p.params.contextWindow);
    setTimeoutSecs(Math.round(p.params.timeoutMs / 1000));
    setSupportsTools(p.supportsTools);
    setBrowserDirect(Boolean(p.browserDirect));
    setHeadersJson(
      p.browserDirect
        ? localStorage.getItem(browserDirectHeadersStorageKey(p.id)) || ''
        : ''
    );
    setTestResult(null);
  };

  const resetNewForm = () => {
    setEditingId(null);
    setName('My AI Provider');
    setBaseUrl('');
    setApiKey('');
    setChatModel('');
    setEmbedModel('');
    setTemperature(0.3);
    setMaxTokens(2048);
    setContextWindow(32768);
    setTimeoutSecs(120);
    setSupportsTools('auto');
    setBrowserDirect(false);
    setHeadersJson('');
    setTestResult(null);
  };

  let normHints: string[] = [];
  if (baseUrl.trim()) {
    try {
      normHints = normalizeAiBaseUrl(baseUrl).hints;
    } catch {
      normHints = [];
    }
  }

  const handleFetchModels = async () => {
    setBusy(true);
    try {
      let models: string[];
      if (browserDirect) {
        const localKey = editingId
          ? localStorage.getItem(browserDirectKeyStorageKey(editingId)) || ''
          : '';
        const localHeaders = editingId
          ? localStorage.getItem(browserDirectHeadersStorageKey(editingId))
          : null;
        models = await fetchBrowserDirectModels({
          baseUrl,
          apiKey: apiKey.trim() || localKey,
          customHeaders: parseBrowserDirectHeaders(headersJson.trim() ? headersJson : localHeaders),
          timeoutMs: timeoutSecs * 1000,
        });
      } else {
        const res = await apiRequest<{ models: string[] }>('/api/ai/models', {
          method: 'POST',
          body: JSON.stringify(
            editingId && !apiKey ? { profileId: editingId } : { baseUrl, apiKey }
          ),
        });
        models = res.models;
      }
      setFetchedModels(models);
      if (models[0] && !chatModel) setChatModel(models[0]);
      pushToast({
        variant: 'info',
        message: `Loaded ${models.length} model(s)`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof Error ? err.message : 'Failed to fetch models',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      if (browserDirect) {
        const normalizedUrl = normalizeAiBaseUrl(baseUrl).url;
        const localKey = editingId
          ? localStorage.getItem(browserDirectKeyStorageKey(editingId)) || ''
          : '';
        const localHeaders = editingId
          ? localStorage.getItem(browserDirectHeadersStorageKey(editingId))
          : null;
        const directHeaders = parseBrowserDirectHeaders(
          headersJson.trim() ? headersJson : localHeaders
        );
        const startedAt = Date.now();
        const profile: AiProfile = {
          id: editingId || 'direct-test',
          userId: '',
          name,
          baseUrl: normalizedUrl,
          hasApiKey: Boolean(apiKey || localKey),
          apiKeyHint: null,
          chatModel,
          embedModel,
          params: {
            temperature,
            maxOutputTokens: maxTokens,
            contextWindow,
            timeoutMs: timeoutSecs * 1000,
            browserDirect: true,
          },
          customHeaderKeys: [],
          supportsTools,
          browserDirect: true,
          isActive: true,
          createdAt: '',
          updatedAt: '',
        };
        await streamBrowserDirectChat({
          profile,
          apiKey: apiKey.trim() || localKey,
          customHeaders: directHeaders,
          passages: [],
          question: 'Reply with OK.',
          options: { length: 'brief', level: 'normal', lang: 'en', uiLocale: 'en' },
          signal: new AbortController().signal,
          onToken: () => undefined,
        });
        setTestResult({
          ok: true,
          message: t('ai.testSuccess', { ms: Math.max(1, Date.now() - startedAt) }),
        });
        return;
      }

      const res =
        editingId && !apiKey
          ? await apiRequest<{ latencyMs: number; model: string }>(
              `/api/ai/profiles/${editingId}/test`,
              { method: 'POST' }
            )
          : await apiRequest<{ latencyMs: number; model: string }>('/api/ai/test', {
              method: 'POST',
              body: JSON.stringify({
                baseUrl,
                apiKey: apiKey || undefined,
                chatModel,
                timeoutMs: timeoutSecs * 1000,
              }),
            });

      setTestResult({
        ok: true,
        message: t('ai.testSuccess', { ms: res.latencyMs }),
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Connection failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const customHeaders = parseBrowserDirectHeaders(headersJson);

      const browserDirectKey = apiKey.trim();
      const previousBrowserKey = editingId
        ? localStorage.getItem(browserDirectKeyStorageKey(editingId)) || ''
        : '';
      const editingProfile = profiles.find((profile) => profile.id === editingId);
      if (
        browserDirect &&
        editingProfile?.hasApiKey &&
        !browserDirectKey &&
        !previousBrowserKey
      ) {
        throw new Error(t('settings.ai.reenterKeyForBrowserDirect'));
      }

      const payload: Record<string, unknown> = {
        name,
        baseUrl,
        chatModel,
        embedModel: embedModel.trim(),
        params: {
          temperature,
          maxOutputTokens: maxTokens,
          contextWindow,
          timeoutMs: timeoutSecs * 1000,
          browserDirect,
        },
        supportsTools,
        browserDirect,
        customHeaders: browserDirect ? {} : customHeaders,
        isActive: true,
      };
      if (browserDirect) payload.clearApiKey = true;
      else if (browserDirectKey) payload.apiKey = browserDirectKey;

      let savedProfileId = editingId;
      if (editingId) {
        const result = await apiRequest<{ profile: AiProfile }>(`/api/ai/profiles/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        savedProfileId = result.profile.id;
      } else {
        const result = await apiRequest<{ profile: AiProfile }>('/api/ai/profiles', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedProfileId = result.profile.id;
      }

      if (savedProfileId && browserDirect) {
        if (browserDirectKey) {
          localStorage.setItem(browserDirectKeyStorageKey(savedProfileId), browserDirectKey);
        }
        if (headersJson.trim()) {
          localStorage.setItem(
            browserDirectHeadersStorageKey(savedProfileId),
            JSON.stringify(customHeaders || {})
          );
        } else {
          localStorage.removeItem(browserDirectHeadersStorageKey(savedProfileId));
        }
      } else if (savedProfileId) {
        localStorage.removeItem(browserDirectKeyStorageKey(savedProfileId));
        localStorage.removeItem(browserDirectHeadersStorageKey(savedProfileId));
      }

      setApiKey('');
      await loadProfiles();
      pushToast({ variant: 'success', message: t('common.save') });
    } catch (err) {
      pushToast({
        variant: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Invalid profile settings or custom headers JSON',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="p-6 rounded-2xl bg-surface border border-border space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-primary">{t('settings.tab.ai')}</h2>
          <button
            type="button"
            onClick={resetNewForm}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold inline-flex items-center gap-1"
          >
            <Icon name="plus" className="w-3.5 h-3.5" />
            <span>{t('settings.ai.newProfile')}</span>
          </button>
        </div>

        {profiles.length > 0 && (
          <div className="space-y-2">
            {profiles.map((p) => (
              <div
                key={p.id}
                className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                  p.isActive ? 'border-accent bg-accent-soft/25' : 'border-border bg-app'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-primary">{p.name}</span>
                    {p.isActive && (
                      <span className="px-2 py-0.5 rounded bg-accent text-accent-fg text-[11px] font-bold">
                        {t('settings.ai.active')}
                      </span>
                    )}
                    {p.apiKeyHint && (
                      <span className="text-xs font-mono text-muted">{p.apiKeyHint}</span>
                    )}
                  </div>
                  <p className="text-xs text-secondary truncate">
                    {p.baseUrl} · <strong>{p.chatModel}</strong>
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  {!p.isActive && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest(`/api/ai/profiles/${p.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ isActive: true }),
                        });
                        await loadProfiles();
                      }}
                      className="px-2.5 py-1 rounded border border-border bg-surface text-xs font-semibold"
                    >
                      {t('settings.ai.setActive')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => selectProfileToEdit(p)}
                    className="px-2.5 py-1 rounded border border-border bg-surface text-xs font-semibold"
                  >
                    {t('common.edit')}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiRequest(`/api/ai/profiles/${p.id}`, { method: 'DELETE' });
                      localStorage.removeItem(browserDirectKeyStorageKey(p.id));
                      localStorage.removeItem(browserDirectHeadersStorageKey(p.id));
                      if (editingId === p.id) resetNewForm();
                      await loadProfiles();
                    }}
                    className="px-2.5 py-1 rounded border border-border bg-surface text-xs font-semibold text-danger"
                  >
                    {t('common.delete')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <form
        onSubmit={(e) => void handleSave(e)}
        className="p-6 rounded-2xl bg-surface border border-border space-y-4"
      >
        <h3 className="font-bold text-base text-primary">
          {editingId ? `${t('common.edit')}: ${name}` : t('settings.ai.newProfile')}
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label htmlFor="ai-name" className="block text-xs font-semibold text-secondary">
              {t('settings.ai.profileName')}
            </label>
            <input
              id="ai-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full min-h-touch px-3 py-2 rounded-xl bg-app border border-border text-sm text-primary"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="ai-url" className="block text-xs font-semibold text-secondary">
              {t('settings.ai.baseUrl')}
            </label>
            <input
              id="ai-url"
              type="url"
              required
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://your-provider.example/v1"
              className="w-full min-h-touch px-3 py-2 rounded-xl bg-app border border-border text-sm text-primary"
            />
            {normHints.map((h, i) => (
              <p key={i} className="text-[11px] text-accent">
                {h}
              </p>
            ))}
          </div>

          <div className="space-y-1">
            <label htmlFor="ai-key" className="block text-xs font-semibold text-secondary">
              {t('settings.ai.apiKey')}
            </label>
            <input
              id="ai-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                editingId
                  ? t('settings.ai.keepExistingKey')
                  : t('settings.ai.apiKeyPlaceholder')
              }
              className="w-full min-h-touch px-3 py-2 rounded-xl bg-app border border-border text-sm text-primary"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label
                htmlFor="ai-model"
                className="block text-xs font-semibold text-secondary"
              >
                {t('settings.ai.chatModel')}
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleFetchModels()}
                className="text-xs font-semibold text-accent hover:underline"
              >
                {t('settings.ai.fetchModels')}
              </button>
            </div>
            <input
              id="ai-model"
              list="ai-models-list"
              required
              value={chatModel}
              placeholder={t('settings.ai.modelPlaceholder')}
              onChange={(e) => setChatModel(e.target.value)}
              className="w-full min-h-touch px-3 py-2 rounded-xl bg-app border border-border text-sm text-primary"
            />
            <datalist id="ai-models-list">
              {fetchedModels.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>

          <div className="space-y-1 sm:col-span-2">
            <label
              htmlFor="ai-embed-model"
              className="block text-xs font-semibold text-secondary"
            >
              {t('settings.ai.embedModel')}
            </label>
            <input
              id="ai-embed-model"
              type="text"
              value={embedModel}
              onChange={(e) => setEmbedModel(e.target.value)}
              placeholder={t('settings.ai.embedModelPlaceholder')}
              className="w-full min-h-touch px-3 py-2 rounded-xl bg-app border border-border text-sm text-primary"
            />
          </div>
        </div>

        <details className="rounded-xl border border-border bg-app p-3">
          <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-secondary">
            {t('settings.ai.advanced')}
          </summary>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
            <div>
              <label className="block text-xs text-secondary mb-1">
                {t('settings.ai.temperature')}
              </label>
              <input
                type="number"
                step={0.1}
                min={0}
                max={2}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-secondary mb-1">
                {t('settings.ai.maxTokens')}
              </label>
              <input
                type="number"
                min={64}
                max={32768}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-secondary mb-1">
                {t('settings.ai.contextWindow')}
              </label>
              <input
                type="number"
                min={2048}
                max={2000000}
                value={contextWindow}
                onChange={(e) => setContextWindow(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-secondary mb-1">
                {t('settings.ai.timeoutMs')}
              </label>
              <input
                type="number"
                min={2000}
                max={180000}
                step={1000}
                value={timeoutSecs * 1000}
                onChange={(e) => setTimeoutSecs(Math.round(Number(e.target.value) / 1000))}
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-secondary mb-1">
                {t('settings.ai.supportsTools')}
              </label>
              <select
                value={supportsTools}
                onChange={(e) => setSupportsTools(e.target.value as ToolSupportSetting)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs"
              >
                <option value="auto">{t('settings.ai.toolAuto')}</option>
                <option value="enabled">{t('settings.ai.toolOn')}</option>
                <option value="disabled">{t('settings.ai.toolOff')}</option>
              </select>
            </div>

            <div className="col-span-2 sm:col-span-4 space-y-1">
              <label className="block text-xs text-secondary">
                {t('settings.ai.customHeaders')}
              </label>
              <input
                type="text"
                value={headersJson}
                onChange={(e) => setHeadersJson(e.target.value)}
                placeholder='{"HTTP-Referer":"https://studyshelf.local"}'
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs font-mono"
              />
            </div>

            <div className="col-span-2 sm:col-span-4 pt-1">
              <label className="flex items-start gap-2 text-xs text-primary cursor-pointer">
                <input
                  type="checkbox"
                  checked={browserDirect}
                  onChange={(e) => setBrowserDirect(e.target.checked)}
                  className="mt-0.5 rounded border-border"
                />
                <span>{t('settings.ai.browserDirect')}</span>
              </label>
            </div>
          </div>
        </details>

        {testResult && (
          <div
            role="status"
            className={`p-3 rounded-xl border text-xs font-semibold ${
              testResult.ok
                ? 'bg-success-soft border-success text-success'
                : 'bg-danger-soft border-danger text-danger'
            }`}
          >
            {testResult.message}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTestConnection()}
            className="min-h-touch px-4 py-2 rounded-xl border border-border-strong bg-app text-xs font-semibold text-primary"
          >
            {t('settings.ai.testConnection')}
          </button>

          <button
            type="submit"
            disabled={busy}
            className="min-h-touch px-5 py-2 rounded-xl bg-accent text-accent-fg text-xs font-semibold hover:bg-accent-hover"
          >
            {t('common.save')}
          </button>
        </div>
      </form>
    </div>
  );
}
