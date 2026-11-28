import type { Context } from 'hono';
import { Hono } from 'hono';
import type { Item } from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { queryAll } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { mapItemRow, type DbItemRow } from '../services/mappers.js';

interface JoinedAssignmentRow extends DbItemRow {
  course_name: string;
  course_code: string;
  course_color: string;
  meeting_number: number;
  meeting_title: string;
}

function localDateKey(date: Date, timeZone: string): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return fmt.format(date); // YYYY-MM-DD
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function formatIcsUtc(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }
  return dt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export function createDeadlineRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);

  router.get('/', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');
    const courseFilter = c.req.query('courseId') || '';
    const statusFilter = c.req.query('status') || '';
    const tz = c.req.query('tz') || user.settings.timezone || 'UTC';

    const params: Array<string | number> = [user.id];
    let sql = `
      SELECT i.*, c.name AS course_name, c.code AS course_code, c.color AS course_color,
             m.number AS meeting_number, m.title AS meeting_title
      FROM items i
      JOIN courses c ON c.id = i.course_id
      JOIN meetings m ON m.id = i.meeting_id
      WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.type = 'assignment' AND c.archived = 0
    `;
    if (courseFilter) {
      sql += ' AND i.course_id = ?';
      params.push(courseFilter);
    }
    if (statusFilter) {
      sql += ' AND i.status = ?';
      params.push(statusFilter);
    }
    sql += ' ORDER BY CASE WHEN i.due_at IS NULL THEN 1 ELSE 0 END, i.due_at ASC';

    const rows = queryAll<JoinedAssignmentRow>(db, sql, ...params);

    const now = new Date();
    const nowMs = now.getTime();
    const todayKey = localDateKey(now, tz);
    const weekAheadMs = nowMs + 7 * 24 * 60 * 60 * 1000;

    const groups: {
      overdue: Item[];
      today: Item[];
      thisWeek: Item[];
      later: Item[];
      unscheduled: Item[];
    } = {
      overdue: [],
      today: [],
      thisWeek: [],
      later: [],
      unscheduled: [],
    };

    for (const r of rows) {
      const item = mapItemRow(r);
      item.courseName = r.course_name;
      item.courseCode = r.course_code;
      item.courseColor = r.course_color;
      item.meetingNumber = r.meeting_number;
      item.meetingTitle = r.meeting_title;

      if (!item.dueAt) {
        groups.unscheduled.push(item);
        continue;
      }

      const dueDate = new Date(item.dueAt);
      const dueMs = dueDate.getTime();
      if (Number.isNaN(dueMs)) {
        groups.unscheduled.push(item);
        continue;
      }

      const dueDayKey = localDateKey(dueDate, tz);
      const isCompleted = item.status === 'submitted' || item.status === 'graded';

      if (dueMs < nowMs && dueDayKey < todayKey && !isCompleted) {
        groups.overdue.push(item);
      } else if (dueDayKey === todayKey) {
        if (dueMs < nowMs && !isCompleted) {
          groups.overdue.push(item);
        } else {
          groups.today.push(item);
        }
      } else if (dueMs <= weekAheadMs && dueMs >= nowMs) {
        groups.thisWeek.push(item);
      } else {
        groups.later.push(item);
      }
    }

    return c.json({ groups, total: rows.length });
  });

  router.get('/ics', handleDeadlinesIcs);

  return router;
}

export function handleDeadlinesIcs(c: Context<AppEnv>): Response {
  const { db, config } = c.get('services');
  const user = c.get('user');

  const rows = queryAll<JoinedAssignmentRow>(
    db,
    `SELECT i.*, c.name AS course_name, c.code AS course_code, c.color AS course_color,
            m.number AS meeting_number, m.title AS meeting_title
     FROM items i
     JOIN courses c ON c.id = i.course_id
     JOIN meetings m ON m.id = i.meeting_id
     WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.type = 'assignment' AND i.due_at IS NOT NULL
     ORDER BY i.due_at ASC`,
    user.id
  );

  const dtStamp = formatIcsUtc(new Date().toISOString());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//StudyShelf//Student Course Library//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:StudyShelf Deadlines',
  ];

  for (const r of rows) {
    if (!r.due_at) continue;
    const dueEnd = new Date(r.due_at);
    if (Number.isNaN(dueEnd.getTime())) continue;
    const dueStart = new Date(dueEnd.getTime() - 60 * 60 * 1000);
    const summary = `[${r.course_code || r.course_name}] ${r.title}`;
    const desc = `Course: ${r.course_name} (Week ${r.meeting_number})\nStatus: ${r.status}${
      r.description ? `\n\n${r.description}` : ''
    }`;
    const url = `${config.appUrl.replace(/\/+$/, '')}/items/${r.id}`;

    lines.push(
      'BEGIN:VEVENT',
      `UID:assignment-${r.id}@studyshelf.local`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${formatIcsUtc(dueStart.toISOString())}`,
      `DTEND:${formatIcsUtc(dueEnd.toISOString())}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(desc)}`,
      `URL:${url}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  const payload = lines.join('\r\n') + '\r\n';

  return new Response(payload, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="studyshelf-deadlines.ics"',
    },
  });
}
