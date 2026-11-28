import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSamplePptxBuffer } from '@studyshelf/parsers';
import { startMockOpenAiServer, type StartedMockAiServer } from '@studyshelf/ai';
import { createApp } from './app.js';
import { queryOne } from './db/index.js';

async function registerUser(
  app: ReturnType<typeof createApp>['app'],
  email: string
) {
  const res = await app.request('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password1234!' }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const json = (await res.json()) as { user: { id: string }; csrfToken: string };
  return { cookie, csrf: json.csrfToken, userId: json.user.id };
}

describe('M4 AI Core: Provider Profiles, AES-256-GCM, SSRF, SSE Streaming & Citations', () => {
  const tempDirs: string[] = [];
  let mockAi: StartedMockAiServer | null = null;

  afterEach(async () => {
    if (mockAi) {
      await mockAi.close();
      mockAi = null;
    }
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('enforces SSRF policy: blocks localhost when allowPrivateAiUrls=false and ALWAYS blocks 169.254.169.254 (Flow E)', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-ai-ssrf-'));
    tempDirs.push(storageDir);

    // 1. Server with allowPrivateAiUrls = false (default)
    const strictServer = createApp({
      config: {
        databaseUrl: ':memory:',
        storagePath: storageDir,
        allowPrivateAiUrls: false,
      },
    });
    try {
      const user = await registerUser(strictServer.app, 'rina@student.ac.id');
      const headers = {
        'Content-Type': 'application/json',
        Cookie: user.cookie,
        'X-CSRF-Token': user.csrf,
      };

      const ollamaBlocked = await strictServer.app.request('/api/ai/test', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baseUrl: 'http://localhost:11434',
          chatModel: 'local-test-model',
        }),
      });
      expect(ollamaBlocked.status).toBe(400);
      const errBody = (await ollamaBlocked.json()) as {
        error: { code: string; message: string };
      };
      expect(errBody.error.code).toBe('SSRF_PRIVATE_BLOCKED');
      expect(errBody.error.message).toContain('ALLOW_PRIVATE_AI_URLS=true');
    } finally {
      strictServer.close();
    }

    // 2. Even with allowPrivateAiUrls = true, cloud metadata 169.254.169.254 MUST be blocked!
    const localAllowedServer = createApp({
      config: {
        databaseUrl: ':memory:',
        storagePath: storageDir,
        allowPrivateAiUrls: true,
      },
    });
    try {
      const user = await registerUser(localAllowedServer.app, 'budi@student.ac.id');
      const headers = {
        'Content-Type': 'application/json',
        Cookie: user.cookie,
        'X-CSRF-Token': user.csrf,
      };

      const metadataBlocked = await localAllowedServer.app.request('/api/ai/test', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baseUrl: 'http://169.254.169.254/latest/meta-data',
          chatModel: 'any',
        }),
      });
      expect(metadataBlocked.status).toBe(400);
      const metaErr = (await metadataBlocked.json()) as {
        error: { code: string };
      };
      expect(metaErr.error.code).toBe('SSRF_METADATA_BLOCKED');
    } finally {
      localAllowedServer.close();
    }
  });

  it('encrypts API keys at rest, streams SSE tokens, validates citations against real slide counts, and honors no_ai (Flow C & E)', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-ai-chat-'));
    tempDirs.push(storageDir);

    mockAi = await startMockOpenAiServer({
      requireApiKey: 'sk-super-secret-6789',
      customReplyBuilder: (messages) => {
        const joined = messages.map((m) => m.content || '').join('\n');
        if ((messages.at(-1)?.content || '') === 'Reply with OK.') return 'OK';
        return [
          'Boyce-Codd Normal Form requires every determinant to be a candidate key [W3 · Slide 2 · normalization.pptx].',
          'Hallucinated slide check [W3 · Slide 99 · normalization.pptx].',
          joined.includes('TOP_SECRET_PRIVATE_DIARY')
            ? 'LEAKED_NO_AI'
            : 'Verified no_ai excluded.',
        ].join(' ');
      },
    });

    const { app, services, flushJobs, close } = createApp({
      config: {
        databaseUrl: ':memory:',
        storagePath: storageDir,
        allowPrivateAiUrls: true,
      },
    });

    try {
      const rina = await registerUser(app, 'rina@student.ac.id');
      const jsonHeaders = {
        'Content-Type': 'application/json',
        Cookie: rina.cookie,
        'X-CSRF-Token': rina.csrf,
      };

      // 1. Save AI profile with bare host (auto-appends /v1) and secret API key
      const bareHostUrl = mockAi.baseUrl.replace(/\/v1$/, '');
      const profRes = await app.request('/api/ai/profiles', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          name: 'Local Mock Provider',
          baseUrl: bareHostUrl,
          apiKey: 'sk-super-secret-6789',
          chatModel: 'studyshelf-mock-chat',
          isActive: true,
        }),
      });
      expect(profRes.status).toBe(201);
      const profData = (await profRes.json()) as {
        profile: {
          id: string;
          baseUrl: string;
          hasApiKey: boolean;
          apiKeyHint: string;
          apiKey?: string;
        };
      };
      expect(profData.profile.baseUrl).toBe(mockAi.baseUrl);
      expect(profData.profile.hasApiKey).toBe(true);
      expect(profData.profile.apiKeyHint).toBe('••••6789');
      expect(JSON.stringify(profData)).not.toContain('sk-super-secret-6789');

      // Verify encrypted in SQLite DB
      const dbRow = queryOne<{ api_key_enc: string }>(
        services.db,
        'SELECT api_key_enc FROM ai_profiles WHERE id = ?',
        profData.profile.id
      )!;
      expect(dbRow.api_key_enc).not.toContain('sk-super-secret-6789');

      // 2. Test connection & Fetch models
      const testRes = await app.request(
        `/api/ai/profiles/${profData.profile.id}/test`,
        { method: 'POST', headers: jsonHeaders }
      );
      expect(testRes.status).toBe(200);

      const modelsRes = await app.request('/api/ai/models', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ profileId: profData.profile.id }),
      });
      expect(modelsRes.status).toBe(200);
      const modelsJson = (await modelsRes.json()) as { models: string[] };
      expect(modelsJson.models).toContain('studyshelf-mock-chat');

      // 3. Create Course + Upload 2-slide PPTX + 1 private no_ai note
      const crsRes = await app.request('/api/courses', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: 'Database Systems', meetingCount: 16 }),
      });
      const { course, meetings } = (await crsRes.json()) as {
        course: { id: string };
        meetings: Array<{ id: string; number: number }>;
      };
      const week3 = meetings.find((m) => m.number === 3)!;

      const pptxBuf = await createSamplePptxBuffer([
        { title: '1NF and 2NF', bullets: ['Atomic attributes', 'Full dependency'] },
        { title: '3NF and BCNF', bullets: ['Determinants must be candidate keys'] },
      ]);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(pptxBuf)]), 'normalization.pptx');
      form.append('courseId', course.id);
      form.append('meetingId', week3.id);
      const upRes = await app.request('/api/items/upload', {
        method: 'POST',
        headers: { Cookie: rina.cookie, 'X-CSRF-Token': rina.csrf },
        body: form,
      });
      const uploadedItem = ((await upRes.json()) as { item: { id: string } }).item;
      await flushJobs();

      // Private note marked noAi: true -> MUST NOT be sent to AI
      const privateNoteRes = await app.request('/api/items/notes', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          meetingId: week3.id,
          title: 'Private Reflection',
          noteMd: 'TOP_SECRET_PRIVATE_DIARY',
        }),
      });
      const privateNote = (await privateNoteRes.json()) as { item: { id: string } };
      const markPrivateRes = await app.request(`/api/items/${privateNote.item.id}`, {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ noAi: true }),
      });
      expect(markPrivateRes.status).toBe(200);

      const previewRes = await app.request('/api/ai/context-preview', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          scope: { type: 'meeting', courseId: course.id, meetingIds: [week3.id] },
        }),
      });
      const preview = (await previewRes.json()) as {
        totalItems: number;
        items: Array<{ itemId: string }>;
      };
      expect(preview.totalItems).toBe(1);
      expect(preview.items.map((item) => item.itemId)).toEqual([uploadedItem.id]);

      // A malformed/narrow scope must not silently widen to the user's whole library.
      const emptyScopeRes = await app.request('/api/ai/context-preview', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ scope: { type: 'file' } }),
      });
      expect(((await emptyScopeRes.json()) as { totalItems: number }).totalItems).toBe(0);

      const directCitationRes = await app.request('/api/ai/validate-citations', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          scope: { type: 'meeting', courseId: course.id, meetingIds: [week3.id] },
          content:
            'Verified source [W3 · Slide 2 · normalization.pptx]. Invalid source [W3 · Slide 90 · normalization.pptx].',
        }),
      });
      const directCitation = (await directCitationRes.json()) as {
        cleanedContentMd: string;
        citations: Array<{ itemId: string; pageNo: number }>;
      };
      expect(directCitationRes.status).toBe(200);
      expect(directCitation.citations).toEqual([
        expect.objectContaining({ itemId: uploadedItem.id, pageNo: 2 }),
      ]);
      expect(directCitation.cleanedContentMd).not.toContain('Slide 90');

      // 4. Stream SSE chat on Week 3
      const chatRes = await app.request('/api/ai/chat', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          scope: { type: 'meeting', courseId: course.id, meetingIds: [week3.id] },
          message: 'Summarize BCNF from Week 3',
        }),
      });
      expect(chatRes.status).toBe(200);
      expect(chatRes.headers.get('content-type')).toContain('text/event-stream');

      const sseBody = await chatRes.text();
      expect(sseBody).toContain('event: token');
      expect(sseBody).toContain('event: citations');
      expect(sseBody).not.toContain('LEAKED_NO_AI');

      // Extract citations payload
      const citeBlock = sseBody
        .split('\n\n')
        .find((b) => b.includes('event: citations'))!;
      const citeData = JSON.parse(
        citeBlock
          .split('\n')
          .find((l) => l.startsWith('data:'))!
          .slice(5)
      ) as {
        cleanedContentMd: string;
        citations: Array<{ itemId: string; pageNo: number; valid: boolean }>;
      };

      // Valid Slide 2 citation is preserved and linked to uploadedItem.id; Slide 99 hallucination is stripped!
      expect(citeData.citations).toHaveLength(1);
      expect(citeData.citations[0].itemId).toBe(uploadedItem.id);
      expect(citeData.citations[0].pageNo).toBe(2);
      expect(citeData.cleanedContentMd).not.toContain('Slide 99');
    } finally {
      close();
    }
  });
});
