import { Hono } from 'hono';
import type { FileSlideOutline } from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { queryAll, queryOne } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import type { StorageAdapter } from '../storage/index.js';
import type { DbFileRow } from '../services/mappers.js';

function sanitizeDownloadFilename(name: string): string {
  return name.replace(/["\\\r\n]/g, '_');
}

async function serveStoredBinary(
  storage: StorageAdapter,
  storageKey: string,
  mime: string,
  disposition: string,
  rangeHeader: string | undefined
): Promise<Response> {
  const headers = new Headers();
  headers.set('Content-Type', mime || 'application/octet-stream');
  headers.set('Content-Disposition', disposition);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('X-Content-Type-Options', 'nosniff');
  // Strict sandbox CSP so uploaded files can never execute scripts (§10.3)
  headers.set(
    'Content-Security-Policy',
    "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';"
  );

  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    const stat = await storage.stat(storageKey);
    if (!stat) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'Stored binary missing');
    }
    const match = /^bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (match && stat.size > 0) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;
      const clampedStart = Math.max(0, Math.min(start, stat.size - 1));
      const clampedEnd = Math.max(clampedStart, Math.min(end, stat.size - 1));
      const ranged = await storage.getRange(storageKey, clampedStart, clampedEnd);
      if (!ranged) {
        throw new AppError(404, 'FILE_NOT_FOUND', 'Stored binary missing');
      }
      headers.set(
        'Content-Range',
        `bytes ${clampedStart}-${clampedEnd}/${ranged.totalSize}`
      );
      headers.set('Content-Length', String(ranged.data.length));
      return new Response(new Uint8Array(ranged.data), { status: 206, headers });
    }
  }

  const full = await storage.get(storageKey);
  if (!full) {
    throw new AppError(404, 'FILE_NOT_FOUND', 'Stored binary missing');
  }
  headers.set('Content-Length', String(full.length));
  return new Response(new Uint8Array(full), { status: 200, headers });
}

export function createFileRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);

  router.get('/:id/download', async (c) => {
    const { db, storage } = c.get('services');
    const user = c.get('user');
    const fileId = c.req.param('id');

    const row = queryOne<DbFileRow>(
      db,
      'SELECT * FROM files WHERE id = ? AND user_id = ?',
      fileId,
      user.id
    );
    if (!row) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'File not found');
    }

    const safeName = sanitizeDownloadFilename(row.original_name);
    return serveStoredBinary(
      storage,
      row.storage_key,
      row.mime,
      `attachment; filename="${safeName}"`,
      c.req.header('range')
    );
  });

  router.get('/:id/preview', async (c) => {
    const { db, storage } = c.get('services');
    const user = c.get('user');
    const fileId = c.req.param('id');

    const row = queryOne<DbFileRow>(
      db,
      'SELECT * FROM files WHERE id = ? AND user_id = ?',
      fileId,
      user.id
    );
    if (!row) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'File not found');
    }

    // If PPTX was converted to PDF preview, serve the PDF preview
    if (row.preview_key) {
      const safeName = sanitizeDownloadFilename(row.original_name + '.pdf');
      return serveStoredBinary(
        storage,
        row.preview_key,
        'application/pdf',
        `inline; filename="${safeName}"`,
        c.req.header('range')
      );
    }

    const inlineSafeExts = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt']);
    const safeMime = inlineSafeExts.has(row.ext) ? row.mime : 'application/octet-stream';
    const dispositionType = inlineSafeExts.has(row.ext) ? 'inline' : 'attachment';
    const safeName = sanitizeDownloadFilename(row.original_name);

    return serveStoredBinary(
      storage,
      row.storage_key,
      safeMime,
      `${dispositionType}; filename="${safeName}"`,
      c.req.header('range')
    );
  });

  router.get('/:id/pages/:n', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const fileId = c.req.param('id');
    const pageNo = Number.parseInt(c.req.param('n') || '1', 10);

    const row = queryOne<DbFileRow>(
      db,
      'SELECT * FROM files WHERE id = ? AND user_id = ?',
      fileId,
      user.id
    );
    if (!row) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'File not found');
    }

    let slideOutline: FileSlideOutline | null = null;
    if (row.outline_json) {
      try {
        const parsed = JSON.parse(row.outline_json) as FileSlideOutline[];
        slideOutline = parsed.find((s) => s.pageNo === pageNo) ?? null;
      } catch {
        slideOutline = null;
      }
    }

    const chunks = queryAll<{ heading: string; text: string }>(
      db,
      `SELECT ch.heading, ch.text
       FROM chunks ch
       JOIN items i ON i.id = ch.item_id AND i.deleted_at IS NULL
       WHERE i.file_id = ? AND ch.page_no = ?
       ORDER BY ch.rowid ASC`,
      fileId,
      pageNo
    );

    return c.json({
      fileId: row.id,
      pageNo,
      pageCount: row.page_count,
      outline: slideOutline,
      text: chunks.map((ch) => ch.text).join('\n\n'),
    });
  });

  return router;
}
