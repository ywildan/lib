import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import {
  cleanTitleFromFilename,
  suggestFromFilename,
  uploadSuggestSchema,
  type ItemType,
} from '@studyshelf/shared';
import { validateFileMagicBytes } from '@studyshelf/parsers';
import type { AppEnv, AppServices } from '../context.js';
import { queryOne, withTransaction } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/id.js';
import { requireAuth } from '../middleware/auth.js';
import { enqueueJob } from '../services/jobs.js';
import {
  mapFileRow,
  mapItemRow,
  type DbCourseRow,
  type DbFileRow,
  type DbItemRow,
  type DbMeetingRow,
} from '../services/mappers.js';

async function finalizeUploadedBinary(params: {
  services: AppServices;
  userId: string;
  courseId: string;
  meetingId: string;
  filename: string;
  buffer: Buffer;
  title?: string;
  type?: ItemType;
  duplicateAction?: 'skip' | 'keep' | 'replace';
}): Promise<{
  status: 'created' | 'skipped' | 'replaced';
  item?: ReturnType<typeof mapItemRow>;
  duplicateOf?: { id: string; title: string };
}> {
  const { services, userId, courseId, meetingId, filename, buffer } = params;
  const { config, db, storage } = services;

  const maxBytes = config.maxUploadMb * 1024 * 1024;
  if (buffer.length > maxBytes) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `File "${filename}" exceeds the ${config.maxUploadMb} MB limit.`
    );
  }

  const quotaBytes = config.userQuotaMb * 1024 * 1024;
  const usageRow = queryOne<{ used: number }>(
    db,
    'SELECT COALESCE(SUM(size), 0) AS used FROM files WHERE user_id = ?',
    userId
  );
  if ((usageRow?.used ?? 0) + buffer.length > quotaBytes) {
    throw new AppError(
      413,
      'QUOTA_EXCEEDED',
      `Storage quota (${config.userQuotaMb} MB) exceeded.`
    );
  }

  const magic = await validateFileMagicBytes(filename, buffer);
  if (!magic.valid) {
    throw new AppError(
      400,
      'INVALID_FILE_TYPE',
      magic.reason || `Unsupported or invalid file "${filename}"`
    );
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  // Check duplicate SHA-256 per user (FR-UP-06)
  const existingDup = queryOne<{ item_id: string; item_title: string; file_id: string }>(
    db,
    `SELECT i.id AS item_id, i.title AS item_title, f.id AS file_id
     FROM files f
     JOIN items i ON i.file_id = f.id AND i.deleted_at IS NULL
     WHERE f.user_id = ? AND f.sha256 = ?
     ORDER BY i.created_at DESC LIMIT 1`,
    userId,
    sha256
  );

  const dupAction = params.duplicateAction || 'keep';
  if (existingDup && dupAction === 'skip') {
    return {
      status: 'skipped',
      duplicateOf: { id: existingDup.item_id, title: existingDup.item_title },
    };
  }

  const fileId = newId();
  const storageKey = `${userId}/files/${fileId}${magic.ext}`;
  await storage.put(storageKey, buffer, magic.mime);

  const now = new Date().toISOString();

  if (existingDup && dupAction === 'replace') {
    const oldItem = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ?',
      existingDup.item_id,
      userId
    )!;
    const oldFile = oldItem.file_id
      ? queryOne<DbFileRow>(db, 'SELECT * FROM files WHERE id = ?', oldItem.file_id)
      : undefined;
    const nextVersion = (oldFile?.version ?? 1) + 1;

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO files (
           id, user_id, storage_key, original_name, mime, ext, size, sha256,
           page_count, preview_status, extract_status, version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', 'pending', ?, ?, ?)`
      ).run(
        fileId,
        userId,
        storageKey,
        filename,
        magic.mime,
        magic.ext,
        buffer.length,
        sha256,
        nextVersion,
        now,
        now
      );

      db.prepare(
        'UPDATE items SET file_id = ?, meeting_id = ?, course_id = ?, title = ?, updated_at = ? WHERE id = ?'
      ).run(
        fileId,
        meetingId,
        courseId,
        params.title?.trim() || oldItem.title,
        now,
        oldItem.id
      );
    });

    enqueueJob(services, {
      userId,
      type: 'extract',
      payload: { fileId, itemId: oldItem.id },
    });

    const updatedItem = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', oldItem.id)!;
    const newFile = queryOne<DbFileRow>(db, 'SELECT * FROM files WHERE id = ?', fileId)!;
    return {
      status: 'replaced',
      item: mapItemRow(updatedItem, mapFileRow(newFile)),
    };
  }

  const itemId = newId();
  const itemTitle = params.title?.trim() || cleanTitleFromFilename(filename);
  const itemType: ItemType = params.type || 'material';

  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO files (
         id, user_id, storage_key, original_name, mime, ext, size, sha256,
         page_count, preview_status, extract_status, version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', 'pending', 1, ?, ?)`
    ).run(
      fileId,
      userId,
      storageKey,
      filename,
      magic.mime,
      magic.ext,
      buffer.length,
      sha256,
      now,
      now
    );

    db.prepare(
      `INSERT INTO items (
         id, meeting_id, course_id, user_id, type, title, description, tags_json,
         status, reviewed, no_ai, file_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, '', '[]', 'todo', 0, 0, ?, ?, ?)`
    ).run(itemId, meetingId, courseId, userId, itemType, itemTitle, fileId, now, now);
  });

  enqueueJob(services, {
    userId,
    type: 'extract',
    payload: { fileId, itemId },
  });

  const itemRow = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', itemId)!;
  const fileRow = queryOne<DbFileRow>(db, 'SELECT * FROM files WHERE id = ?', fileId)!;

  return {
    status: 'created',
    item: mapItemRow(itemRow, mapFileRow(fileRow)),
  };
}

