import type { DatabaseSync } from 'node:sqlite';
import type { ContextScope } from '@studyshelf/shared';
import type { CitableItemEntry, SourcePassageForPrompt } from '@studyshelf/ai';
import { queryAll } from '../db/index.js';

export interface ScopedContextBuildResult {
  strategy: 'full_text' | 'rag_bm25' | 'hybrid_rag' | 'hierarchical_summary';
  totalItems: number;
  estimatedTokens: number;
  passages: SourcePassageForPrompt[];
  catalog: CitableItemEntry[];
  previewItems: Array<{
    itemId: string;
    title: string;
    filename: string;
    meetingNumber: number;
    tokenCount: number;
  }>;
}

interface RawScopedItem {
  item_id: string;
  course_id: string;
  meeting_id: string;
  meeting_number: number;
  title: string;
  filename: string | null;
  ext: string | null;
  page_count: number | null;
}

interface RawScopedChunk {
  chunk_id: string;
  item_id: string;
  page_no: number;
  heading: string;
  text: string;
  token_count: number;
  embedding: Uint8Array | null;
}

export function resolveScopedItems(
  db: DatabaseSync,
  userId: string,
  scope: ContextScope
): RawScopedItem[] {
  const excluded = new Set(scope.excludeItemIds || []);

  let sql = `
    SELECT
      i.id AS item_id,
      i.course_id AS course_id,
      i.meeting_id AS meeting_id,
      m.number AS meeting_number,
      i.title AS title,
      f.original_name AS filename,
      f.ext AS ext,
      f.page_count AS page_count
    FROM items i
    JOIN courses c ON c.id = i.course_id
    JOIN meetings m ON m.id = i.meeting_id
    LEFT JOIN files f ON f.id = i.file_id
    WHERE c.user_id = ?
      AND i.deleted_at IS NULL
      AND i.no_ai = 0
  `;
  const params: Array<string | number> = [userId];

  if (scope.type === 'file') {
    if (!scope.itemIds?.length) return [];
    const ph = scope.itemIds.map(() => '?').join(',');
    sql += ` AND i.id IN (${ph})`;
    params.push(...scope.itemIds);
  } else if (scope.type === 'meeting') {
    if (!scope.meetingIds?.length) return [];
    const ph = scope.meetingIds.map(() => '?').join(',');
    sql += ` AND i.meeting_id IN (${ph})`;
    params.push(...scope.meetingIds);
  } else if (scope.type === 'selected_meetings') {
    if (scope.meetingIds?.length) {
      const ph = scope.meetingIds.map(() => '?').join(',');
      sql += ` AND i.meeting_id IN (${ph})`;
      params.push(...scope.meetingIds);
    } else if (scope.courseId && scope.meetingNumbers?.length) {
      const ph = scope.meetingNumbers.map(() => '?').join(',');
      sql += ` AND i.course_id = ? AND m.number IN (${ph})`;
      params.push(scope.courseId, ...scope.meetingNumbers);
    } else {
      return [];
    }
  } else if (scope.type === 'course') {
    if (!scope.courseId) return [];
    sql += ' AND i.course_id = ?';
    params.push(scope.courseId);
  } else if (scope.type === 'all_courses') {
    sql += ' AND c.archived = 0';
  } else {
    return [];
  }

  sql += ' ORDER BY m.number ASC, i.created_at ASC';

  return queryAll<RawScopedItem>(db, sql, ...params).filter(
    (r) => !excluded.has(r.item_id)
  );
}

