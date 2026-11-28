import { Hono } from 'hono';
import { updateMeetingSchema, type Summary } from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { queryAll, queryOne } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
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

export function createMeetingRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);

  router.get('/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const meetingId = c.req.param('id');

    const meetingRow = queryOne<DbMeetingRow>(
      db,
      `SELECT m.* FROM meetings m
       JOIN courses c ON c.id = m.course_id
       WHERE m.id = ? AND c.user_id = ?`,
      meetingId,
      user.id
    );
    if (!meetingRow) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Meeting not found');
    }

    const courseRow = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ?',
      meetingRow.course_id
    )!;

    const itemRows = queryAll<DbItemRow>(
      db,
      'SELECT * FROM items WHERE meeting_id = ? AND deleted_at IS NULL ORDER BY created_at ASC',
      meetingId
    );

    const fileIds = [...new Set(itemRows.map((i) => i.file_id).filter(Boolean) as string[])];
    const fileMap = new Map<string, ReturnType<typeof mapFileRow>>();
    if (fileIds.length > 0) {
      const placeholders = fileIds.map(() => '?').join(',');
      const fileRows = queryAll<DbFileRow>(
        db,
        `SELECT * FROM files WHERE id IN (${placeholders})`,
        ...fileIds
      );
      for (const f of fileRows) {
        fileMap.set(f.id, mapFileRow(f, false));
      }
    }

    const items = itemRows.map((r) =>
      mapItemRow(r, r.file_id ? fileMap.get(r.file_id) : null)
    );

    const summaryRow = queryOne<{
      id: string;
      user_id: string;
      scope_type: 'item' | 'meeting' | 'range';
      scope_ref: string;
      text_md: string;
      model: string;
      content_hash: string;
      created_at: string;
      updated_at: string;
    }>(
      db,
      "SELECT * FROM summaries WHERE user_id = ? AND scope_type = 'meeting' AND scope_ref = ?",
      user.id,
      meetingId
    );

    const summary: Summary | null = summaryRow
      ? {
          id: summaryRow.id,
          userId: summaryRow.user_id,
          scopeType: summaryRow.scope_type,
          scopeRef: summaryRow.scope_ref,
          textMd: summaryRow.text_md,
          model: summaryRow.model,
          contentHash: summaryRow.content_hash,
          createdAt: summaryRow.created_at,
          updatedAt: summaryRow.updated_at,
        }
      : null;

    const meeting = mapMeetingRow(meetingRow);
    meeting.items = items;

    return c.json({
      course: mapCourseRow(courseRow),
      meeting,
      summary,
    });
  });

  router.patch('/:id', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const meetingId = c.req.param('id');

    const existing = queryOne<DbMeetingRow>(
      db,
      `SELECT m.* FROM meetings m
       JOIN courses c ON c.id = m.course_id
       WHERE m.id = ? AND c.user_id = ?`,
      meetingId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Meeting not found');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = updateMeetingSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid meeting update');
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE meetings
       SET number = ?, title = ?, date = ?, objectives_md = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      parsed.data.number ?? existing.number,
      parsed.data.title ?? existing.title,
      parsed.data.date !== undefined ? parsed.data.date || null : existing.date,
      parsed.data.objectivesMd ?? existing.objectives_md,
      now,
      meetingId
    );

    const updated = queryOne<DbMeetingRow>(
      db,
      'SELECT * FROM meetings WHERE id = ?',
      meetingId
    )!;
    return c.json({ meeting: mapMeetingRow(updated) });
  });

  router.delete('/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const meetingId = c.req.param('id');

    const existing = queryOne<DbMeetingRow>(
      db,
      `SELECT m.* FROM meetings m
       JOIN courses c ON c.id = m.course_id
       WHERE m.id = ? AND c.user_id = ?`,
      meetingId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'Meeting not found');
    }

    if (existing.number === 0) {
      throw new AppError(400, 'CANNOT_DELETE_GENERAL', 'General meeting cannot be deleted');
    }

    const activeCount = queryOne<{ cnt: number }>(
      db,
      'SELECT COUNT(*) AS cnt FROM items WHERE meeting_id = ? AND deleted_at IS NULL',
      meetingId
    );
    if ((activeCount?.cnt ?? 0) > 0) {
      throw new AppError(
        409,
        'MEETING_NOT_EMPTY',
        'Move or delete items in this meeting before removing it'
      );
    }

    db.prepare('DELETE FROM meetings WHERE id = ?').run(meetingId);
    return c.json({ ok: true });
  });

  return router;
}
