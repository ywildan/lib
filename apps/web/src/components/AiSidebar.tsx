import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiProfile,
  Citation,
  ContextScope,
  ContextScopeType,
  Course,
  Item,
  Meeting,
} from '@studyshelf/shared';
import type { SourcePassageForPrompt } from '@studyshelf/ai/prompts';
import { useI18n } from '../i18n/index.js';
import { apiRequest, getCsrfToken } from '../lib/api.js';
import {
  browserDirectHeadersStorageKey,
  browserDirectKeyStorageKey,
  parseBrowserDirectHeaders,
  streamBrowserDirectChat,
} from '../lib/browser-ai.js';
import { matchRoute, useRouter } from '../lib/router.js';
import { Icon } from './ui/Icons.js';
import { Modal } from './ui/Modal.js';
import { useToast } from './ui/Toast.js';

const MarkdownView = lazy(() => import('./MarkdownView.js'));

export interface UiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  contentMd: string;
  citations?: Citation[];
  toolSteps?: Array<{ name: string; args: unknown; summary?: string }>;
  incomplete?: boolean;
}

export default function AiSidebar({
  open,
  onClose,
  pendingPrompt,
  onConsumePendingPrompt,
}: {
  open: boolean;
  onClose: () => void;
  pendingPrompt?: string;
  onConsumePendingPrompt: () => void;
}) {
  const { t, locale } = useI18n();
  const { pathname, navigate } = useRouter();
  const { pushToast } = useToast();

  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [scopeType, setScopeType] = useState<ContextScopeType>('all_courses');
  const [routeCourseId, setRouteCourseId] = useState<string | undefined>();
  const [routeMeetingId, setRouteMeetingId] = useState<string | undefined>();
  const [routeItemId, setRouteItemId] = useState<string | undefined>();
  const [selectedWeeksInput, setSelectedWeeksInput] = useState('1,2,3');
  const [excludeItemIds, setExcludeItemIds] = useState<string[]>([]);

  const [previewInfo, setPreviewInfo] = useState<{
    totalItems: number;
    estimatedTokens: number;
    strategy: string;
    items: Array<{
      itemId: string;
      title: string;
      filename: string;
      meetingNumber: number;
      tokenCount: number;
    }>;
    passages: SourcePassageForPrompt[];
  } | null>(null);
  const [contextModalOpen, setContextModalOpen] = useState(false);

  const [lengthCtrl, setLengthCtrl] = useState<'brief' | 'standard' | 'detailed'>(
    'standard'
  );
  const [levelCtrl, setLevelCtrl] = useState<'simple' | 'normal' | 'advanced'>('normal');
  const [langCtrl, setLangCtrl] = useState<'ui' | 'match_question' | 'en' | 'id'>(
    'match_question'
  );

  const [threadId, setThreadId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [liveStatusAnnouncement, setLiveStatusAnnouncement] = useState('');
  const [privacyAck, setPrivacyAck] = useState(
    () => localStorage.getItem('ss_ai_privacy_ack') === '1'
  );

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    void apiRequest<{ profiles: AiProfile[] }>('/api/ai/profiles').then((r) =>
      setProfiles(r.profiles)
    );

    const itemMatch = matchRoute('/items/:id', pathname);
    const mtgMatch = matchRoute('/courses/:id/m/:n', pathname);
    const crsMatch = matchRoute('/courses/:id', pathname);

    if (itemMatch) {
      setRouteItemId(itemMatch.id);
      setScopeType('file');
      void apiRequest<{ item: Item; meeting: Meeting; course: Course }>(
        `/api/items/${itemMatch.id}`
      )
        .then((res) => {
          setRouteCourseId(res.course.id);
          setRouteMeetingId(res.meeting.id);
        })
        .catch(() => undefined);
    } else if (mtgMatch) {
      setRouteItemId(undefined);
      setRouteCourseId(mtgMatch.id);
      setScopeType('meeting');
      void apiRequest<{ meeting: Meeting }>(
        `/api/courses/${mtgMatch.id}/meetings/${mtgMatch.n}`
      )
        .then((res) => setRouteMeetingId(res.meeting.id))
        .catch(() => undefined);
    } else if (crsMatch) {
      setRouteItemId(undefined);
      setRouteMeetingId(undefined);
      setRouteCourseId(crsMatch.id);
      setScopeType('course');
    } else {
      setScopeType('all_courses');
    }
  }, [open, pathname]);

  useEffect(() => {
    if (open && pendingPrompt) {
      setInput(pendingPrompt);
      onConsumePendingPrompt();
    }
  }, [open, pendingPrompt, onConsumePendingPrompt]);

  const buildActiveScope = useCallback((): ContextScope => {
    const meetingNumbers = selectedWeeksInput
      .split(',')
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => !Number.isNaN(n) && n >= 0);

    return {
      type: scopeType,
      courseId: routeCourseId,
      meetingIds: routeMeetingId ? [routeMeetingId] : undefined,
      itemIds: routeItemId ? [routeItemId] : undefined,
      meetingNumbers: scopeType === 'selected_meetings' ? meetingNumbers : undefined,
      excludeItemIds,
    };
  }, [
    scopeType,
    routeCourseId,
    routeMeetingId,
    routeItemId,
    selectedWeeksInput,
    excludeItemIds,
  ]);

  useEffect(() => {
    if (!open) return;
    const scope = buildActiveScope();
    void apiRequest<{
      totalItems: number;
      estimatedTokens: number;
      strategy: string;
      items: NonNullable<typeof previewInfo>['items'];
      passages: NonNullable<typeof previewInfo>['passages'];
    }>('/api/ai/context-preview', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    })
      .then((res) => setPreviewInfo(res))
      .catch(() => undefined);
  }, [open, buildActiveScope]);

  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || streaming) return;

    if (!privacyAck) {
      localStorage.setItem('ss_ai_privacy_ack', '1');
      setPrivacyAck(true);
    }

    const userMsg: UiChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      contentMd: trimmed,
    };
    const assistantTempId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantTempId, role: 'assistant', contentMd: '', citations: [], toolSteps: [] },
    ]);
    setInput('');
    setStreaming(true);
    setLiveStatusAnnouncement('');

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const activeProfile = profiles.find((p) => p.isActive) ?? profiles[0];
      if (activeProfile?.browserDirect || activeProfile?.params.browserDirect) {
        const scope = buildActiveScope();
        const browserKey = localStorage.getItem(browserDirectKeyStorageKey(activeProfile.id)) || '';
        const context = await apiRequest<{
          totalItems: number;
          estimatedTokens: number;
          strategy: string;
          items: NonNullable<typeof previewInfo>['items'];
          passages: SourcePassageForPrompt[];
        }>('/api/ai/context-preview', {
          method: 'POST',
          body: JSON.stringify({
            scope,
            query: trimmed,
            contextWindow: activeProfile.params.contextWindow,
            includeAllPassages: true,
          }),
        });
        setPreviewInfo(context);

        const completion = await streamBrowserDirectChat({
          profile: activeProfile,
          apiKey: browserKey,
          customHeaders: parseBrowserDirectHeaders(
            localStorage.getItem(browserDirectHeadersStorageKey(activeProfile.id))
          ),
          passages: context.passages,
          question: trimmed,
          history: messages
            .filter((m): m is UiChatMessage & { role: 'user' | 'assistant' } =>
              m.role === 'user' || m.role === 'assistant'
            )
            .slice(-10)
            .map((m) => ({ role: m.role, content: m.contentMd })),
          options: {
            length: lengthCtrl,
            level: levelCtrl,
            lang: langCtrl,
            uiLocale: locale,
          },
          signal: ctrl.signal,
          onToken: (delta) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantTempId ? { ...m, contentMd: m.contentMd + delta } : m
              )
            );
          },
        });

        try {
          const validated = await apiRequest<{
            cleanedContentMd: string;
            citations: Citation[];
          }>('/api/ai/validate-citations', {
            method: 'POST',
            body: JSON.stringify({ scope, content: completion.content }),
          });
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantTempId
                ? {
                    ...m,
                    contentMd: validated.cleanedContentMd,
                    citations: validated.citations,
                  }
                : m
            )
          );
        } catch (error) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantTempId
                ? { ...m, contentMd: t('ai.citationValidationFailed'), incomplete: true }
                : m
            )
          );
          throw error;
        }
        setLiveStatusAnnouncement('Study assistant response complete.');
        bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
        return;
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrf = getCsrfToken();
      if (csrf) headers['X-CSRF-Token'] = csrf;

      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          threadId,
          scope: buildActiveScope(),
          message: trimmed,
          options: {
            length: lengthCtrl,
            level: levelCtrl,
            lang: langCtrl,
          },
        }),
        signal: ctrl.signal,
      });

      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        throw new Error(errJson.error?.message || `HTTP ${res.status}`);
      }

      if (!res.body) throw new Error('Empty response stream');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';

        for (const block of blocks) {
          const lines = block.split('\n');
          let eventName = 'message';
          let dataStr = '';
          for (const ln of lines) {
            if (ln.startsWith('event:')) eventName = ln.slice(6).trim();
            else if (ln.startsWith('data:')) dataStr += ln.slice(5).trim();
          }
          if (!dataStr) continue;
          const data = JSON.parse(dataStr) as Record<string, unknown>;

          if (eventName === 'context_info' && typeof data.threadId === 'string') {
            setThreadId(data.threadId);
          } else if (eventName === 'token' && typeof data.text === 'string') {
            const delta = data.text;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantTempId ? { ...m, contentMd: m.contentMd + delta } : m
              )
            );
          } else if (eventName === 'tool_call') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantTempId
                  ? {
                      ...m,
                      toolSteps: [
                        ...(m.toolSteps || []),
                        { name: String(data.name), args: data.args },
                      ],
                    }
                  : m
              )
            );
          } else if (eventName === 'citations') {
            const cleaned = String(data.cleanedContentMd || '');
            const cites = (data.citations || []) as Citation[];
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantTempId
                  ? { ...m, contentMd: cleaned || m.contentMd, citations: cites }
                  : m
              )
            );
          } else if (eventName === 'error') {
            pushToast({
              variant: 'error',
              message: String(data.message || 'AI stream error'),
            });
          } else if (eventName === 'done') {
            if (data.incomplete) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantTempId ? { ...m, incomplete: true } : m
                )
              );
            } else {
              setLiveStatusAnnouncement('Study assistant response complete.');
            }
          }
        }
      }
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantTempId ? { ...m, incomplete: true } : m))
        );
      } else {
        pushToast({ variant: 'error', message: (err as Error).message });
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleRegenerate = () => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    setMessages((prev) => prev.slice(0, -1));
    void sendPrompt(lastUser.contentMd);
  };

  if (!open) return null;

  const activeProfile = profiles.find((p) => p.isActive) ?? profiles[0];

  return (
    <aside
      aria-label={t('ai.title')}
      className="fixed inset-x-0 bottom-0 top-14 lg:static lg:top-auto lg:w-[420px] shrink-0 z-40 bg-surface border-t lg:border-t-0 lg:border-l border-border flex flex-col max-h-[calc(100vh-3.5rem)]"
    >
      <div className="sr-only" role="status" aria-live="polite">
        {liveStatusAnnouncement}
      </div>

      <div className="p-3 border-b border-border flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="sparkle" className="w-4 h-4 text-accent shrink-0" />
          <h2 className="font-bold text-sm text-primary truncate">{t('ai.title')}</h2>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setThreadId(undefined);
              setMessages([]);
            }}
            className="px-2 py-1 rounded text-xs font-semibold text-secondary hover:bg-subtle"
          >
            {t('ai.newThread')}
          </button>
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onClose}
            className="p-1.5 rounded-lg text-secondary hover:bg-subtle"
          >
            <Icon name="close" className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="p-2.5 bg-subtle border-b border-border space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <select
            aria-label={t('ai.scope')}
            value={scopeType}
            onChange={(e) => setScopeType(e.target.value as ContextScopeType)}
            className="px-2.5 py-1 rounded-lg bg-surface border border-border font-semibold text-primary text-xs"
          >
            {routeItemId && <option value="file">{t('ai.scope.file')}</option>}
            {routeMeetingId && <option value="meeting">{t('ai.scope.meeting')}</option>}
            {routeCourseId && (
              <>
                <option value="selected_meetings">{t('ai.scope.selected_meetings')}</option>
                <option value="course">{t('ai.scope.course')}</option>
              </>
            )}
            <option value="all_courses">{t('ai.scope.all_courses')}</option>
          </select>

          <button
            type="button"
            onClick={() => setContextModalOpen(true)}
            className="px-2 py-1 rounded-lg bg-surface border border-border text-[11px] font-semibold text-secondary hover:text-primary"
          >
            {previewInfo
              ? t('ai.scopeSummary', {
                  items: previewInfo.totalItems,
                  tokens: previewInfo.estimatedTokens,
                })
              : t('ai.contextPreview')}
          </button>
        </div>

        {scopeType === 'selected_meetings' && (
          <input
            type="text"
            value={selectedWeeksInput}
            onChange={(e) => setSelectedWeeksInput(e.target.value)}
            placeholder="Weeks e.g. 1,2,5"
            aria-label="Selected week numbers"
            className="w-full px-2.5 py-1 rounded-lg bg-surface border border-border text-xs"
          />
        )}

        <div className="flex items-center gap-1.5">
          <select
            aria-label="Response length"
            value={lengthCtrl}
            onChange={(e) =>
              setLengthCtrl(e.target.value as 'brief' | 'standard' | 'detailed')
            }
            className="flex-1 px-2 py-1 rounded bg-surface border border-border text-[11px]"
          >
            <option value="brief">{t('ai.length.brief')}</option>
            <option value="standard">{t('ai.length.standard')}</option>
            <option value="detailed">{t('ai.length.detailed')}</option>
          </select>

          <select
            aria-label="Explanation level"
            value={levelCtrl}
            onChange={(e) =>
              setLevelCtrl(e.target.value as 'simple' | 'normal' | 'advanced')
            }
            className="flex-1 px-2 py-1 rounded bg-surface border border-border text-[11px]"
          >
            <option value="simple">{t('ai.level.simple')}</option>
            <option value="normal">{t('ai.level.normal')}</option>
            <option value="advanced">{t('ai.level.advanced')}</option>
          </select>

          <select
            aria-label="Output language"
            value={langCtrl}
            onChange={(e) =>
              setLangCtrl(e.target.value as 'ui' | 'match_question' | 'en' | 'id')
            }
            className="flex-1 px-2 py-1 rounded bg-surface border border-border text-[11px]"
          >
            <option value="match_question">Auto Lang</option>
            <option value="en">EN</option>
            <option value="id">ID</option>
          </select>
        </div>
      </div>

      {!activeProfile && (
        <div className="m-3 p-3 rounded-xl bg-warning-soft border border-warning text-xs space-y-2">
          <p className="font-semibold text-primary">{t('ai.noProvider')}</p>
          <button
            type="button"
            onClick={() => {
              onClose();
              navigate('/settings/ai');
            }}
            className="px-3 py-1.5 rounded-lg bg-accent text-accent-fg font-semibold"
          >
            {t('ai.configureBtn')}
          </button>
        </div>
      )}

      {activeProfile && !privacyAck && (
        <div className="mx-3 mt-2 p-2.5 rounded-xl bg-accent-soft/30 border border-border text-[11px] text-secondary">
          {t('ai.privacyBanner')}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`rounded-2xl p-3 text-sm ${
              m.role === 'user'
                ? 'bg-accent text-accent-fg ml-6'
                : 'bg-app border border-border text-primary mr-2'
            }`}
          >
            {m.toolSteps && m.toolSteps.length > 0 && (
              <details className="mb-2 text-xs bg-subtle border border-border rounded-lg p-2">
                <summary className="cursor-pointer font-semibold text-secondary">
                  Used {m.toolSteps.length} study tool step(s)
                </summary>
                <ul className="mt-1 space-y-1 font-mono text-[11px]">
                  {m.toolSteps.map((st, idx) => (
                    <li key={idx}>
                      {st.name}({JSON.stringify(st.args)})
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {m.role === 'user' ? (
              <p className="whitespace-pre-wrap">{m.contentMd}</p>
            ) : (
              <Suspense fallback={<p className="whitespace-pre-wrap">{m.contentMd}</p>}>
                <MarkdownView markdown={m.contentMd || '…'} />
              </Suspense>
            )}

            {m.incomplete && (
              <div className="mt-2 flex items-center gap-2 text-xs text-warning font-semibold">
                <span>{t('ai.incomplete')}</span>
                <button
                  type="button"
                  onClick={() => void sendPrompt('Continue from where you stopped.')}
                  className="underline"
                >
                  {t('ai.continue')}
                </button>
              </div>
            )}

            {m.citations && m.citations.length > 0 && (
              <div className="mt-3 pt-2 border-t border-border flex flex-wrap gap-1.5">
                {m.citations.map((cite) => (
                  <button
                    key={cite.id}
                    type="button"
                    onClick={() => {
                      if (cite.itemId) {
                        navigate(`/items/${cite.itemId}?page=${cite.pageNo}`);
                      }
                    }}
                    className="px-2 py-1 rounded-md bg-accent-soft text-accent text-[11px] font-semibold hover:underline text-left"
                  >
                    W{cite.meetingNumber} · {cite.pageKind} {cite.pageNo} ·{' '}
                    {cite.filename}
                  </button>
                ))}
              </div>
            )}

            {m.role === 'assistant' && m.contentMd && !streaming && (
              <div className="mt-2 pt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(m.contentMd);
                    pushToast({ variant: 'info', message: t('ai.copy') });
                  }}
                  className="hover:text-primary"
                >
                  {t('ai.copy')}
                </button>
                <button
                  type="button"
                  onClick={handleRegenerate}
                  className="hover:text-primary"
                >
                  {t('ai.regenerate')}
                </button>
              </div>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(input);
        }}
        className="p-3 border-t border-border bg-surface space-y-2"
      >
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendPrompt(input);
            }
          }}
          placeholder={t('ai.placeholder')}
          aria-label={t('ai.placeholder')}
          className="w-full px-3 py-2 rounded-xl bg-app border border-border text-sm text-primary resize-none"
        />

        <div className="flex items-center justify-between gap-2">
          {streaming ? (
            <button
              type="button"
              onClick={handleStop}
              className="w-full min-h-[38px] px-4 py-1.5 rounded-xl bg-danger text-white text-xs font-bold"
            >
              {t('ai.stop')}
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() || !activeProfile}
              className="w-full min-h-[38px] px-4 py-1.5 rounded-xl bg-accent text-accent-fg text-xs font-bold disabled:opacity-50"
            >
              {t('ai.send')}
            </button>
          )}
        </div>
      </form>

      <Modal
        open={contextModalOpen}
        onClose={() => setContextModalOpen(false)}
        title={t('ai.contextPreview')}
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4 text-xs">
          <p className="text-secondary">{t('ai.privacyBanner')}</p>

          {previewInfo && (
            <>
              <div className="p-3 rounded-xl bg-subtle border border-border flex items-center justify-between">
                <span>
                  Strategy: <strong>{previewInfo.strategy}</strong>
                </span>
                <span>
                  {t('ai.scopeSummary', {
                    items: previewInfo.totalItems,
                    tokens: previewInfo.estimatedTokens,
                  })}
                </span>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-primary">
                  Included Materials (uncheck to exclude):
                </h3>
                {previewInfo.items.map((it) => {
                  const excluded = excludeItemIds.includes(it.itemId);
                  return (
                    <label
                      key={it.itemId}
                      className="flex items-center justify-between gap-2 p-2 rounded-lg bg-app border border-border cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={!excluded}
                          onChange={(e) => {
                            setExcludeItemIds((prev) =>
                              e.target.checked
                                ? prev.filter((id) => id !== it.itemId)
                                : [...prev, it.itemId]
                            );
                          }}
                        />
                        <span className="font-medium text-primary">
                          W{it.meetingNumber} · {it.title}
                        </span>
                      </span>
                      <span className="text-muted">~{it.tokenCount} tok</span>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </Modal>
    </aside>
  );
}
