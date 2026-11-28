import crypto from 'node:crypto';
import { Hono } from 'hono';
import {
  aiChatRequestSchema,
  aiCitationValidationSchema,
  aiProfileInputSchema,
  normalizeAiBaseUrl,
  type AiProfile,
  type AiProfileParams,
  type ContextScope,
  type ToolSupportSetting,
} from '@studyshelf/shared';
import {
  AiProviderError,
  SsrfBlockedError,
  buildSystemPrompt,
  decryptSecret,
  encryptSecret,
  extractAndValidateCitations,
  fetchProviderModels,
  formatContextSourcesXml,
  maskApiKey,
  streamChatCompletion,
  testProviderConnection,
  type OpenAiChatMessage,
  type ProviderConnectionConfig,
} from '@studyshelf/ai';
import type { AppEnv } from '../context.js';
import { queryAll, queryOne } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { buildScopedContext } from '../services/ai-context.js';

export interface DbAiProfileRow {
  id: string;
  user_id: string;
  name: string;
  base_url: string;
  api_key_enc: string | null;
  api_key_hint: string | null;
  chat_model: string;
  embed_model: string;
  params_json: string;
  headers_enc: string | null;
  header_keys_json: string;
  supports_tools: ToolSupportSetting;
  is_active: number;
  created_at: string;
  updated_at: string;
}

const DEFAULT_PARAMS: AiProfileParams = {
  temperature: 0.3,
  maxOutputTokens: 2048,
  contextWindow: 32768,
  timeoutMs: 120000,
  browserDirect: false,
};

export function parseProfileParams(paramsJson: string): AiProfileParams {
  try {
    const parsed = JSON.parse(paramsJson) as Partial<AiProfileParams>;
    return { ...DEFAULT_PARAMS, ...parsed };
  } catch {
    return { ...DEFAULT_PARAMS };
  }
}