export function createUploadRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);

  // POST /api/uploads/suggest (FR-UP-03, FR-UP-06)
  router.post('/suggest', async (c) => {
    const { config, db } = c.get('services');
    const user = c.get('user');

    const body = await c.req.json().catch(() => ({}));
    const parsed = uploadSuggestSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid suggest payload');
    }

    const course = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      parsed.data.courseId,
      user.id
    );
    if (!course) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    const maxBytes = config.maxUploadMb * 1024 * 1024;
    const suggestions = parsed.data.files.map((f) => {
      const base = suggestFromFilename(f.filename, {
        defaultMeetingNumber: parsed.data.defaultMeetingNumber ?? 0,
        maxMeetingCount: course.meeting_count,
        fileSize: f.size,
        maxBytes,
      });

      if (f.sha256) {
        const dup = queryOne<{ id: string; title: string }>(
          db,
          `SELECT i.id, i.title
           FROM files fl
           JOIN items i ON i.file_id = fl.id AND i.deleted_at IS NULL
           WHERE fl.user_id = ? AND fl.sha256 = ?
           ORDER BY i.created_at DESC LIMIT 1`,
          user.id,
          f.sha256
        );
        if (dup) {
          base.duplicateItemId = dup.id;
          base.duplicateItemTitle = dup.title;
        }
      }
      return base;
    });

    return c.json({ suggestions });
  });

  // Chunked upload init (FR-UP-05, §8)
  router.post('/init', async (c) => {
    const { config, db, uploadLimiter } = c.get('services');
    const user = c.get('user');
    const rate = uploadLimiter.check(`up:${user.id}`);
    if (!rate.allowed) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many upload requests');
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      courseId?: string;
      meetingId?: string;
      filename?: string;
      mime?: string;
      totalSize?: number;
      title?: string;
      type?: ItemType;
      duplicateAction?: 'skip' | 'keep' | 'replace';
    };

    if (!body.courseId || !body.meetingId || !body.filename || typeof body.totalSize !== 'number') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Missing required chunked upload fields');
    }

    if (body.totalSize > config.maxUploadMb * 1024 * 1024) {
      throw new AppError(
        413,
        'FILE_TOO_LARGE',
        `File exceeds ${config.maxUploadMb} MB limit`
      );
    }

    const mtg = queryOne<DbMeetingRow>(
      db,
      `SELECT m.* FROM meetings m
       JOIN courses c ON c.id = m.course_id
       WHERE m.id = ? AND c.id = ? AND c.user_id = ?`,
      body.meetingId,
      body.courseId,
      user.id
    );
    if (!mtg) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Target meeting not found');
    }

    const uploadId = newId();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `ss-chunk-${uploadId}-`));
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    db.prepare(
      `INSERT INTO chunked_uploads (id, user_id, course_id, meeting_id, filename, mime, total_size, metadata_json, temp_dir, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      uploadId,
      user.id,
      body.courseId,
      body.meetingId,
      body.filename,
      body.mime || 'application/octet-stream',
      body.totalSize,
      JSON.stringify({
        title: body.title,
        type: body.type,
        duplicateAction: body.duplicateAction,
      }),
      tempDir,
      now,
      expiresAt
    );

    return c.json({ uploadId, partSizeBytes: 5 * 1024 * 1024 }, 201);
  });

  // PUT /api/uploads/:id/part?partNumber=1
  router.put('/:id/part', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const uploadId = c.req.param('id');
    const partNumber = Number.parseInt(c.req.query('partNumber') || '1', 10);

    const session = queryOne<{ temp_dir: string; total_size: number }>(
      db,
      'SELECT temp_dir, total_size FROM chunked_uploads WHERE id = ? AND user_id = ?',
      uploadId,
      user.id
    );
    if (!session) {
      throw new AppError(404, 'UPLOAD_NOT_FOUND', 'Chunked upload session not found');
    }

    const buf = Buffer.from(await c.req.arrayBuffer());
    const partPath = path.join(
      session.temp_dir,
      `part-${String(partNumber).padStart(6, '0')}`
    );
    await fs.writeFile(partPath, buf);
    return c.json({ ok: true, partNumber, bytes: buf.length });
  });

  // POST /api/uploads/:id/complete
  router.post('/:id/complete', async (c) => {
    const services = c.get('services');
    const { db } = services;
    const user = c.get('user');
    const uploadId = c.req.param('id');

    const session = queryOne<{
      id: string;
      course_id: string;
      meeting_id: string;
      filename: string;
      metadata_json: string;
      temp_dir: string;
    }>(
      db,
      'SELECT * FROM chunked_uploads WHERE id = ? AND user_id = ?',
      uploadId,
      user.id
    );
    if (!session) {
      throw new AppError(404, 'UPLOAD_NOT_FOUND', 'Chunked upload session not found');
    }

    try {
      const partFiles = (await fs.readdir(session.temp_dir))
        .filter((f) => f.startsWith('part-'))
        .sort();
      const buffers: Buffer[] = [];
      for (const pf of partFiles) {
        buffers.push(await fs.readFile(path.join(session.temp_dir, pf)));
      }
      const combined = Buffer.concat(buffers);
      const meta = JSON.parse(session.metadata_json || '{}') as {
        title?: string;
        type?: ItemType;
        duplicateAction?: 'skip' | 'keep' | 'replace';
      };

      const result = await finalizeUploadedBinary({
        services,
        userId: user.id,
        courseId: session.course_id,
        meetingId: session.meeting_id,
        filename: session.filename,
        buffer: combined,
        title: meta.title,
        type: meta.type,
        duplicateAction: meta.duplicateAction,
      });

      return c.json(result, result.status === 'created' ? 201 : 200);
    } finally {
      db.prepare('DELETE FROM chunked_uploads WHERE id = ?').run(uploadId);
      await fs.rm(session.temp_dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  return router;
}

export function registerMultipartItemUploadRoutes(router: Hono<AppEnv>): void {
  // Direct multipart POST /api/items/upload
  router.post('/upload', async (c) => {
    const services = c.get('services');
    const { db, uploadLimiter } = services;
    const user = c.get('user');

    const rate = uploadLimiter.check(`up:${user.id}`);
    if (!rate.allowed) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many upload requests');
    }

    const body = await c.req.parseBody();
    const rawFile = body.file;
    if (!(rawFile instanceof File)) {
      throw new AppError(400, 'FILE_REQUIRED', 'Multipart field "file" is required');
    }

    const courseId = String(body.courseId || '');
    let meetingId = String(body.meetingId || '');
    const meetingNumberStr = body.meetingNumber !== undefined ? String(body.meetingNumber) : '';
    const title = body.title ? String(body.title) : undefined;
    const type = (body.type ? String(body.type) : 'material') as ItemType;
    const duplicateAction = (
      body.duplicateAction ? String(body.duplicateAction) : 'keep'
    ) as 'skip' | 'keep' | 'replace';

    const course = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      courseId,
      user.id
    );
    if (!course) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    if (!meetingId && meetingNumberStr !== '') {
      const mRow = queryOne<DbMeetingRow>(
        db,
        'SELECT * FROM meetings WHERE course_id = ? AND number = ?',
        courseId,
        Number.parseInt(meetingNumberStr, 10)
      );
      if (mRow) meetingId = mRow.id;
    }

    const mtg = queryOne<DbMeetingRow>(
      db,
      'SELECT * FROM meetings WHERE id = ? AND course_id = ?',
      meetingId,
      courseId
    );
    if (!mtg) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Meeting not found');
    }

    const buffer = Buffer.from(await rawFile.arrayBuffer());
    const result = await finalizeUploadedBinary({
      services,
      userId: user.id,
      courseId,
      meetingId: mtg.id,
      filename: rawFile.name,
      buffer,
      title,
      type,
      duplicateAction,
    });

    return c.json(result, result.status === 'created' ? 201 : 200);
  });

  // Version replace POST /api/items/:id/replace-file (FR-UP-09)
  router.post('/:id/replace-file', async (c) => {
    const services = c.get('services');
    const { config, db, storage } = services;
    const user = c.get('user');
    const itemId = c.req.param('id');

    const item = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      itemId,
      user.id
    );
    if (!item) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    }

    const body = await c.req.parseBody();
    const rawFile = body.file;
    if (!(rawFile instanceof File)) {
      throw new AppError(400, 'FILE_REQUIRED', 'Multipart field "file" is required');
    }

    const buffer = Buffer.from(await rawFile.arrayBuffer());
    if (buffer.length > config.maxUploadMb * 1024 * 1024) {
      throw new AppError(413, 'FILE_TOO_LARGE', `File exceeds ${config.maxUploadMb} MB limit`);
    }

    const magic = await validateFileMagicBytes(rawFile.name, buffer);
    if (!magic.valid) {
      throw new AppError(400, 'INVALID_FILE_TYPE', magic.reason || 'Invalid file format');
    }

    const oldFile = item.file_id
      ? queryOne<DbFileRow>(db, 'SELECT * FROM files WHERE id = ?', item.file_id)
      : undefined;
    const nextVersion = (oldFile?.version ?? 1) + 1;
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const fileId = newId();
    const storageKey = `${user.id}/files/${fileId}${magic.ext}`;
    await storage.put(storageKey, buffer, magic.mime);

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO files (
           id, user_id, storage_key, original_name, mime, ext, size, sha256,
           page_count, preview_status, extract_status, version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', 'pending', ?, ?, ?)`
      ).run(
        fileId,
        user.id,
        storageKey,
        rawFile.name,
        magic.mime,
        magic.ext,
        buffer.length,
        sha256,
        nextVersion,
        now,
        now
      );

      db.prepare('UPDATE items SET file_id = ?, updated_at = ? WHERE id = ?').run(
        fileId,
        now,
        item.id
      );
    });

    enqueueJob(services, {
      userId: user.id,
      type: 'extract',
      payload: { fileId, itemId: item.id },
    });

    const updatedItem = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', item.id)!;
    const newFile = queryOne<DbFileRow>(db, 'SELECT * FROM files WHERE id = ?', fileId)!;
    return c.json({ item: mapItemRow(updatedItem, mapFileRow(newFile)) });
  });

  // Retry failed extraction POST /api/items/:id/retry (FR-UP-07)
  router.post('/:id/retry', (c) => {
    const services = c.get('services');
    const { db } = services;
    const user = c.get('user');
    const itemId = c.req.param('id');

    const item = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      itemId,
      user.id
    );
    if (!item || !item.file_id) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'File item not found');
    }

    db.prepare(
      "UPDATE files SET extract_status = 'pending', extract_error = NULL, updated_at = ? WHERE id = ?"
    ).run(new Date().toISOString(), item.file_id);

    enqueueJob(services, {
      userId: user.id,
      type: 'extract',
      payload: { fileId: item.file_id, itemId: item.id },
    });

    return c.json({ ok: true });
  });
}