export function buildScopedContext(
  db: DatabaseSync,
  userId: string,
  scope: ContextScope,
  queryText: string,
  contextWindow = 32768
): ScopedContextBuildResult {
  const items = resolveScopedItems(db, userId, scope);
  if (items.length === 0) {
    return {
      strategy: 'full_text',
      totalItems: 0,
      estimatedTokens: 0,
      passages: [],
      catalog: [],
      previewItems: [],
    };
  }

  const itemMap = new Map(items.map((it) => [it.item_id, it]));
  const placeholders = items.map(() => '?').join(',');
  const allChunks = queryAll<RawScopedChunk>(
    db,
    `SELECT id AS chunk_id, item_id, page_no, heading, text, token_count, embedding
     FROM chunks
     WHERE item_id IN (${placeholders})
     ORDER BY page_no ASC, rowid ASC`,
    ...items.map((i) => i.item_id)
  );

  const maxChunkPageByItem = new Map<string, number>();
  const tokensByItem = new Map<string, number>();
  for (const ch of allChunks) {
    maxChunkPageByItem.set(
      ch.item_id,
      Math.max(maxChunkPageByItem.get(ch.item_id) ?? 1, ch.page_no)
    );
    tokensByItem.set(ch.item_id, (tokensByItem.get(ch.item_id) ?? 0) + ch.token_count);
  }

  const catalog: CitableItemEntry[] = items.map((it) => ({
    itemId: it.item_id,
    courseId: it.course_id,
    meetingId: it.meeting_id,
    meetingNumber: it.meeting_number,
    itemTitle: it.title,
    filename: it.filename || `${it.title}.md`,
    pageCount: Math.max(it.page_count ?? 1, maxChunkPageByItem.get(it.item_id) ?? 1),
  }));

  const previewItems = items.map((it) => ({
    itemId: it.item_id,
    title: it.title,
    filename: it.filename || `${it.title}.md`,
    meetingNumber: it.meeting_number,
    tokenCount: tokensByItem.get(it.item_id) ?? 0,
  }));

  const totalScopeTokens = allChunks.reduce((sum, ch) => sum + ch.token_count, 0);
  const maxContextBudget = Math.max(2048, Math.floor(contextWindow * 0.6));

  let selectedChunks: RawScopedChunk[];
  let strategy: ScopedContextBuildResult['strategy'] = 'full_text';

  if (totalScopeTokens <= maxContextBudget) {
    selectedChunks = allChunks;
  } else {
    strategy = 'rag_bm25';
    const words = queryText.trim().match(/[\p{L}\p{N}_]+/gu) || [];
    const orQuery = words
      .slice(0, 12)
      .map((w) => `"${w.replace(/"/g, '""')}"*`)
      .join(' OR ');

    let rankedIds: string[] = [];
    if (orQuery) {
      const ftsHits = queryAll<{ chunk_id: string }>(
        db,
        `SELECT chunk_id
         FROM chunks_fts
         WHERE chunks_fts MATCH ? AND user_id = ?
         ORDER BY bm25(chunks_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 5.0, 3.0, 2.0, 1.0) ASC
         LIMIT 40`,
        orQuery,
        userId
      );
      rankedIds = ftsHits
        .map((h) => h.chunk_id)
        .filter((cid) => allChunks.some((c) => c.chunk_id === cid));
    }

    const chunkById = new Map(allChunks.map((c) => [c.chunk_id, c]));
    selectedChunks = [];
    let usedTokens = 0;

    for (const cid of rankedIds) {
      const ch = chunkById.get(cid);
      if (!ch) continue;
      if (usedTokens + ch.token_count > maxContextBudget) break;
      selectedChunks.push(ch);
      usedTokens += ch.token_count;
    }

    if (selectedChunks.length === 0) {
      for (const ch of allChunks) {
        if (usedTokens + ch.token_count > maxContextBudget) break;
        selectedChunks.push(ch);
        usedTokens += ch.token_count;
      }
    }
  }

  const passages: SourcePassageForPrompt[] = selectedChunks.map((ch) => {
    const it = itemMap.get(ch.item_id)!;
    const isSlides = it.ext === '.pptx' || it.ext === '.ppt';
    return {
      itemId: it.item_id,
      meetingNumber: it.meeting_number,
      pageNo: ch.page_no || 1,
      pageKind: isSlides ? 'Slide' : 'Page',
      filename: it.filename || `${it.title}.md`,
      heading: ch.heading,
      text: ch.text,
    };
  });

  const estimatedTokens = passages.reduce(
    (sum, p) => sum + Math.max(1, Math.ceil(p.text.length / 4)),
    0
  );

  return {
    strategy,
    totalItems: items.length,
    estimatedTokens,
    passages,
    catalog,
    previewItems,
  };
}
