import { chunkDocumentPages, type PageTextInput } from '@studyshelf/parsers';
import { queryAll, queryOne, withTransaction, type AppDatabase } from '../db/index.js';
import { newId } from '../lib/id.js';

export function indexItemPages(
  db: AppDatabase,
  params: {
    itemId: string;
    meetingId: string;
    courseId: string;
    userId: string;
    title: string;
    tags: string[];
    pages: PageTextInput[];
  }
): number {
  const chunks = chunkDocumentPages(params.pages);
  const now = new Date().toISOString();
  const tagsStr = params.tags.join(' ');

  withTransaction(db, () => {
    db.prepare('DELETE FROM chunks WHERE item_id = ?').run(params.itemId);
    db.prepare('DELETE FROM chunks_fts WHERE item_id = ?').run(params.itemId);

    // Even if pages have minimal text, index at least a title/tags stub so title/tag search always finds the item
    if (chunks.length === 0) {
      const stubId = newId();
      db.prepare(
        'INSERT INTO chunks_fts (chunk_id, user_id, course_id, meeting_id, item_id, title, tags, heading, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        stubId,
        params.userId,
        params.courseId,
        params.meetingId,
        params.itemId,
        params.title,
        tagsStr,
        params.title,
        ''
      );
      return;
    }

    const insertChunk = db.prepare(
      `INSERT INTO chunks (id, item_id, meeting_id, course_id, user_id, page_no, heading, text, token_count, content_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertFts = db.prepare(
      `INSERT INTO chunks_fts (chunk_id, user_id, course_id, meeting_id, item_id, title, tags, heading, text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const c of chunks) {
      const chunkId = newId();
      insertChunk.run(
        chunkId,
        params.itemId,
        params.meetingId,
        params.courseId,
        params.userId,
        c.pageNo,
        c.heading,
        c.text,
        c.tokenCount,
        c.contentHash,
        now
      );
      insertFts.run(
        chunkId,
        params.userId,
        params.courseId,
        params.meetingId,
        params.itemId,
        params.title,
        tagsStr,
        c.heading,
        c.text
      );
    }
  });

  return chunks.length;
}

export function syncItemFtsMetadata(db: AppDatabase, itemId: string): void {
  const item = queryOne<{
    id: string;
    user_id: string;
    course_id: string;
    meeting_id: string;
    title: string;
    tags_json: string;
    deleted_at: string | null;
  }>(
    db,
    'SELECT id, user_id, course_id, meeting_id, title, tags_json, deleted_at FROM items WHERE id = ?',
    itemId
  );

  db.prepare('DELETE FROM chunks_fts WHERE item_id = ?').run(itemId);
  if (!item || item.deleted_at) return;

  let tags: string[] = [];
  try {
    tags = JSON.parse(item.tags_json || '[]') as string[];
  } catch {
    tags = [];
  }
  const tagsStr = tags.join(' ');

  // Keep chunks' meeting_id and course_id synced if item moved
  db.prepare(
    'UPDATE chunks SET meeting_id = ?, course_id = ? WHERE item_id = ?'
  ).run(item.meeting_id, item.course_id, itemId);

  const chunks = queryAll<{ id: string; heading: string; text: string }>(
    db,
    'SELECT id, heading, text FROM chunks WHERE item_id = ? ORDER BY page_no ASC',
    itemId
  );

  const insertFts = db.prepare(
    `INSERT INTO chunks_fts (chunk_id, user_id, course_id, meeting_id, item_id, title, tags, heading, text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  if (chunks.length === 0) {
    insertFts.run(
      newId(),
      item.user_id,
      item.course_id,
      item.meeting_id,
      item.id,
      item.title,
      tagsStr,
      item.title,
      ''
    );
    return;
  }

  for (const ch of chunks) {
    insertFts.run(
      ch.id,
      item.user_id,
      item.course_id,
      item.meeting_id,
      item.id,
      item.title,
      tagsStr,
      ch.heading,
      ch.text
    );
  }
}
