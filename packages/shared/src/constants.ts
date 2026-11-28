import type { QuickActionTemplate, UserSettings } from './types.js';

export const COURSE_COLORS = [
  { id: 'indigo', hex: '#4338CA', bgLight: '#EEF2FF', bgDark: '#1E1B4B', label: 'Indigo' },
  { id: 'teal', hex: '#0F766E', bgLight: '#F0FDFA', bgDark: '#134E4A', label: 'Teal' },
  { id: 'amber', hex: '#B45309', bgLight: '#FFFBEB', bgDark: '#451A03', label: 'Amber' },
  { id: 'rose', hex: '#BE123C', bgLight: '#FFF1F2', bgDark: '#4C0519', label: 'Rose' },
  { id: 'emerald', hex: '#047857', bgLight: '#ECFDF5', bgDark: '#064E3B', label: 'Emerald' },
  { id: 'sky', hex: '#0369A1', bgLight: '#F0F9FF', bgDark: '#0C4A6E', label: 'Sky' },
  { id: 'purple', hex: '#6D28D9', bgLight: '#F5F3FF', bgDark: '#2E1065', label: 'Purple' },
  { id: 'slate', hex: '#334155', bgLight: '#F8FAFC', bgDark: '#0F172A', label: 'Slate' },
] as const;

export const ALLOWED_EXTENSIONS = [
  '.pptx',
  '.ppt',
  '.pdf',
  '.docx',
  '.doc',
  '.txt',
  '.md',
  '.xlsx',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
] as const;

export const DEFAULT_USER_SETTINGS: UserSettings = {
  highContrast: false,
  fontSize: 'md',
  lineSpacing: 'normal',
  dyslexiaFont: false,
  reduceMotion: false,
  keyboardShortcuts: true,
  timezone: 'UTC',
  aiPrivacyAccepted: false,
  browserDirectAi: false,
};

export const DEFAULT_QUICK_ACTIONS: QuickActionTemplate[] = [
  {
    id: 'summarize',
    labelKey: 'ai.quick.summarize',
    prompt:
      'Summarize this material clearly: (1) a 2-3 sentence overview, (2) key concepts with short definitions, (3) important formulas or examples, (4) connections to other meetings if available, and (5) 3 self-check questions. Cite every source inline.',
  },
  {
    id: 'glossary',
    labelKey: 'ai.quick.glossary',
    prompt:
      'Extract all key terms, definitions, and acronyms from the material in scope as a clean glossary table with inline source citations.',
  },
  {
    id: 'eli5',
    labelKey: 'ai.quick.eli5',
    prompt:
      'Explain the core concepts in this material as if I am completely new to the topic, using simple everyday analogies alongside accurate technical terms and citations.',
  },
  {
    id: 'compare',
    labelKey: 'ai.quick.compare',
    prompt:
      'Explain how the topics in this material connect to or build upon earlier and later meetings in this course, citing specific weeks and slides/pages.',
  },
  {
    id: 'quiz',
    labelKey: 'ai.quick.quiz',
    prompt:
      'Generate 5 multiple-choice questions and 3 short-answer practice questions based strictly on this material, followed by a detailed answer key with slide/page citations.',
  },
  {
    id: 'flashcards',
    labelKey: 'ai.quick.flashcards',
    prompt:
      'Create 8 study flashcards from this material. Format each card clearly as:\nQ: [question]\nA: [concise answer with inline citation]',
  },
  {
    id: 'study_guide',
    labelKey: 'ai.quick.studyGuide',
    prompt:
      'Build a structured exam study guide / cheat sheet covering the scoped weeks, organized by topic, key formulas/rules, common pitfalls, and review checklist with citations.',
  },
  {
    id: 'assignment_extract',
    labelKey: 'ai.quick.extractAssignment',
    prompt:
      'Extract all assignment requirements, deliverables, formatting rules, grading criteria, due dates, and a step-by-step completion checklist from this file with citations.',
  },
  {
    id: 'clean_notes',
    labelKey: 'ai.quick.cleanNotes',
    prompt:
      'Turn the notes and material in scope into a clean, hierarchical Markdown study outline with clear headings, bullet points, and preserved source citations.',
  },
];
