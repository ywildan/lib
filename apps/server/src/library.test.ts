import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

interface SessionCreds {
  cookie: string;
  csrf: string;
  userId: string;
}

async function registerUser(
  app: ReturnType<typeof createApp>['app'],
  email: string
): Promise<SessionCreds> {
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

describe('M1 Library Core API & Authorization (FR-CRS, FR-MTG, FR-NOTE, FR-ASG)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('creates courses with auto-weekly dates, notes, assignments, deadlines .ics, undo delete, and enforces user isolation', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-lib-'));
    tempDirs.push(storageDir);
    const { app, close } = createApp({
      config: { databaseUrl: ':memory:', storagePath: storageDir },
    });

    try {
      const rina = await registerUser(app, 'rina@student.ac.id');
      const budi = await registerUser(app, 'budi@student.ac.id');

      const rinaHeaders = {
        'Content-Type': 'application/json',
        Cookie: rina.cookie,
        'X-CSRF-Token': rina.csrf,
      };
      const budiHeaders = {
        'Content-Type': 'application/json',
        Cookie: budi.cookie,
        'X-CSRF-Token': budi.csrf,
      };

      // 1. Create course with 16 meetings + startDate (FR-CRS-01..02)
      const createRes = await app.request('/api/courses', {
        method: 'POST',
        headers: rinaHeaders,
        body: JSON.stringify({
          name: 'Database Systems',
          code: 'IF2210',
          semester: '2026 Ganjil',
          meetingCount: 16,
          startDate: '2026-09-07',
        }),
      });
      expect(createRes.status).toBe(201);
      const { course, meetings } = (await createRes.json()) as {
        course: { id: string };
        meetings: Array<{ id: string; number: number; date: string | null }>;
      };
      // Meeting 0 + Meetings 1..16 = 17 meetings
      expect(meetings).toHaveLength(17);
      const week1 = meetings.find((m) => m.number === 1)!;
      const week2 = meetings.find((m) => m.number === 2)!;
      const week16 = meetings.find((m) => m.number === 16)!;
      expect(week1.date).toBe('2026-09-07');
      expect(week2.date).toBe('2026-09-14');

      // 2. Authorization check: Budi MUST NOT read, update, or delete Rina's course
      const budiGetCourse = await app.request(`/api/courses/${course.id}`, {
        headers: { Cookie: budi.cookie },
      });
      expect(budiGetCourse.status).toBe(404);

      const budiPatchMeeting = await app.request(`/api/meetings/${week1.id}`, {
        method: 'PATCH',
        headers: budiHeaders,
        body: JSON.stringify({ title: 'Hacked' }),
      });
      expect(budiPatchMeeting.status).toBe(404);

      // 3. Add a note to Week 16 and verify shrinking meetingCount below 16 is blocked (§12)
      const noteRes = await app.request('/api/items/notes', {
        method: 'POST',
        headers: rinaHeaders,
        body: JSON.stringify({
          meetingId: week16.id,
          title: 'Final Review Notes',
          noteMd: '# BCNF vs 3NF\nEvery determinant is a candidate key.',
          tags: ['normalization', 'exam'],
        }),
      });
      expect(noteRes.status).toBe(201);
      const { item: noteItem } = (await noteRes.json()) as { item: { id: string } };

      const shrinkBlocked = await app.request(`/api/courses/${course.id}`, {
        method: 'PATCH',
        headers: rinaHeaders,
        body: JSON.stringify({ meetingCount: 12 }),
      });
      expect(shrinkBlocked.status).toBe(409);

      // 4. Move item from Week 16 -> Week 2, then shrinking to 12 succeeds!
      const moveRes = await app.request(`/api/items/${noteItem.id}/move`, {
        method: 'POST',
        headers: rinaHeaders,
        body: JSON.stringify({ targetMeetingId: week2.id }),
      });
      expect(moveRes.status).toBe(200);

      const shrinkOk = await app.request(`/api/courses/${course.id}`, {
        method: 'PATCH',
        headers: rinaHeaders,
        body: JSON.stringify({ meetingCount: 12 }),
      });
      expect(shrinkOk.status).toBe(200);

      // 5. Soft-delete + 10-second Undo restore (FR-UP-08)
      const delRes = await app.request(`/api/items/${noteItem.id}`, {
        method: 'DELETE',
        headers: rinaHeaders,
      });
      expect(delRes.status).toBe(200);

      const getDeleted = await app.request(`/api/items/${noteItem.id}`, {
        headers: { Cookie: rina.cookie },
      });
      expect(getDeleted.status).toBe(404);

      const restoreRes = await app.request(`/api/items/${noteItem.id}/restore`, {
        method: 'POST',
        headers: rinaHeaders,
      });
      expect(restoreRes.status).toBe(200);

      const getRestored = await app.request(`/api/items/${noteItem.id}`, {
        headers: { Cookie: rina.cookie },
      });
      expect(getRestored.status).toBe(200);

      // 6. Assignments & Deadlines + .ics export (FR-ASG-01..04)
      const pastIso = new Date(Date.now() - 2 * 86400_000).toISOString();
      const soonIso = new Date(Date.now() + 3 * 86400_000).toISOString();

      await app.request('/api/items/notes', {
        method: 'POST',
        headers: rinaHeaders,
        body: JSON.stringify({
          meetingId: week1.id,
          title: 'Overdue Quiz 1',
          type: 'assignment',
          dueAt: pastIso,
          status: 'todo',
        }),
      });
      await app.request('/api/items/notes', {
        method: 'POST',
        headers: rinaHeaders,
        body: JSON.stringify({
          meetingId: week2.id,
          title: 'Upcoming ER Lab',
          type: 'assignment',
          dueAt: soonIso,
          status: 'in_progress',
        }),
      });

      const dlRes = await app.request('/api/deadlines', {
        headers: { Cookie: rina.cookie },
      });
      expect(dlRes.status).toBe(200);
      const dlJson = (await dlRes.json()) as {
        groups: { overdue: Array<{ title: string }>; thisWeek: Array<{ title: string }> };
      };
      expect(dlJson.groups.overdue.map((i) => i.title)).toContain('Overdue Quiz 1');
      expect(dlJson.groups.thisWeek.map((i) => i.title)).toContain('Upcoming ER Lab');

      const icsRes = await app.request('/api/deadlines.ics', {
        headers: { Cookie: rina.cookie },
      });
      expect(icsRes.status).toBe(200);
      const icsText = await icsRes.text();
      expect(icsText).toContain('BEGIN:VCALENDAR');
      expect(icsText).toContain('Upcoming ER Lab');
      expect(icsText).toContain('END:VCALENDAR');
    } finally {
      close();
    }
  });
});
