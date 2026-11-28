import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { extractDocumentContent } from '@studyshelf/parsers';
import type { AppServices } from '../context.js';
import { queryAll, queryOne } from '../db/index.js';
import { newId } from '../lib/id.js';
import { indexItemPages } from './indexing.js';

const execFileAsync = promisify(execFile);

interface DbJobRow {
  id: string;
  user_id: string;
  type: string;
  payload_json: string;
  status: string;
  attempts: number;
  max_attempts: number;
}

export function enqueueJob(
  services: AppServices,
  params: {
    userId: string;
    type: 'extract' | 'convert' | 'embed' | 'summarize';
    payload: Record<string, unknown>;
  }
): string {
  const id = newId();
  const now = new Date().toISOString();
  services.db
    .prepare(
      `INSERT INTO jobs (id, user_id, type, payload_json, status, attempts, max_attempts, run_after, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', 0, 3, ?, ?, ?)`
    )
    .run(id, params.userId, params.type, JSON.stringify(params.payload), now, now, now);

  services.triggerJobWorker?.();
  return id;
}

async function tryConvertPptxToPdf(
  services: AppServices,
  filename: string,
  buffer: Buffer
): Promise<Buffer | null> {
  // 1. Optional Gotenberg / LibreOffice HTTP sidecar
  if (services.config.libreofficeUrl) {
    try {
      const form = new FormData();
      const blob = new Blob([new Uint8Array(buffer)]);
      form.append('files', blob, filename);
      const url = `${services.config.libreofficeUrl.replace(/\/+$/, '')}/forms/libreoffice/convert`;
      const res = await fetch(url, { method: 'POST', body: form });
      if (res.ok) {
        return Buffer.from(await res.arrayBuffer());
      }
    } catch {
      // Fallback gracefully
    }
  }

  // 2. Optional local soffice binary if installed
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ss-lo-'));
  try {
    const inPath = path.join(tmpDir, filename);
    await fs.writeFile(inPath, buffer);
    await execFileAsync('soffice', [
      '--headless',
      '--convert-to',
      'pdf',
      '--outdir',
      tmpDir,
      inPath,
    ]);
    const files = await fs.readdir(tmpDir);
    const pdfFile = files.find((f) => f.toLowerCase().endsWith('.pdf'));
    if (pdfFile) {
      return await fs.readFile(path.join(tmpDir, pdfFile));
    }
    return null;
  } catch {
    return null;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function executeExtractJob(
  services: AppServices,
  payload: { fileId: string; itemId?: string }
): Promise<void> {
  const { db, storage } = services;
  const fileRow = queryOne<{
    id: string;
    user_id: string;
    storage_key: string;
    original_name: string;
    ext: string;
  }>(
    db,
    'SELECT id, user_id, storage_key, original_name, ext FROM files WHERE id = ?',
    payload.fileId
  );
  if (!fileRow) return;

  const nowStart = new Date().toISOString();
  db.prepare(
    "UPDATE files SET extract_status = 'processing', preview_status = 'processing', extract_error = NULL, updated_at = ? WHERE id = ?"
  ).run(nowStart, fileRow.id);

  const buf = await storage.get(fileRow.storage_key);
  if (!buf) {
    throw new Error('Stored file binary not found');
  }

  const extracted = await extractDocumentContent(fileRow.original_name, buf);

  let previewKey: string | null = null;
  let previewStatus: 'ready' | 'failed' = 'ready';

  if (fileRow.ext === '.pptx' || fileRow.ext === '.ppt') {
    const convertedPdf = await tryConvertPptxToPdf(
      services,
      fileRow.original_name,
      buf
    );
    if (convertedPdf) {
      previewKey = `${fileRow.user_id}/previews/${fileRow.id}.pdf`;
      await storage.put(previewKey, convertedPdf, 'application/pdf');
    }
  }

  const nowDone = new Date().toISOString();
  db.prepare(
    `UPDATE files
     SET page_count = ?,
         preview_key = ?,
         preview_status = ?,
         extract_status = 'ready',
         extract_error = NULL,
         outline_json = ?,
         html_content = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(
    extracted.pageCount,
    previewKey,
    previewStatus,
    extracted.outline ? JSON.stringify(extracted.outline) : null,
    extracted.htmlContent ?? null,
    nowDone,
    fileRow.id
  );

  // Re-index every active item pointing to this file
  const items = queryAll<{
    id: string;
    meeting_id: string;
    course_id: string;
    user_id: string;
    title: string;
    tags_json: string;
  }>(
    db,
    'SELECT id, meeting_id, course_id, user_id, title, tags_json FROM items WHERE file_id = ? AND deleted_at IS NULL',
    fileRow.id
  );

  for (const item of items) {
    let tags: string[] = [];
    try {
      tags = JSON.parse(item.tags_json || '[]') as string[];
    } catch {
      tags = [];
    }
    indexItemPages(db, {
      itemId: item.id,
      meetingId: item.meeting_id,
      courseId: item.course_id,
      userId: item.user_id,
      title: item.title,
      tags,
      pages: extracted.pages,
    });

    // Invalidate stale cached summaries for this item & meeting (FR-AI-25)
    db.prepare(
      "DELETE FROM summaries WHERE user_id = ? AND ((scope_type = 'item' AND scope_ref = ?) OR (scope_type = 'meeting' AND scope_ref = ?))"
    ).run(item.user_id, item.id, item.meeting_id);
  }
}

export async function drainPendingJobs(services: AppServices): Promise<number> {
  let processed = 0;
  while (true) {
    const nowIso = new Date().toISOString();
    const job = queryOne<DbJobRow>(
      services.db,
      `SELECT id, user_id, type, payload_json, status, attempts, max_attempts
       FROM jobs
       WHERE status = 'pending' AND run_after <= ?
       ORDER BY created_at ASC
       LIMIT 1`,
      nowIso
    );

    if (!job) break;

    const attempt = job.attempts + 1;
    services.db
      .prepare("UPDATE jobs SET status = 'processing', attempts = ?, updated_at = ? WHERE id = ?")
      .run(attempt, nowIso, job.id);

    try {
      const payload = JSON.parse(job.payload_json || '{}') as Record<string, unknown>;
      if (job.type === 'extract') {
        await executeExtractJob(services, payload as { fileId: string; itemId?: string });
      }
      services.db
        .prepare("UPDATE jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), job.id);
      processed += 1;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Job failed';
      const payload = JSON.parse(job.payload_json || '{}') as { fileId?: string };

      if (attempt >= job.max_attempts) {
        services.db
          .prepare("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
          .run(msg, new Date().toISOString(), job.id);
        if (payload.fileId) {
          services.db
            .prepare(
              "UPDATE files SET extract_status = 'failed', preview_status = 'failed', extract_error = ?, updated_at = ? WHERE id = ?"
            )
            .run(msg, new Date().toISOString(), payload.fileId);
        }
      } else {
        const backoffMs = Math.pow(2, attempt) * 500;
        const nextRun = new Date(Date.now() + backoffMs).toISOString();
        services.db
          .prepare(
            "UPDATE jobs SET status = 'pending', run_after = ?, error = ?, updated_at = ? WHERE id = ?"
          )
          .run(nextRun, msg, new Date().toISOString(), job.id);
      }
      processed += 1;
    }
  }
  return processed;
}
