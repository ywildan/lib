import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSamplePdfBuffer, createSamplePptxBuffer } from '@studyshelf/parsers';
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

describe('M2 Upload, Processing, Duplicate Detection & File Delivery (FR-UP-01..09)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('handles multipart & chunked uploads, background extraction, SHA-256 duplicates, version replace, Range delivery, and isolation', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-up-'));
    tempDirs.push(storageDir);

    const { app, flushJobs, close } = createApp({
      config: {
        databaseUrl: ':memory:',
        storagePath: storageDir,
        maxUploadMb: 1, // 1 MB limit to test oversized file rejection cleanly
      },
    });

    try {
      const rina = await registerUser(app, 'rina@student.ac.id');
      const budi = await registerUser(app, 'budi@student.ac.id');

      const rinaJsonHeaders = {
        'Content-Type': 'application/json',
        Cookie: rina.cookie,
        'X-CSRF-Token': rina.csrf,
      };

      const crsRes = await app.request('/api/courses', {
        method: 'POST',
        headers: rinaJsonHeaders,
        body: JSON.stringify({ name: 'Database Systems', meetingCount: 16 }),
      });
      const { course, meetings } = (await crsRes.json()) as {
        course: { id: string };
        meetings: Array<{ id: string; number: number }>;
      };
      const week2 = meetings.find((m) => m.number === 2)!;

      // 1. Upload PPTX via multipart
      const pptxBuf = await createSamplePptxBuffer([
        { title: 'ER Diagram Basics', bullets: ['Strong entity', 'Weak entity'] },
        { title: 'Cardinality Ratios', bullets: ['1:1, 1:N, M:N relationships'] },
      ]);
      const sha256 = crypto.createHash('sha256').update(pptxBuf).digest('hex');

      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(pptxBuf)]),
        'Minggu 2 - ER Model.pptx'
      );
      form.append('courseId', course.id);
      form.append('meetingId', week2.id);
      form.append('type', 'material');

      const upRes = await app.request('/api/items/upload', {
        method: 'POST',
        headers: {
          Cookie: rina.cookie,
          'X-CSRF-Token': rina.csrf,
        },
        body: form,
      });
      expect(upRes.status).toBe(201);
      const upJson = (await upRes.json()) as {
        item: { id: string; file: { id: string } };
      };

      // Flush background extraction job
      await flushJobs();

      // Verify item is Ready and has 2 slides + chunks
      const detailRes = await app.request(`/api/items/${upJson.item.id}`, {
        headers: { Cookie: rina.cookie },
      });
      expect(detailRes.status).toBe(200);
      const detailJson = (await detailRes.json()) as {
        item: { file: { extractStatus: string; pageCount: number; version: number } };
        chunks: Array<{ pageNo: number; text: string }>;
      };
      expect(detailJson.item.file.extractStatus).toBe('ready');
      expect(detailJson.item.file.pageCount).toBe(2);
      expect(detailJson.chunks[1].text).toContain('Cardinality Ratios');

      // 2. Duplicate SHA-256 detection in /api/uploads/suggest (FR-UP-06)
      const sugRes = await app.request('/api/uploads/suggest', {
        method: 'POST',
        headers: rinaJsonHeaders,
        body: JSON.stringify({
          courseId: course.id,
          files: [
            { filename: 'Minggu 2 - ER Model.pptx', size: pptxBuf.length, sha256 },
            { filename: 'Oversized_Video.pdf', size: 2 * 1024 * 1024 },
          ],
        }),
      });
      expect(sugRes.status).toBe(200);
      const sugJson = (await sugRes.json()) as {
        suggestions: Array<{
          meetingNumber: number;
          duplicateItemId?: string;
          tooLarge?: boolean;
        }>;
      };
      expect(sugJson.suggestions[0].meetingNumber).toBe(2);
      expect(sugJson.suggestions[0].duplicateItemId).toBe(upJson.item.id);
      expect(sugJson.suggestions[1].tooLarge).toBe(true);

      // 3. Version replace (FR-UP-09) keeps item ID while bumping file version
      const updatedPptx = await createSamplePptxBuffer([
        { title: 'ER Diagram Basics v2', bullets: ['Updated lecturer deck'] },
        { title: 'Cardinality Ratios', bullets: ['1:1, 1:N, M:N'] },
        { title: 'Extended EER', bullets: ['Specialization and Generalization'] },
      ]);
      const repForm = new FormData();
      repForm.append('file', new Blob([new Uint8Array(updatedPptx)]), 'Minggu 2 - ER Model v2.pptx');
      const repRes = await app.request(`/api/items/${upJson.item.id}/replace-file`, {
        method: 'POST',
        headers: { Cookie: rina.cookie, 'X-CSRF-Token': rina.csrf },
        body: repForm,
      });
      expect(repRes.status).toBe(200);
      await flushJobs();

      const afterRep = await app.request(`/api/items/${upJson.item.id}`, {
        headers: { Cookie: rina.cookie },
      });
      const afterRepJson = (await afterRep.json()) as {
        item: { id: string; file: { id: string; version: number; pageCount: number } };
      };
      expect(afterRepJson.item.id).toBe(upJson.item.id);
      expect(afterRepJson.item.file.version).toBe(2);
      expect(afterRepJson.item.file.pageCount).toBe(3);

      // 4. Chunked upload flow (FR-UP-05)
      const pdfBuf = createSamplePdfBuffer([
        { title: 'Tugas 1 Instructions', lines: ['Submit ER diagram PDF by Friday.'] },
      ]);
      const initRes = await app.request('/api/uploads/init', {
        method: 'POST',
        headers: rinaJsonHeaders,
        body: JSON.stringify({
          courseId: course.id,
          meetingId: week2.id,
          filename: 'Tugas 1.pdf',
          mime: 'application/pdf',
          totalSize: pdfBuf.length,
          type: 'assignment',
        }),
      });
      expect(initRes.status).toBe(201);
      const { uploadId } = (await initRes.json()) as { uploadId: string };

      const mid = Math.floor(pdfBuf.length / 2);
      await app.request(`/api/uploads/${uploadId}/part?partNumber=1`, {
        method: 'PUT',
        headers: { Cookie: rina.cookie, 'X-CSRF-Token': rina.csrf },
        body: new Uint8Array(pdfBuf.subarray(0, mid)),
      });
      await app.request(`/api/uploads/${uploadId}/part?partNumber=2`, {
        method: 'PUT',
        headers: { Cookie: rina.cookie, 'X-CSRF-Token': rina.csrf },
        body: new Uint8Array(pdfBuf.subarray(mid)),
      });
      const compRes = await app.request(`/api/uploads/${uploadId}/complete`, {
        method: 'POST',
        headers: { Cookie: rina.cookie, 'X-CSRF-Token': rina.csrf },
      });
      expect(compRes.status).toBe(201);
      const compJson = (await compRes.json()) as {
        item: { file: { id: string } };
      };
      await flushJobs();

      // 5. Range request delivery (206 Partial Content) + Cross-user isolation
      const rangeRes = await app.request(
        `/api/files/${compJson.item.file.id}/preview`,
        {
          headers: {
            Cookie: rina.cookie,
            Range: 'bytes=0-15',
          },
        }
      );
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('content-range')).toMatch(/^bytes 0-15\/\d+$/);
      const partialBytes = Buffer.from(await rangeRes.arrayBuffer());
      expect(partialBytes.length).toBe(16);
      expect(partialBytes.toString('latin1').startsWith('%PDF-1.4')).toBe(true);

      // Budi MUST get 404 trying to download Rina's file
      const budiSteal = await app.request(
        `/api/files/${compJson.item.file.id}/download`,
        {
          headers: { Cookie: budi.cookie },
        }
      );
      expect(budiSteal.status).toBe(404);
    } finally {
      close();
    }
  });
});
