import type {
  AssignmentStatus,
  Course,
  FileRecord,
  FileSlideOutline,
  Item,
  ItemType,
  Meeting,
  ProcessingStatus,
} from '@studyshelf/shared';

export interface DbCourseRow {
  id: string;
  user_id: string;
  name: string;
  code: string;
  lecturer: string;
  semester: string;
  color: string;
  start_date: string | null;
  meeting_count: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

export interface DbMeetingRow {
  id: string;
  course_id: string;
  number: number;
  title: string;
  date: string | null;
  objectives_md: string;
  summary_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface DbFileRow {
  id: string;
  user_id: string;
  storage_key: string;
  original_name: string;
  mime: string;
  ext: string;
  size: number;
  sha256: string;
  page_count: number;
  preview_key: string | null;
  preview_status: string;
  extract_status: string;
  extract_error: string | null;
  outline_json: string | null;
  html_content: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface DbItemRow {
  id: string;
  meeting_id: string;
  course_id: string;
  user_id: string;
  type: string;
  title: string;
  description: string;
  tags_json: string;
  status: string;
  due_at: string | null;
  score: string | null;
  submission_note: string | null;
  received_at: string | null;
  reviewed: number;
  no_ai: number;
  file_id: string | null;
  note_md: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export function mapCourseRow(row: DbCourseRow): Course {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    code: row.code,
    lecturer: row.lecturer,
    semester: row.semester,
    color: row.color,
    startDate: row.start_date,
    meetingCount: row.meeting_count,
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMeetingRow(row: DbMeetingRow): Meeting {
  return {
    id: row.id,
    courseId: row.course_id,
    number: row.number,
    title: row.title,
    date: row.date,
    objectivesMd: row.objectives_md,
    summaryId: row.summary_id,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapFileRow(row: DbFileRow, includeHeavy = false): FileRecord {
  let outlineJson: FileSlideOutline[] | null = null;
  if (includeHeavy && row.outline_json) {
    try {
      outlineJson = JSON.parse(row.outline_json) as FileSlideOutline[];
    } catch {
      outlineJson = null;
    }
  }
  return {
    id: row.id,
    userId: row.user_id,
    storageKey: row.storage_key,
    originalName: row.original_name,
    mime: row.mime,
    ext: row.ext,
    size: row.size,
    sha256: row.sha256,
    pageCount: row.page_count,
    previewKey: row.preview_key,
    previewStatus: row.preview_status as ProcessingStatus,
    extractStatus: row.extract_status as ProcessingStatus,
    extractError: row.extract_error,
    outlineJson,
    htmlContent: includeHeavy ? row.html_content : undefined,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapItemRow(row: DbItemRow, file?: FileRecord | null): Item {
  let tags: string[] = [];
  try {
    tags = JSON.parse(row.tags_json || '[]') as string[];
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    meetingId: row.meeting_id,
    courseId: row.course_id,
    type: row.type as ItemType,
    title: row.title,
    description: row.description,
    tags,
    status: row.status as AssignmentStatus,
    dueAt: row.due_at,
    score: row.score,
    submissionNote: row.submission_note,
    receivedAt: row.received_at,
    reviewed: Boolean(row.reviewed),
    noAi: Boolean(row.no_ai),
    fileId: row.file_id,
    noteMd: row.note_md,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    file: file ?? null,
  };
}

/**
 * Computes weekly ISO date string (YYYY-MM-DD) for meeting k >= 1 from a course startDate.
 */
export function addWeeksIsoDate(startDateIso: string, weeksToAdd: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(startDateIso.trim());
  if (!match) return null;
  const dt = new Date(
    Date.UTC(
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10) - 1,
      Number.parseInt(match[3], 10) + weeksToAdd * 7
    )
  );
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 10);
}

/**
 * Determines which meeting corresponds to the current week based on today's date (FR-MTG-04).
 */
export function findCurrentWeekMeetingId(
  meetings: Array<{ id: string; number: number; date: string | null }>,
  nowDate = new Date()
): string | null {
  const todayMidnight = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate()
  );
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  let bestId: string | null = null;
  for (const m of meetings) {
    if (m.number <= 0 || !m.date) continue;
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(m.date);
    if (!match) continue;
    const mStart = Date.UTC(
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10) - 1,
      Number.parseInt(match[3], 10)
    );
    if (todayMidnight >= mStart && todayMidnight < mStart + sevenDaysMs) {
      return m.id;
    }
    if (mStart <= todayMidnight) {
      bestId = m.id;
    }
  }
  return bestId;
}
