import { Hono } from 'hono';
import {
  bulkItemsSchema,
  createNoteItemSchema,
  moveOrCopyItemSchema,
  updateItemSchema,
} from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { queryAll, queryOne, withTransaction, type AppDatabase } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/id.js';
import { requireAuth } from '../middleware/auth.js';
import { indexItemPages, syncItemFtsMetadata } from '../services/indexing.js';
import {
  mapCourseRow,
  mapFileRow,
  mapItemRow,
  mapMeetingRow,
  type DbCourseRow,
  type DbFileRow,
  type DbItemRow,
  type DbMeetingRow,
} from '../services/mappers.js';
import { registerMultipartItemUploadRoutes } from './uploads.js';

function cloneItemToMeeting(
  db: AppDatabase,
  source: DbItemRow,
  targetMeeting: DbMeetingRow,
  userId: string
): string {
  const newItemId = newId();
  const now = new Date().toISOString();

  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO items (
         id, meeting_id, course_id, user_id, type, title, description, tags_json,
         status, due_at, score, submission_note, received_at, reviewed, no_ai,
         file_id, note_md, deleted_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(
      newItemId,
      targetMeeting.id,
      targetMeeting.course_id,
      userId,
      source.type,
      source.title,
      source.description,
      source.tags_json,
      source.status,
      source.due_at,
      source.score,
      source.submission_note,
      source.received_at,
      source.reviewed,
      source.no_ai,
      source.file_id,
      source.note_md,
      now,
      now
    );

    // Clone chunks for search & RAG
    const sourceChunks = queryAll<{
      page_no: number;
      heading: string;
      text: string;
      token_count: number;
      content_hash: string;
    }>(
      db,
      'SELECT page_no, heading, text, token_count, content_hash FROM chunks WHERE item_id = ? ORDER BY page_no ASC',
      source.id
    );

    const insChunk = db.prepare(
      `INSERT INTO chunks (id, item_id, meeting_id, course_id, user_id, page_no, heading, text, token_count, content_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const sc of sourceChunks) {
      insChunk.run(
        newId(),
        newItemId,
        targetMeeting.id,
        targetMeeting.course_id,
        userId,
        sc.page_no,
        sc.heading,
        sc.text,
        sc.token_count,
        sc.content_hash,
        now
      );
    }
  });

  syncItemFtsMetadata(db, newItemId);
  return newItemId;
}

export function createItemRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);
  registerMultipartItemUploadRoutes(router);

  router.post('/notes', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');

    const body = await c.req.json().catch(() => ({}));
    const parsed = createNoteItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid note input'
      );
    }

    const meetingRow = queryOne<DbMeetingRow>(
      db,
      `SELECT m.* FROM meetings m
       JOIN courses c ON c.id = m.course_id
       WHERE m.id = ? AND c.user_id = ?`,
      parsed.data.meetingId,
      user.id
    );
    if (!meetingRow) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Target meeting not found');
    }

    const now = new Date().toISOString();
    const itemId = newId();

    db.prepare(
      `INSERT INTO items (
         id, meeting_id, course_id, user_id, type, title, description, tags_json,
         status, due_at, reviewed, no_ai, file_id, note_md, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?)`
    ).run(
      itemId,
      meetingRow.id,
      meetingRow.course_id,
      user.id,
      parsed.data.type,
      parsed.data.title,
      parsed.data.description,
      JSON.stringify(parsed.data.tags),
      parsed.data.status,
      parsed.data.dueAt || null,
      parsed.data.noteMd,
      now,
      now
    );

    const pages = parsed.data.noteMd.trim()
      ? [{ pageNo: 1, heading: parsed.data.title, text: parsed.data.noteMd }]
      : [];

    indexItemPages(db, {
      itemId,
      meetingId: meetingRow.id,
      courseId: meetingRow.course_id,
      userId: user.id,
      title: parsed.data.title,
      tags: parsed.data.tags,
      pages,
    });

    const created = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', itemId)!;
    return c.json({ item: mapItemRow(created) }, 201);
  });

  router.post('/bulk', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');

    const body = await c.req.json().catch(() => ({}));
    const parsed = bulkItemsSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid bulk action payload');
    }

    const { itemIds, action, targetMeetingId, tags, reviewed } = parsed.data;
    const placeholders = itemIds.map(() => '?').join(',');
    const ownedRows = queryAll<DbItemRow>(
      db,
      `SELECT * FROM items WHERE id IN (${placeholders}) AND user_id = ? AND deleted_at IS NULL`,
      ...itemIds,
      user.id
    );

    if (ownedRows.length === 0) {
      throw new AppError(404, 'ITEMS_NOT_FOUND', 'No matching items found');
    }

    const now = new Date().toISOString();

    if (action === 'delete') {
      withTransaction(db, () => {
        const delStmt = db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?');
        const delFts = db.prepare('DELETE FROM chunks_fts WHERE item_id = ?');
        for (const r of ownedRows) {
          delStmt.run(now, now, r.id);
          delFts.run(r.id);
        }
      });
      return c.json({ ok: true, count: ownedRows.length, deletedIds: ownedRows.map((r) => r.id) });
    }

    if (action === 'move' || action === 'copy') {
      if (!targetMeetingId) {
        throw new AppError(400, 'TARGET_REQUIRED', 'targetMeetingId is required');
      }
      const targetMtg = queryOne<DbMeetingRow>(
        db,
        `SELECT m.* FROM meetings m
         JOIN courses c ON c.id = m.course_id
         WHERE m.id = ? AND c.user_id = ?`,
        targetMeetingId,
        user.id
      );
      if (!targetMtg) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'Target meeting not found');
      }

      if (action === 'move') {
        withTransaction(db, () => {
          const mv = db.prepare(
            'UPDATE items SET meeting_id = ?, course_id = ?, updated_at = ? WHERE id = ?'
          );
          for (const r of ownedRows) {
            mv.run(targetMtg.id, targetMtg.course_id, now, r.id);
            syncItemFtsMetadata(db, r.id);
          }
        });
      } else {
        for (const r of ownedRows) {
          cloneItemToMeeting(db, r, targetMtg, user.id);
        }
      }
      return c.json({ ok: true, count: ownedRows.length });
    }

    if (action === 'retag' && tags) {
      const tagsJson = JSON.stringify(tags);
      withTransaction(db, () => {
        const upd = db.prepare('UPDATE items SET tags_json = ?, updated_at = ? WHERE id = ?');
        for (const r of ownedRows) {
          upd.run(tagsJson, now, r.id);
          syncItemFtsMetadata(db, r.id);
        }
      });
      return c.json({ ok: true, count: ownedRows.length });
    }

    if (action === 'mark_reviewed') {
      const val = reviewed === false ? 0 : 1;
      withTransaction(db, () => {
        const upd = db.prepare('UPDATE items SET reviewed = ?, updated_at = ? WHERE id = ?');
        for (const r of ownedRows) {
          upd.run(val, now, r.id);
        }
      });
      return c.json({ ok: true, count: ownedRows.length });
    }

    return c.json({ ok: true, count: 0 });
  });

  router.get('/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const itemId = c.req.param('id');

    const row = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      itemId,
      user.id
    );
    if (!row) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    }

    const fileRow = row.file_id
      ? queryOne<DbFileRow>(db, 'SELECT * FROM files WHERE id = ?', row.file_id)
      : undefined;
    const meetingRow = queryOne<DbMeetingRow>(
      db,
      'SELECT * FROM meetings WHERE id = ?',
      row.meeting_id
    )!;
    const courseRow = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ?',
      row.course_id
    )!;

    const siblingRows = queryAll<{ id: string }>(
      db,
      'SELECT id FROM items WHERE meeting_id = ? AND deleted_at IS NULL ORDER BY created_at ASC',
      row.meeting_id
    );
    const idx = siblingRows.findIndex((s) => s.id === row.id);
    const prevItemId = idx > 0 ? siblingRows[idx - 1].id : null;
    const nextItemId =
      idx >= 0 && idx < siblingRows.length - 1 ? siblingRows[idx + 1].id : null;

    const chunks = queryAll<{ page_no: number; heading: string; text: string }>(
      db,
      'SELECT page_no, heading, text FROM chunks WHERE item_id = ? ORDER BY page_no ASC',
      row.id
    );

    // Also include course items index for [[filename#slide-N]] link resolution (FR-NOTE-04)
    const courseItems = queryAll<{
      id: string;
      title: string;
      original_name: string | null;
    }>(
      db,
      `SELECT i.id, i.title, f.original_name
       FROM items i
       LEFT JOIN files f ON f.id = i.file_id
       WHERE i.course_id = ? AND i.deleted_at IS NULL`,
      row.course_id
    );

    const item = mapItemRow(row, fileRow ? mapFileRow(fileRow, true) : null);
    return c.json({
      item,
      meeting: mapMeetingRow(meetingRow),
      course: mapCourseRow(courseRow),
      prevItemId,
      nextItemId,
      chunks: chunks.map((ch) => ({
        pageNo: ch.page_no,
        heading: ch.heading,
        text: ch.text,
      })),
      courseItems: courseItems.map((ci) => ({
        id: ci.id,
        title: ci.title,
        filename: ci.original_name,
      })),
    });
  });

  router.patch('/:id', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const itemId = c.req.param('id');

    const existing = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      itemId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = updateItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid item update'
      );
    }

    let nextMeetingId = existing.meeting_id;
    let nextCourseId = existing.course_id;

    if (parsed.data.meetingId && parsed.data.meetingId !== existing.meeting_id) {
      const targetMtg = queryOne<DbMeetingRow>(
        db,
        `SELECT m.* FROM meetings m
         JOIN courses c ON c.id = m.course_id
         WHERE m.id = ? AND c.user_id = ?`,
        parsed.data.meetingId,
        user.id
      );
      if (!targetMtg) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'Target meeting not found');
      }
      nextMeetingId = targetMtg.id;
      nextCourseId = targetMtg.course_id;
    }

    const now = new Date().toISOString();
    const nextTitle = parsed.data.title ?? existing.title;
    const nextTagsJson =
      parsed.data.tags !== undefined
        ? JSON.stringify(parsed.data.tags)
        : existing.tags_json;
    const nextNoteMd =
      parsed.data.noteMd !== undefined ? parsed.data.noteMd : existing.note_md;

    db.prepare(
      `UPDATE items
       SET title = ?, type = ?, meeting_id = ?, course_id = ?, description = ?,
           tags_json = ?, status = ?, due_at = ?, score = ?, submission_note = ?,
           received_at = ?, reviewed = ?, no_ai = ?, note_md = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextTitle,
      parsed.data.type ?? existing.type,
      nextMeetingId,
      nextCourseId,
      parsed.data.description ?? existing.description,
      nextTagsJson,
      parsed.data.status ?? existing.status,
      parsed.data.dueAt !== undefined ? parsed.data.dueAt || null : existing.due_at,
      parsed.data.score !== undefined ? parsed.data.score || null : existing.score,
      parsed.data.submissionNote !== undefined
        ? parsed.data.submissionNote || null
        : existing.submission_note,
      parsed.data.receivedAt !== undefined
        ? parsed.data.receivedAt || null
        : existing.received_at,
      parsed.data.reviewed !== undefined ? (parsed.data.reviewed ? 1 : 0) : existing.reviewed,
      parsed.data.noAi !== undefined ? (parsed.data.noAi ? 1 : 0) : existing.no_ai,
      nextNoteMd,
      now,
      itemId
    );

    if (!existing.file_id && parsed.data.noteMd !== undefined) {
      let parsedTags: string[] = [];
      try {
        parsedTags = JSON.parse(nextTagsJson) as string[];
      } catch {
        parsedTags = [];
      }
      indexItemPages(db, {
        itemId,
        meetingId: nextMeetingId,
        courseId: nextCourseId,
        userId: user.id,
        title: nextTitle,
        tags: parsedTags,
        pages: nextNoteMd?.trim()
          ? [{ pageNo: 1, heading: nextTitle, text: nextNoteMd }]
          : [],
      });
    } else if (
      parsed.data.title !== undefined ||
      parsed.data.tags !== undefined ||
      parsed.data.meetingId !== undefined
    ) {
      syncItemFtsMetadata(db, itemId);
    }

    const updated = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', itemId)!;
    const fileRow = updated.file_id
      ? queryOne<DbFileRow>(db, 'SELECT * FROM files WHERE id = ?', updated.file_id)
      : undefined;
    return c.json({ item: mapItemRow(updated, fileRow ? mapFileRow(fileRow) : null) });
  });

  router.delete('/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const itemId = c.req.param('id');

    const existing = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      itemId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        itemId
      );
      db.prepare('DELETE FROM chunks_fts WHERE item_id = ?').run(itemId);
    });

    return c.json({ ok: true, id: itemId, undoExpiresInSec: 10 });
  });

  router.post('/:id/restore', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const itemId = c.req.param('id');

    const existing = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ?',
      itemId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE items SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(
      now,
      itemId
    );
    syncItemFtsMetadata(db, itemId);

    const restored = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', itemId)!;
    return c.json({ item: mapItemRow(restored) });
  });

  router.post('/:id/move', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const itemId = c.req.param('id');

    const existing = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      itemId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = moveOrCopyItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'targetMeetingId is required');
    }

    const targetMtg = queryOne<DbMeetingRow>(
      db,
      `SELECT m.* FROM meetings m
       JOIN courses c ON c.id = m.course_id
       WHERE m.id = ? AND c.user_id = ?`,
      parsed.data.targetMeetingId,
      user.id
    );
    if (!targetMtg) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Target meeting not found');
    }

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE items SET meeting_id = ?, course_id = ?, updated_at = ? WHERE id = ?'
    ).run(targetMtg.id, targetMtg.course_id, now, itemId);
    syncItemFtsMetadata(db, itemId);

    const updated = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', itemId)!;
    return c.json({ item: mapItemRow(updated) });
  });

  router.post('/:id/copy', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const itemId = c.req.param('id');

    const existing = queryOne<DbItemRow>(
      db,
      'SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      itemId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = moveOrCopyItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'targetMeetingId is required');
    }

    const targetMtg = queryOne<DbMeetingRow>(
      db,
      `SELECT m.* FROM meetings m
       JOIN courses c ON c.id = m.course_id
       WHERE m.id = ? AND c.user_id = ?`,
      parsed.data.targetMeetingId,
      user.id
    );
    if (!targetMtg) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Target meeting not found');
    }

    const newItemId = cloneItemToMeeting(db, existing, targetMtg, user.id);
    const cloned = queryOne<DbItemRow>(db, 'SELECT * FROM items WHERE id = ?', newItemId)!;
    return c.json({ item: mapItemRow(cloned) }, 201);
  });

  return router;
}
