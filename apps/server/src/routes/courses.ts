import { Hono } from 'hono';
import {
  createCourseSchema,
  createMeetingSchema,
  reorderMeetingsSchema,
  updateCourseSchema,
  type AssignmentStatus,
  type Course,
  type Item,
  type Meeting,
} from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { queryAll, queryOne, withTransaction, type AppDatabase } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/id.js';
import { requireAuth } from '../middleware/auth.js';
import {
  addWeeksIsoDate,
  findCurrentWeekMeetingId,
  mapCourseRow,
  mapFileRow,
  mapItemRow,
  mapMeetingRow,
  type DbCourseRow,
  type DbFileRow,
  type DbItemRow,
  type DbMeetingRow,
} from '../services/mappers.js';

function hydrateCourseMeetings(
  db: AppDatabase,
  courseId: string,
  includeItems: boolean
): Meeting[] {
  const meetingRows = queryAll<DbMeetingRow>(
    db,
    'SELECT * FROM meetings WHERE course_id = ? ORDER BY sort_order ASC, number ASC',
    courseId
  );

  const itemRows = queryAll<DbItemRow>(
    db,
    'SELECT * FROM items WHERE course_id = ? AND deleted_at IS NULL ORDER BY created_at ASC',
    courseId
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

  const itemsByMeeting = new Map<string, Item[]>();
  for (const row of itemRows) {
    const list = itemsByMeeting.get(row.meeting_id) ?? [];
    list.push(mapItemRow(row, row.file_id ? fileMap.get(row.file_id) : null));
    itemsByMeeting.set(row.meeting_id, list);
  }

  const currentWeekId = findCurrentWeekMeetingId(meetingRows);
  const nowMs = Date.now();

  return meetingRows.map((mRow) => {
    const m = mapMeetingRow(mRow);
    const mItems = itemsByMeeting.get(m.id) ?? [];
    const counts = {
      material: 0,
      assignment: 0,
      note: 0,
      other: 0,
      total: mItems.length,
    };
    let nextDeadlineAt: string | null = null;
    let overdueCount = 0;

    for (const it of mItems) {
      counts[it.type] = (counts[it.type] ?? 0) + 1;
      if (
        it.type === 'assignment' &&
        it.dueAt &&
        it.status !== 'submitted' &&
        it.status !== 'graded'
      ) {
        const dueMs = new Date(it.dueAt).getTime();
        if (!Number.isNaN(dueMs)) {
          if (dueMs < nowMs) overdueCount += 1;
          if (!nextDeadlineAt || dueMs < new Date(nextDeadlineAt).getTime()) {
            nextDeadlineAt = it.dueAt;
          }
        }
      }
    }

    m.isCurrentWeek = m.id === currentWeekId;
    m.itemCounts = counts;
    m.nextDeadlineAt = nextDeadlineAt;
    m.overdueCount = overdueCount;
    if (includeItems) {
      m.items = mItems;
    }
    return m;
  });
}

export function createCourseRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);

  router.get('/', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const includeArchived = c.req.query('includeArchived') === 'true';

    const courseRows = queryAll<DbCourseRow>(
      db,
      includeArchived
        ? 'SELECT * FROM courses WHERE user_id = ? ORDER BY archived ASC, created_at DESC'
        : 'SELECT * FROM courses WHERE user_id = ? AND archived = 0 ORDER BY created_at DESC',
      user.id
    );

    const courses: Course[] = courseRows.map((row) => {
      const course = mapCourseRow(row);
      const meetingRows = queryAll<{ id: string; number: number; date: string | null }>(
        db,
        'SELECT id, number, date FROM meetings WHERE course_id = ? ORDER BY sort_order ASC, number ASC',
        course.id
      );
      const currentMtgId = findCurrentWeekMeetingId(meetingRows);
      const currentMtg = meetingRows.find((m) => m.id === currentMtgId);
      course.currentMeetingNumber = currentMtg ? currentMtg.number : null;

      const nextDeadlineRow = queryOne<{
        id: string;
        title: string;
        due_at: string;
        status: string;
        meeting_number: number;
      }>(
        db,
        `SELECT i.id, i.title, i.due_at, i.status, m.number AS meeting_number
         FROM items i
         JOIN meetings m ON m.id = i.meeting_id
         WHERE i.course_id = ? AND i.deleted_at IS NULL
           AND i.type = 'assignment' AND i.due_at IS NOT NULL
           AND i.status NOT IN ('submitted', 'graded')
         ORDER BY i.due_at ASC LIMIT 1`,
        course.id
      );

      course.nextDeadline = nextDeadlineRow
        ? {
            id: nextDeadlineRow.id,
            title: nextDeadlineRow.title,
            dueAt: nextDeadlineRow.due_at,
            status: nextDeadlineRow.status as AssignmentStatus,
            meetingNumber: nextDeadlineRow.meeting_number,
          }
        : null;

      const lastUploadRow = queryOne<{
        id: string;
        title: string;
        created_at: string;
        meeting_number: number;
      }>(
        db,
        `SELECT i.id, i.title, i.created_at, m.number AS meeting_number
         FROM items i
         JOIN meetings m ON m.id = i.meeting_id
         WHERE i.course_id = ? AND i.deleted_at IS NULL
         ORDER BY i.created_at DESC LIMIT 1`,
        course.id
      );

      course.lastUpload = lastUploadRow
        ? {
            id: lastUploadRow.id,
            title: lastUploadRow.title,
            createdAt: lastUploadRow.created_at,
            meetingNumber: lastUploadRow.meeting_number,
          }
        : null;

      const statsRow = queryOne<{ item_count: number; storage_bytes: number }>(
        db,
        `SELECT COUNT(i.id) AS item_count, COALESCE(SUM(f.size), 0) AS storage_bytes
         FROM items i
         LEFT JOIN files f ON f.id = i.file_id
         WHERE i.course_id = ? AND i.deleted_at IS NULL`,
        course.id
      );
      course.itemCount = statsRow?.item_count ?? 0;
      course.storageBytes = statsRow?.storage_bytes ?? 0;

      return course;
    });

    return c.json({ courses });
  });

  router.post('/', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');

    const body = await c.req.json().catch(() => ({}));
    const parsed = createCourseSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid course input',
        parsed.error.flatten()
      );
    }

    const now = new Date().toISOString();
    const courseId = newId();
    const { name, code, lecturer, semester, color, meetingCount, startDate } = parsed.data;

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO courses (id, user_id, name, code, lecturer, semester, color, start_date, meeting_count, archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        courseId,
        user.id,
        name,
        code,
        lecturer,
        semester,
        color,
        startDate || null,
        meetingCount,
        now,
        now
      );

      const insertMtg = db.prepare(
        `INSERT INTO meetings (id, course_id, number, title, date, objectives_md, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '', ?, ?, ?)`
      );

      // Meeting 0: General & Syllabus (FR-MTG-03)
      insertMtg.run(newId(), courseId, 0, 'General & Syllabus', null, 0, now, now);

      // Meetings 1..meetingCount
      for (let k = 1; k <= meetingCount; k++) {
        const autoDate = startDate ? addWeeksIsoDate(startDate, k - 1) : null;
        insertMtg.run(newId(), courseId, k, '', autoDate, k, now, now);
      }
    });

    const row = queryOne<DbCourseRow>(db, 'SELECT * FROM courses WHERE id = ?', courseId)!;
    const meetings = hydrateCourseMeetings(db, courseId, true);
    return c.json({ course: mapCourseRow(row), meetings }, 201);
  });

  router.get('/:id', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const courseId = c.req.param('id');

    const row = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      courseId,
      user.id
    );
    if (!row) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    const meetings = hydrateCourseMeetings(db, courseId, true);

    // Topic Map headings per meeting for "What did we learn when?" (FR-SRC-04)
    const headingRows = queryAll<{ meeting_id: string; heading: string }>(
      db,
      `SELECT DISTINCT meeting_id, heading FROM chunks
       WHERE course_id = ? AND heading != ''
       ORDER BY page_no ASC LIMIT 500`,
      courseId
    );
    const topicMap: Record<string, string[]> = {};
    for (const h of headingRows) {
      const list = topicMap[h.meeting_id] ?? [];
      if (list.length < 12 && !list.includes(h.heading)) {
        list.push(h.heading);
      }
      topicMap[h.meeting_id] = list;
    }

    return c.json({
      course: mapCourseRow(row),
      meetings,
      topicMap,
    });
  });

  router.patch('/:id', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const courseId = c.req.param('id');

    const existing = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      courseId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = updateCourseSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid course update'
      );
    }

    const nextMeetingCount = parsed.data.meetingCount ?? existing.meeting_count;
    if (nextMeetingCount < existing.meeting_count) {
      // Check if meetings above nextMeetingCount hold items (§12 edge case)
      const blockingRows = queryAll<{ number: number; cnt: number }>(
        db,
        `SELECT m.number, COUNT(i.id) AS cnt
         FROM meetings m
         JOIN items i ON i.meeting_id = m.id AND i.deleted_at IS NULL
         WHERE m.course_id = ? AND m.number > ?
         GROUP BY m.id`,
        courseId,
        nextMeetingCount
      );
      if (blockingRows.length > 0) {
        const weeks = blockingRows.map((b) => `Week ${b.number}`).join(', ');
        throw new AppError(
          409,
          'MEETINGS_NOT_EMPTY',
          `Cannot reduce meeting count to ${nextMeetingCount} because ${weeks} still contain items. Move or delete those items first.`
        );
      }
    }

    const now = new Date().toISOString();
    const nextStartDate =
      parsed.data.startDate !== undefined ? parsed.data.startDate : existing.start_date;

    withTransaction(db, () => {
      db.prepare(
        `UPDATE courses
         SET name = ?, code = ?, lecturer = ?, semester = ?, color = ?,
             start_date = ?, meeting_count = ?, archived = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        parsed.data.name ?? existing.name,
        parsed.data.code ?? existing.code,
        parsed.data.lecturer ?? existing.lecturer,
        parsed.data.semester ?? existing.semester,
        parsed.data.color ?? existing.color,
        nextStartDate || null,
        nextMeetingCount,
        parsed.data.archived !== undefined ? (parsed.data.archived ? 1 : 0) : existing.archived,
        now,
        courseId
      );

      if (nextMeetingCount < existing.meeting_count) {
        db.prepare('DELETE FROM meetings WHERE course_id = ? AND number > ?').run(
          courseId,
          nextMeetingCount
        );
      } else if (nextMeetingCount > existing.meeting_count) {
        const existingNumbers = new Set(
          queryAll<{ number: number }>(
            db,
            'SELECT number FROM meetings WHERE course_id = ?',
            courseId
          ).map((r) => r.number)
        );
        const insertMtg = db.prepare(
          `INSERT INTO meetings (id, course_id, number, title, date, objectives_md, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, '', ?, '', ?, ?, ?)`
        );
        for (let k = existing.meeting_count + 1; k <= nextMeetingCount; k++) {
          if (!existingNumbers.has(k)) {
            const autoDate = nextStartDate ? addWeeksIsoDate(nextStartDate, k - 1) : null;
            insertMtg.run(newId(), courseId, k, autoDate, k, now, now);
          }
        }
      }

      if (parsed.data.startDate && parsed.data.startDate !== existing.start_date) {
        const mtgs = queryAll<{ id: string; number: number; date: string | null }>(
          db,
          'SELECT id, number, date FROM meetings WHERE course_id = ? AND number >= 1',
          courseId
        );
        const upd = db.prepare('UPDATE meetings SET date = ?, updated_at = ? WHERE id = ?');
        for (const m of mtgs) {
          if (!m.date) {
            const autoDate = addWeeksIsoDate(parsed.data.startDate, m.number - 1);
            if (autoDate) upd.run(autoDate, now, m.id);
          }
        }
      }
    });

    const updated = queryOne<DbCourseRow>(db, 'SELECT * FROM courses WHERE id = ?', courseId)!;
    return c.json({ course: mapCourseRow(updated) });
  });

  router.delete('/:id', async (c) => {
    const { db, storage } = c.get('services');
    const user = c.get('user');
    const courseId = c.req.param('id');

    const existing = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      courseId,
      user.id
    );
    if (!existing) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    const fileRows = queryAll<{ id: string; storage_key: string; preview_key: string | null }>(
      db,
      `SELECT DISTINCT f.id, f.storage_key, f.preview_key
       FROM files f
       JOIN items i ON i.file_id = f.id
       WHERE i.course_id = ?`,
      courseId
    );

    withTransaction(db, () => {
      db.prepare('DELETE FROM chunks_fts WHERE course_id = ?').run(courseId);
      db.prepare('DELETE FROM courses WHERE id = ?').run(courseId);
    });

    for (const f of fileRows) {
      const stillReferenced = queryOne<{ id: string }>(
        db,
        'SELECT id FROM items WHERE file_id = ? LIMIT 1',
        f.id
      );
      if (!stillReferenced) {
        db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
        await storage.delete(f.storage_key).catch(() => undefined);
        if (f.preview_key) await storage.delete(f.preview_key).catch(() => undefined);
      }
    }

    return c.json({ ok: true });
  });

  router.get('/:id/meetings', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const courseId = c.req.param('id');

    const course = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      courseId,
      user.id
    );
    if (!course) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    const includeItems = c.req.query('includeItems') !== 'false';
    return c.json({ meetings: hydrateCourseMeetings(db, courseId, includeItems) });
  });

  router.post('/:id/meetings', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const courseId = c.req.param('id');

    const course = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      courseId,
      user.id
    );
    if (!course) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = createMeetingSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid meeting input');
    }

    const maxRow = queryOne<{ max_num: number | null; max_sort: number | null }>(
      db,
      'SELECT MAX(number) AS max_num, MAX(sort_order) AS max_sort FROM meetings WHERE course_id = ?',
      courseId
    );

    const nextNum = parsed.data.number ?? (maxRow?.max_num ?? 0) + 1;
    const nextSort = (maxRow?.max_sort ?? 0) + 1;
    const now = new Date().toISOString();
    const meetingId = newId();

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO meetings (id, course_id, number, title, date, objectives_md, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        meetingId,
        courseId,
        nextNum,
        parsed.data.title,
        parsed.data.date || null,
        parsed.data.objectivesMd,
        nextSort,
        now,
        now
      );

      if (nextNum > course.meeting_count) {
        db.prepare('UPDATE courses SET meeting_count = ?, updated_at = ? WHERE id = ?').run(
          nextNum,
          now,
          courseId
        );
      }
    });

    const row = queryOne<DbMeetingRow>(db, 'SELECT * FROM meetings WHERE id = ?', meetingId)!;
    return c.json({ meeting: mapMeetingRow(row) }, 201);
  });

  router.post('/:id/meetings/reorder', async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const courseId = c.req.param('id');

    const course = queryOne<DbCourseRow>(
      db,
      'SELECT * FROM courses WHERE id = ? AND user_id = ?',
      courseId,
      user.id
    );
    if (!course) {
      throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = reorderMeetingsSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid reorder payload');
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      const upd = db.prepare(
        'UPDATE meetings SET sort_order = ?, updated_at = ? WHERE id = ? AND course_id = ?'
      );
      parsed.data.meetingIds.forEach((mId, idx) => {
        upd.run(idx, now, mId, courseId);
      });
    });

    return c.json({ meetings: hydrateCourseMeetings(db, courseId, true) });
  });

  return router;
}
