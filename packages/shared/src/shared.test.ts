import { describe, expect, it } from 'vitest';
import {
  detectItemTypeFromFilename,
  detectMeetingFromFilename,
  normalizeAiBaseUrl,
  suggestFromFilename,
} from './index.js';

describe('smart filename detection (FR-UP-03)', () => {
  it('detects English and Indonesian meeting patterns accurately', () => {
    expect(detectMeetingFromFilename('Week 3 - Relational Algebra.pptx')).toBe(3);
    expect(detectMeetingFromFilename('Minggu 2 - ER Model.pptx')).toBe(2);
    expect(detectMeetingFromFilename('Pertemuan 05_Normalisasi.pdf')).toBe(5);
    expect(detectMeetingFromFilename('W08_Midterm_Review.pptx')).toBe(8);
    expect(detectMeetingFromFilename('M3_Joins.pdf')).toBe(3);
    expect(detectMeetingFromFilename('pert-12-indexing.pptx')).toBe(12);
    expect(detectMeetingFromFilename('Bab 4 - SQL Dasar.docx')).toBe(4);
    expect(detectMeetingFromFilename('Silabus_IF2210_BasisData.pdf')).toBe(0);
  });

  it('detects item types from keywords', () => {
    expect(detectItemTypeFromFilename('Tugas 1 - ER Diagram.pdf')).toBe('assignment');
    expect(detectItemTypeFromFilename('Week 4 Assignment.docx')).toBe('assignment');
    expect(detectItemTypeFromFilename('Quiz 2 Normalization.pdf')).toBe('assignment');
    expect(detectItemTypeFromFilename('Lab 03 SQL Queries.pdf')).toBe('assignment');
    expect(detectItemTypeFromFilename('Catatan Minggu 5.md')).toBe('note');
    expect(detectItemTypeFromFilename('Lecture_Notes_W6.txt')).toBe('note');
    expect(detectItemTypeFromFilename('Minggu 2 - ER Model.pptx')).toBe('material');
  });

  it('falls back to defaultMeetingNumber when filename has no meeting number', () => {
    const res = suggestFromFilename('Database_Intro_Slides.pptx', {
      defaultMeetingNumber: 4,
      maxMeetingCount: 16,
    });
    expect(res.meetingNumber).toBe(4);
    expect(res.type).toBe('material');
    expect(res.suggestedTitle).toBe('Database Intro Slides');
  });
});

describe('AI base URL normalization (FR-AI-03)', () => {
  it('trims trailing slashes and preserves /v1', () => {
    const res = normalizeAiBaseUrl('https://api.openai.com/v1///');
    expect(res.url).toBe('https://api.openai.com/v1');
    expect(res.hints).toHaveLength(0);
  });

  it('appends /v1 when bare host URL is given', () => {
    const res = normalizeAiBaseUrl('http://localhost:11434');
    expect(res.url).toBe('http://localhost:11434/v1');
    expect(res.hints.length).toBeGreaterThan(0);
  });

  it('strips accidental /chat/completions suffix with a helpful hint', () => {
    const res = normalizeAiBaseUrl('https://openrouter.ai/api/v1/chat/completions');
    expect(res.url).toBe('https://openrouter.ai/api/v1');
    expect(res.hints[0]).toContain('/chat/completions');
  });
});