export function mapProfileRow(row: DbAiProfileRow): AiProfile {
  let hints: string[] = [];
  try {
    hints = normalizeAiBaseUrl(row.base_url).hints;
  } catch {
    hints = [];
  }
  let customHeaderKeys: string[] = [];
  try {
    customHeaderKeys = JSON.parse(row.header_keys_json || '[]') as string[];
  } catch {
    customHeaderKeys = [];
  }
  const params = parseProfileParams(row.params_json);
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    baseUrl: row.base_url,
    hasApiKey: Boolean(row.api_key_enc),
    apiKeyHint: row.api_key_hint,
    chatModel: row.chat_model,
    embedModel: row.embed_model || '',
    params,
    customHeaderKeys,
    supportsTools: row.supports_tools || 'auto',
    browserDirect: Boolean(params.browserDirect),
    hints,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function resolveProviderConnection(
  row: DbAiProfileRow,
  secretKey: string,
  allowPrivateUrls: boolean
): ProviderConnectionConfig {
  const apiKey = row.api_key_enc ? decryptSecret(row.api_key_enc, secretKey) : null;
  let customHeaders: Record<string, string> | undefined;
  if (row.headers_enc) {
    try {
      customHeaders = JSON.parse(decryptSecret(row.headers_enc, secretKey)) as Record<
        string,
        string
      >;
    } catch {
      customHeaders = undefined;
    }
  }
  const params = parseProfileParams(row.params_json);
  return {
    baseUrl: row.base_url,
    apiKey,
    customHeaders,
    timeoutSecs: Math.max(5, Math.round((params.timeoutMs || 120000) / 1000)),
    allowPrivateUrls,
  };
}

export function createAiRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);

  // List AI provider profiles (NEVER returns plaintext or encrypted secrets)
  router.get('/profiles', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const rows = queryAll<DbAiProfileRow>(
      db,
      'SELECT * FROM ai_profiles WHERE user_id = ? ORDER BY is_active DESC, created_at ASC',
      user.id
    );
    return c.json({
      profiles: rows.map((r) => mapProfileRow(r)),
    });
  });

  // Create AI provider profile
  router.post('/profiles', async (c) => {
    const { db, config } = c.get('services');
    const user = c.get('user');
    const body = aiProfileInputSchema.parse(await c.req.json());

    let normUrl: string;
    let normHints: string[] = [];
    try {
      const norm = normalizeAiBaseUrl(body.baseUrl);
      normUrl = norm.url;
      normHints = norm.hints;
    } catch (err) {
      throw new AppError(400, 'INVALID_BASE_URL', (err as Error).message);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const apiKeyEnc =
      body.apiKey && body.apiKey.trim()
        ? encryptSecret(body.apiKey.trim(), config.secretKey)
        : null;
    const apiKeyHint =
      body.apiKey && body.apiKey.trim() ? maskApiKey(body.apiKey.trim()) : null;

    const customHeaderKeys = body.customHeaders ? Object.keys(body.customHeaders) : [];
    const headersEnc =
      customHeaderKeys.length > 0
        ? encryptSecret(JSON.stringify(body.customHeaders), config.secretKey)
        : null;

    const mergedParams: AiProfileParams = {
      ...DEFAULT_PARAMS,
      ...(body.params || {}),
      browserDirect: body.browserDirect ?? body.params?.browserDirect ?? false,
    };

    const existingCount =
      queryOne<{ cnt: number }>(
        db,
        'SELECT COUNT(*) AS cnt FROM ai_profiles WHERE user_id = ?',
        user.id
      )?.cnt ?? 0;

    const makeActive = body.isActive || existingCount === 0;
    if (makeActive) {
      db.prepare('UPDATE ai_profiles SET is_active = 0 WHERE user_id = ?').run(user.id);
    }

    db.prepare(
      `INSERT INTO ai_profiles (
        id, user_id, name, base_url, api_key_enc, api_key_hint,
        chat_model, embed_model, params_json, headers_enc, header_keys_json,
        supports_tools, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      user.id,
      body.name,
      normUrl,
      apiKeyEnc,
      apiKeyHint,
      body.chatModel,
      body.embedModel ?? '',
      JSON.stringify(mergedParams),
      headersEnc,
      JSON.stringify(customHeaderKeys),
      body.supportsTools ?? 'auto',
      makeActive ? 1 : 0,
      now,
      now
    );

    const created = queryOne<DbAiProfileRow>(
      db,
      'SELECT * FROM ai_profiles WHERE id = ?',
      id
    )!;
    return c.json(
      { profile: { ...mapProfileRow(created), hints: normHints } },
      201
    );
  });

  // Update AI provider profile
  router.patch('/profiles/:id', async (c) => {
    const { db, config } = c.get('services');
    const user = c.get('user');
    const id = c.req.param('id');

    const existing = queryOne<DbAiProfileRow>(
      db,
      'SELECT * FROM ai_profiles WHERE id = ? AND user_id = ?',
      id,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', 'AI profile not found');
    }

    const body = aiProfileInputSchema.partial().parse(await c.req.json());
    let nextBaseUrl = existing.base_url;
    if (body.baseUrl !== undefined) {
      try {
        nextBaseUrl = normalizeAiBaseUrl(body.baseUrl).url;
      } catch (err) {
        throw new AppError(400, 'INVALID_BASE_URL', (err as Error).message);
      }
    }

    let apiKeyEnc = existing.api_key_enc;
    let apiKeyHint = existing.api_key_hint;
    if (body.clearApiKey) {
      apiKeyEnc = null;
      apiKeyHint = null;
    } else if (body.apiKey && body.apiKey.trim()) {
      apiKeyEnc = encryptSecret(body.apiKey.trim(), config.secretKey);
      apiKeyHint = maskApiKey(body.apiKey.trim());
    }

    let headersEnc = existing.headers_enc;
    let headerKeysJson = existing.header_keys_json;
    if (body.customHeaders !== undefined) {
      const keys = Object.keys(body.customHeaders);
      headerKeysJson = JSON.stringify(keys);
      headersEnc =
        keys.length > 0
          ? encryptSecret(JSON.stringify(body.customHeaders), config.secretKey)
          : null;
    }

    const currentParams = parseProfileParams(existing.params_json);
    const nextParams: AiProfileParams = {
      ...currentParams,
      ...(body.params || {}),
      browserDirect:
        body.browserDirect ?? body.params?.browserDirect ?? currentParams.browserDirect,
    };

    if (body.isActive) {
      db.prepare('UPDATE ai_profiles SET is_active = 0 WHERE user_id = ?').run(user.id);
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE ai_profiles
       SET name = ?, base_url = ?, api_key_enc = ?, api_key_hint = ?,
           chat_model = ?, embed_model = ?, params_json = ?,
           headers_enc = ?, header_keys_json = ?, supports_tools = ?,
           is_active = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      body.name ?? existing.name,
      nextBaseUrl,
      apiKeyEnc,
      apiKeyHint,
      body.chatModel ?? existing.chat_model,
      body.embedModel !== undefined ? body.embedModel : existing.embed_model,
      JSON.stringify(nextParams),
      headersEnc,
      headerKeysJson,
      body.supportsTools ?? existing.supports_tools,
      body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active,
      now,
      id
    );

    const updated = queryOne<DbAiProfileRow>(
      db,
      'SELECT * FROM ai_profiles WHERE id = ?',
      id
    )!;
    return c.json({ profile: mapProfileRow(updated) });
  });

  router.delete('/profiles/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const id = c.req.param('id');
    db.prepare('DELETE FROM ai_profiles WHERE id = ? AND user_id = ?').run(id, user.id);
    return c.json({ ok: true });
  });

  // Test saved profile connection (FR-AI-02, FR-AI-06)
  router.post('/profiles/:id/test', async (c) => {
    const { db, config } = c.get('services');
    const user = c.get('user');
    const id = c.req.param('id');
    const row = queryOne<DbAiProfileRow>(
      db,
      'SELECT * FROM ai_profiles WHERE id = ? AND user_id = ?',
      id,
      user.id
    );
    if (!row) {
      throw new AppError(404, 'NOT_FOUND', 'AI profile not found');
    }

    try {
      const conn = resolveProviderConnection(
        row,
        config.secretKey,
        config.allowPrivateAiUrls
      );
      const result = await testProviderConnection(conn, row.chat_model);
      return c.json(result);
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new AppError(400, err.code, err.message);
      }
      if (err instanceof AiProviderError) {
        throw new AppError(502, err.code, err.message);
      }
      throw new AppError(502, 'AI_CONNECTION_FAILED', (err as Error).message);
    }
  });

  // Test ad-hoc connection before saving
  router.post('/test', async (c) => {
    const { config } = c.get('services');
    const body = (await c.req.json()) as {
      baseUrl: string;
      apiKey?: string;
      chatModel?: string;
      customHeaders?: Record<string, string>;
      timeoutMs?: number;
    };
    if (!body.chatModel?.trim()) {
      throw new AppError(400, 'AI_MODEL_REQUIRED', 'Chat model name is required.');
    }
    let norm: { url: string; hints: string[] };
    try {
      norm = normalizeAiBaseUrl(body.baseUrl || '');
    } catch (err) {
      throw new AppError(400, 'INVALID_BASE_URL', (err as Error).message);
    }

    try {
      const result = await testProviderConnection(
        {
          baseUrl: norm.url,
          apiKey: body.apiKey,
          customHeaders: body.customHeaders,
          timeoutSecs: Math.max(5, Math.round((body.timeoutMs ?? 30000) / 1000)),
          allowPrivateUrls: config.allowPrivateAiUrls,
        },
        body.chatModel.trim()
      );
      return c.json({ ...result, hints: norm.hints });
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new AppError(400, err.code, err.message);
      }
      if (err instanceof AiProviderError) {
        throw new AppError(502, err.code, err.message);
      }
      throw new AppError(502, 'AI_CONNECTION_FAILED', (err as Error).message);
    }
  });

  // Fetch models list from provider (FR-AI-01)
  router.post('/models', async (c) => {
    const { db, config } = c.get('services');
    const user = c.get('user');
    const body = (await c.req.json()) as {
      profileId?: string;
      baseUrl?: string;
      apiKey?: string;
    };

    try {
      let conn: ProviderConnectionConfig;
      if (body.profileId) {
        const row = queryOne<DbAiProfileRow>(
          db,
          'SELECT * FROM ai_profiles WHERE id = ? AND user_id = ?',
          body.profileId,
          user.id
        );
        if (!row) throw new AppError(404, 'NOT_FOUND', 'AI profile not found');
        conn = resolveProviderConnection(
          row,
          config.secretKey,
          config.allowPrivateAiUrls
        );
      } else {
        const norm = normalizeAiBaseUrl(body.baseUrl || '');
        conn = {
          baseUrl: norm.url,
          apiKey: body.apiKey,
          allowPrivateUrls: config.allowPrivateAiUrls,
        };
      }
      const models = await fetchProviderModels(conn);
      return c.json({ models });
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new AppError(400, err.code, err.message);
      }
      if (err instanceof AiProviderError) {
        throw new AppError(502, err.code, err.message);
      }
      throw new AppError(502, 'AI_MODELS_FAILED', (err as Error).message);
    }
  });

  // Live Context Preview & Token Estimate (FR-AI-12, FR-AI-26)
  router.post('/context-preview', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const body = (await c.req.json()) as {
      scope: ContextScope;
      query?: string;
      contextWindow?: number;
      includeAllPassages?: boolean;
    };

    const contextWindow = Math.min(
      2000000,
      Math.max(1024, Number(body.contextWindow) || 32768)
    );
    const built = buildScopedContext(
      db,
      user.id,
      body.scope,
      body.query || '',
      contextWindow
    );

    return c.json({
      strategy: built.strategy,
      totalItems: built.totalItems,
      estimatedTokens: built.estimatedTokens,
      items: built.previewItems,
      passages: body.includeAllPassages ? built.passages : built.passages.slice(0, 20),
    });
  });

  // Validate direct-browser provider citations against the caller's scoped library.
  router.post('/validate-citations', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const body = aiCitationValidationSchema.parse(await c.req.json());
    const scoped = buildScopedContext(db, user.id, body.scope, body.content, 32768);
    const result = extractAndValidateCitations(body.content, scoped.catalog);
    return c.json(result);
  });

  // List & inspect chat threads (FR-AI-13)
  router.get('/threads', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const rows = queryAll<{
      id: string;
      course_id: string | null;
      meeting_id: string | null;
      title: string;
      scope_json: string;
      pinned: number;
      created_at: string;
      updated_at: string;
    }>(
      db,
      'SELECT * FROM chat_threads WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 50',
      user.id
    );
    return c.json({
      threads: rows.map((r) => ({
        id: r.id,
        courseId: r.course_id,
        meetingId: r.meeting_id,
        title: r.title,
        scope: JSON.parse(r.scope_json || '{}') as ContextScope,
        pinned: r.pinned === 1,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  });

  router.get('/threads/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const threadId = c.req.param('id');
    const thread = queryOne<{
      id: string;
      title: string;
      scope_json: string;
      pinned: number;
      created_at: string;
      updated_at: string;
    }>(
      db,
      'SELECT * FROM chat_threads WHERE id = ? AND user_id = ?',
      threadId,
      user.id
    );
    if (!thread) throw new AppError(404, 'NOT_FOUND', 'Thread not found');

    const msgs = queryAll<{
      id: string;
      role: 'user' | 'assistant' | 'system' | 'tool';
      content_md: string;
      citations_json: string;
      tool_calls_json: string;
      usage_json: string | null;
      incomplete: number;
      created_at: string;
    }>(
      db,
      'SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC',
      threadId
    );

    return c.json({
      thread: {
        id: thread.id,
        title: thread.title,
        scope: JSON.parse(thread.scope_json || '{}') as ContextScope,
        pinned: thread.pinned === 1,
        createdAt: thread.created_at,
        updatedAt: thread.updated_at,
      },
      messages: msgs.map((m) => ({
        id: m.id,
        threadId,
        role: m.role,
        contentMd: m.content_md,
        citations: JSON.parse(m.citations_json || '[]'),
        toolCalls: JSON.parse(m.tool_calls_json || '[]'),
        usage: m.usage_json ? JSON.parse(m.usage_json) : null,
        incomplete: m.incomplete === 1,
        createdAt: m.created_at,
      })),
    });
  });

  router.delete('/threads/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    db.prepare('DELETE FROM chat_threads WHERE id = ? AND user_id = ?').run(
      c.req.param('id'),
      user.id
    );
    return c.json({ ok: true });
  });

  // Streaming SSE Chat Endpoint (FR-AI-07, FR-AI-16, §8)
  router.post('/chat', async (c) => {
    const { db, config } = c.get('services');
    const user = c.get('user');
    const body = aiChatRequestSchema.parse(await c.req.json());

    const profileRow = body.profileId
      ? queryOne<DbAiProfileRow>(
          db,
          'SELECT * FROM ai_profiles WHERE id = ? AND user_id = ?',
          body.profileId,
          user.id
        )
      : queryOne<DbAiProfileRow>(
          db,
          'SELECT * FROM ai_profiles WHERE user_id = ? ORDER BY is_active DESC, created_at ASC LIMIT 1',
          user.id
        );

    if (!profileRow) {
      throw new AppError(
        400,
        'AI_NOT_CONFIGURED',
        'No AI provider profile configured. Open Settings → AI Provider to connect an OpenAI-compatible endpoint.'
      );
    }

    const conn = resolveProviderConnection(
      profileRow,
      config.secretKey,
      config.allowPrivateAiUrls
    );
    const params = parseProfileParams(profileRow.params_json);
    const now = new Date().toISOString();

    let threadId = body.threadId;
    if (threadId) {
      const existingThread = queryOne<{ id: string }>(
        db,
        'SELECT id FROM chat_threads WHERE id = ? AND user_id = ?',
        threadId,
        user.id
      );
      if (!existingThread) threadId = undefined;
    }

    if (!threadId) {
      threadId = crypto.randomUUID();
      const title = body.message.trim().slice(0, 72) || 'Study Chat';
      db.prepare(
        `INSERT INTO chat_threads (
          id, user_id, course_id, meeting_id, title, scope_json, pinned, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        threadId,
        user.id,
        body.scope.courseId ?? null,
        body.scope.meetingIds?.[0] ?? null,
        title,
        JSON.stringify(body.scope),
        now,
        now
      );
    } else {
      db.prepare(
        'UPDATE chat_threads SET scope_json = ?, updated_at = ? WHERE id = ?'
      ).run(JSON.stringify(body.scope), now, threadId);
    }

    const priorMsgs = queryAll<{ role: 'user' | 'assistant'; content_md: string }>(
      db,
      `SELECT role, content_md FROM chat_messages
       WHERE thread_id = ? AND role IN ('user', 'assistant')
       ORDER BY created_at DESC, rowid DESC LIMIT 10`,
      threadId
    ).reverse();

    const userMsgId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO chat_messages (id, thread_id, role, content_md, created_at)
       VALUES (?, ?, 'user', ?, ?)`
    ).run(userMsgId, threadId, body.message, now);

    const contextResult = buildScopedContext(
      db,
      user.id,
      body.scope,
      body.message,
      params.contextWindow
    );

    const systemPrompt = buildSystemPrompt({
      ...body.options,
      uiLocale: user.locale,
    });
    const contextXml = formatContextSourcesXml(contextResult.passages);

    const openAiMessages: OpenAiChatMessage[] = [
      { role: 'system', content: `${systemPrompt}\n\n${contextXml}` },
      ...priorMsgs.map((m) => ({ role: m.role, content: m.content_md })),
      { role: 'user', content: body.message },
    ];

    const encoder = new TextEncoder();
    const activeThreadId = threadId;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const sendEvent = (event: string, data: unknown) => {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        };

        sendEvent('context_info', {
          threadId: activeThreadId,
          strategy: contextResult.strategy,
          totalItems: contextResult.totalItems,
          estimatedTokens: contextResult.estimatedTokens,
        });

        let rawAssistantText = '';
        try {
          const completion = await streamChatCompletion(
            conn,
            {
              model: profileRow.chat_model,
              messages: openAiMessages,
              temperature: params.temperature,
              max_tokens: params.maxOutputTokens,
            },
            (deltaToken) => {
              rawAssistantText += deltaToken;
              sendEvent('token', { text: deltaToken });
            },
            c.req.raw.signal
          );

          const { cleanedContentMd, citations } = extractAndValidateCitations(
            completion.content || rawAssistantText,
            contextResult.catalog
          );

          const assistantMsgId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO chat_messages (
              id, thread_id, role, content_md, citations_json, usage_json, model, incomplete, created_at
            ) VALUES (?, ?, 'assistant', ?, ?, ?, ?, 0, ?)`
          ).run(
            assistantMsgId,
            activeThreadId,
            cleanedContentMd,
            JSON.stringify(citations),
            completion.usage ? JSON.stringify(completion.usage) : null,
            profileRow.chat_model,
            new Date().toISOString()
          );

          sendEvent('citations', {
            messageId: assistantMsgId,
            cleanedContentMd,
            citations,
          });
          if (completion.usage) {
            sendEvent('usage', completion.usage);
          }
          sendEvent('done', { threadId: activeThreadId, messageId: assistantMsgId });
        } catch (err) {
          const isAbort = c.req.raw.signal.aborted;
          if (rawAssistantText.trim()) {
            const assistantMsgId = crypto.randomUUID();
            db.prepare(
              `INSERT INTO chat_messages (id, thread_id, role, content_md, model, incomplete, created_at)
               VALUES (?, ?, 'assistant', ?, ?, 1, ?)`
            ).run(
              assistantMsgId,
              activeThreadId,
              rawAssistantText,
              profileRow.chat_model,
              new Date().toISOString()
            );
          }

          if (!isAbort) {
            const code =
              err instanceof SsrfBlockedError || err instanceof AiProviderError
                ? err.code
                : 'AI_STREAM_ERROR';
            sendEvent('error', { code, message: (err as Error).message });
          }
          sendEvent('done', { threadId: activeThreadId, incomplete: true });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  });

  return router;
}
