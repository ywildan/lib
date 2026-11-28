import { Hono } from 'hono';
import type { ItemType, SearchResult } from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { queryAll } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';

function buildSafeFtsQuery(raw: string): string {
  // Extract alphanumeric words (Unicode-aware) so punctuation never breaks FTS5 MATCH
  const tokens = raw
    .trim()
    .match(/[\p{L}\p{N}_]+/gu);
  if (!tokens || tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
}

function sanitizeSnippetHtml(rawSnippet: string): string {
  // Temporarily replace FTS5 <<MARK>> markers, escape HTML, then restore <mark> tags
  return rawSnippet
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\[\[MARK_START\]\]/g, '<mark>')
    .replace(/\[\[MARK_END\]\]/g, '</mark>');
}

export function createSearchRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.use('*', requireAuth);

  router.get('/', (c) => {
    const { db } = c.get('services');
    const user = c.get('user');

    const rawQ = (c.req.query('q') || '').trim();
    const courseFilter = c.req.query('course') || '';
    const typeFilter = c.req.query('type') || '';
    const tagFilter = (c.req.query('tag') || '').trim().toLowerCase();
    const fromMeetingStr = c.req.query('fromMeeting');
    const toMeetingStr = c.req.query('toMeeting');
    const fromDate = c.req.query('fromDate') || '';
    const toDate = c.req.query('toDate') || '';
    const includeArchived = c.req.query('includeArchived') === 'true';

    const ftsQuery = buildSafeFtsQuery(rawQ);
    if (!ftsQuery) {
      return c.json({ results: [] as SearchResult[] });
    }

    const params: Array<string | number> = [ftsQuery, user.id];
    let sql = `
      SELECT
        chunks_fts.chunk_id AS chunk_id,
        chunks_fts.item_id AS item_id,
        snippet(chunks_fts, 8, '[[MARK_START]]', '[[MARK_END]]', '…', 28) AS body_snippet,
        snippet(chunks_fts, 5, '[[MARK_START]]', '[[MARK_END]]', '…', 16) AS title_snippet,
        bm25(chunks_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 5.0, 3.0, 2.0, 1.0) AS rank_score,
        COALESCE(ch.page_no, 1) AS page_no,
        COALESCE(ch.heading, i.title) AS heading,
        i.title AS item_title,
        i.type AS item_type,
        i.tags_json AS tags_json,
        i.created_at AS created_at,
        c.id AS course_id,
        c.name AS course_name,
        c.code AS course_code,
        c.color AS course_color,
        m.id AS meeting_id,
        m.number AS meeting_number,
        m.title AS meeting_title,
        f.original_name AS filename
      FROM chunks_fts
      JOIN items i ON i.id = chunks_fts.item_id AND i.deleted_at IS NULL
      JOIN courses c ON c.id = i.course_id
      JOIN meetings m ON m.id = i.meeting_id
      LEFT JOIN chunks ch ON ch.id = chunks_fts.chunk_id
      LEFT JOIN files f ON f.id = i.file_id
      WHERE chunks_fts MATCH ? AND chunks_fts.user_id = ?
    `;

    if (!includeArchived && !courseFilter) {
      sql += ' AND c.archived = 0';
    }
    if (courseFilter) {
      sql += ' AND c.id = ?';
      params.push(courseFilter);
    }
    if (typeFilter) {
      sql += ' AND i.type = ?';
      params.push(typeFilter);
    }
    if (fromMeetingStr !== undefined && fromMeetingStr !== '') {
      sql += ' AND m.number >= ?';
      params.push(Number.parseInt(fromMeetingStr, 10));
    }
    if (toMeetingStr !== undefined && toMeetingStr !== '') {
      sql += ' AND m.number <= ?';
      params.push(Number.parseInt(toMeetingStr, 10));
    }
    if (fromDate) {
      sql += ' AND i.created_at >= ?';
      params.push(fromDate);
    }
    if (toDate) {
      sql += ' AND i.created_at <= ?';
      params.push(toDate);
    }

    sql += ' ORDER BY rank_score ASC LIMIT 60';

    const rows = queryAll<{
      chunk_id: string;
      item_id: string;
      body_snippet: string;
      title_snippet: string;
      rank_score: number;
      page_no: number;
      heading: string;
      item_title: string;
      item_type: string;
      tags_json: string;
      created_at: string;
      course_id: string;
      course_name: string;
      course_code: string;
      course_color: string;
      meeting_id: string;
      meeting_number: number;
      meeting_title: string;
      filename: string | null;
    }>(db, sql, ...params);

    const results: SearchResult[] = [];
    for (const r of rows) {
      let tags: string[] = [];
      try {
        tags = JSON.parse(r.tags_json || '[]') as string[];
      } catch {
        tags = [];
      }
      if (tagFilter && !tags.some((t) => t.toLowerCase().includes(tagFilter))) {
        continue;
      }

      const rawSnippet = r.body_snippet?.trim() || r.title_snippet?.trim() || r.heading;
      results.push({
        chunkId: r.chunk_id,
        itemId: r.item_id,
        itemTitle: r.item_title,
        itemType: r.item_type as ItemType,
        tags,
        courseId: r.course_id,
        courseName: r.course_name,
        courseCode: r.course_code,
        courseColor: r.course_color,
        meetingId: r.meeting_id,
        meetingNumber: r.meeting_number,
        meetingTitle: r.meeting_title,
        pageNo: r.page_no || 1,
        heading: r.heading,
        snippetHtml: sanitizeSnippetHtml(rawSnippet),
        filename: r.filename,
        createdAt: r.created_at,
        score: Math.abs(r.rank_score),
      });
    }

    return c.json({ results });
  });

  return router;
}
