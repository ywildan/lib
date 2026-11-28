import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSamplePptxBuffer } from '@studyshelf/parsers';
import { createApp } from './app.js';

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

describe('M3 Global FTS5 Search, Deep Links & Slide Preview (FR-SRC-01..04, FR-PRV-01..07)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('finds exact slide/page across PPTX and Markdown notes with highlights, filters, and user isolation (Flow B)', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-src-'));
    tempDirs.push(storageDir);
    const { app, flushJobs, close } = createApp({
      config: { databaseUrl: ':memory:', storagePath: storageDir },
    });

    try {
      const rina = await registerUser(app, 'rina@student.ac.id');
      const budi = await registerUser(app, 'budi@student.ac.id');

      const rinaJson = {
        'Content-Type': 'application/json',
        Cookie: rina.cookie,
        'X-CSRF-Token': rina.csrf,
      };

      const crsRes = await app.request('/api/courses', {
        method: 'POST',
        headers: rinaJson,
        body: JSON.stringify({ name: 'Database Systems', code: 'IF2210', meetingCount: 16 }),
      });
      const { course, meetings } = (await crsRes.json()) as {
        course: { id: string };
        meetings: Array<{ id: string; number: number }>;
      };
      const week5 = meetings.find((m) => m.number === 5)!;
      const week6 = meetings.find((m) => m.number === 6)!;

      // Build 12-slide PPTX where Slide 12 discusses Third Normal Form & normalization
      const slides = Array.from({ length: 12 }, (_, idx) =>
        idx === 11
          ? {
              title: 'Third Normal Form and Normalization',
              bullets: [
                'Database normalization eliminates transitive dependencies in 3NF.',
                'Avoid update, insertion, and deletion anomalies.',
              ],
            }
          : {
              title: `Intro Slide ${idx + 1}`,
              bullets: ['Functional dependency basics'],
            }
      );
      const pptxBuf = await createSamplePptxBuffer(slides);

      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(pptxBuf)]), 'Week5_Slides.pptx');
      form.append('courseId', course.id);
      form.append('meetingId', week5.id);
      form.append('type', 'material');

      const upRes = await app.request('/api/items/upload', {
        method: 'POST',
        headers: { Cookie: rina.cookie, 'X-CSRF-Token': rina.csrf },
        body: form,
      });
      const upData = (await upRes.json()) as {
        item: { id: string; file: { id: string } };
      };
      await flushJobs();

      // Also create a Week 6 note mentioning normalization + HTML tag to verify XSS escaping
      await app.request('/api/items/notes', {
        method: 'POST',
        headers: rinaJson,
        body: JSON.stringify({
          meetingId: week6.id,
          title: 'Week 6 BCNF Study Note',
          noteMd:
            'Advanced normalization into BCNF <script>alert(1)</script> builds on Week 5.',
          tags: ['exam-prep'],
        }),
      });

      // 1. Search "normalization" -> returns Week 5 Slide 12 and Week 6 Note
      const srcRes = await app.request('/api/search?q=normalization', {
        headers: { Cookie: rina.cookie },
      });
      expect(srcRes.status).toBe(200);
      const { results } = (await srcRes.json()) as {
        results: Array<{
          itemId: string;
          meetingNumber: number;
          pageNo: number;
          snippetHtml: string;
          itemType: string;
        }>;
      };
      expect(results.length).toBe(2);

      const slideHit = results.find((r) => r.meetingNumber === 5)!;
      expect(slideHit).toBeTruthy();
      expect(slideHit.pageNo).toBe(12);
      expect(slideHit.snippetHtml).toContain('<mark>');

      const noteHit = results.find((r) => r.meetingNumber === 6)!;
      expect(noteHit).toBeTruthy();
      expect(noteHit.snippetHtml).not.toContain('<script>');
      expect(noteHit.snippetHtml).toContain('&lt;script&gt;');

      // 2. Filter by meeting range & tag (FR-SRC-03)
      const filteredRes = await app.request(
        '/api/search?q=normalization&fromMeeting=6&tag=exam',
        { headers: { Cookie: rina.cookie } }
      );
      const filteredJson = (await filteredRes.json()) as {
        results: Array<{ meetingNumber: number }>;
      };
      expect(filteredJson.results).toHaveLength(1);
      expect(filteredJson.results[0].meetingNumber).toBe(6);

      // 3. Special punctuation query safety
      const specialRes = await app.request(
        `/api/search?q=${encodeURIComponent('3NF (C++) "ER-model"')}`,
        { headers: { Cookie: rina.cookie } }
      );
      expect(specialRes.status).toBe(200);

      // 4. Per-slide endpoint /api/files/:id/pages/12
      const page12Res = await app.request(
        `/api/files/${upData.item.file.id}/pages/12`,
        { headers: { Cookie: rina.cookie } }
      );
      expect(page12Res.status).toBe(200);
      const page12Json = (await page12Res.json()) as {
        pageNo: number;
        outline: { title: string };
      };
      expect(page12Json.pageNo).toBe(12);
      expect(page12Json.outline.title).toContain('Third Normal Form');

      // 5. Cross-user search isolation: Budi sees 0 results
      const budiSearch = await app.request('/api/search?q=normalization', {
        headers: { Cookie: budi.cookie },
      });
      const budiJson = (await budiSearch.json()) as { results: unknown[] };
      expect(budiJson.results).toHaveLength(0);
    } finally {
      close();
    }
  });
});
