import { ALLOWED_EXTENSIONS } from './constants.js';
import type { ItemType, UploadSuggestion } from './types.js';

const MEETING_PATTERNS: RegExp[] = [
  /\b(?:week|wk|minggu(?:\s*ke)?|pertemuan(?:\s*ke)?|pert|ptm|bab|chapter|lecture|kuliah|sesi|session)[\s._-]*0*(\d{1,2})\b/i,
  /(?:^|[\s._([{-])(?:w|m)0*(\d{1,2})(?=$|[\s._)\]}A-Za-z-])/i,
  /(?:^|[\s._([{-])(?:w|m)[\s._-]*0*(\d{1,2})\b/i,
];

const SYLLABUS_PATTERN = /\b(?:syllabus|silabus|rps|kontrak[\s._-]*kuliah|course[\s._-]*outline)\b/i;

const ASSIGNMENT_PATTERN =
  /\b(?:tugas|assignment|asg|quiz|kuis|lab|praktikum|homework|hw|pr|exercise|latihan|ujian|uts|uas|midterm|final[\s._-]*project|proyek)\b/i;

const NOTE_PATTERN = /\b(?:catatan|notes?|ringkasan|rangkuman|summary|notulensi)\b/i;

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return '';
  return filename.slice(idx).toLowerCase();
}

export function isSupportedExtension(filename: string): boolean {
  const ext = getExtension(filename);
  return (ALLOWED_EXTENSIONS as readonly string[]).includes(ext);
}

export function cleanTitleFromFilename(filename: string): string {
  const idx = filename.lastIndexOf('.');
  const base = idx > 0 ? filename.slice(0, idx) : filename;
  return base
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim() || filename;
}

export function detectMeetingFromFilename(
  filename: string,
  maxMeetingCount = 32
): number | null {
  const base = cleanTitleFromFilename(filename);
  if (SYLLABUS_PATTERN.test(base)) {
    return 0;
  }

  for (const regex of MEETING_PATTERNS) {
    const match = regex.exec(base);
    if (match && match[1]) {
      const num = Number.parseInt(match[1], 10);
      if (Number.isInteger(num) && num >= 0 && num <= maxMeetingCount) {
        return num;
      }
    }
  }
  return null;
}

export function detectItemTypeFromFilename(filename: string): ItemType {
  const base = cleanTitleFromFilename(filename);
  if (ASSIGNMENT_PATTERN.test(base)) {
    return 'assignment';
  }
  if (NOTE_PATTERN.test(base)) {
    return 'note';
  }
  return 'material';
}

export function suggestFromFilename(
  filename: string,
  options?: {
    defaultMeetingNumber?: number | null;
    maxMeetingCount?: number;
    fileSize?: number;
    maxBytes?: number;
  }
): UploadSuggestion {
  const detected = detectMeetingFromFilename(filename, options?.maxMeetingCount ?? 32);
  const meetingNumber =
    detected !== null ? detected : (options?.defaultMeetingNumber ?? null);
  const type = detectItemTypeFromFilename(filename);
  const suggestedTitle = cleanTitleFromFilename(filename);
  const unsupportedType = !isSupportedExtension(filename);
  const tooLarge =
    typeof options?.fileSize === 'number' &&
    typeof options?.maxBytes === 'number' &&
    options.fileSize > options.maxBytes;

  return {
    filename,
    suggestedTitle,
    meetingNumber,
    type,
    tooLarge,
    unsupportedType,
  };
}
