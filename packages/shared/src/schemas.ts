import { z } from 'zod';

export const signupSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  locale: z.enum(['en', 'id']).optional().default('en'),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(200),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email().max(255),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16).max(256),
  password: z.string().min(8).max(200),
});

export const userPreferencesSchema = z.object({
  locale: z.enum(['en', 'id']).optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  settings: z
    .object({
      highContrast: z.boolean().optional(),
      fontSize: z.enum(['sm', 'md', 'lg', 'xl']).optional(),
      lineSpacing: z.enum(['normal', 'relaxed', 'loose']).optional(),
      dyslexiaFont: z.boolean().optional(),
      reduceMotion: z.boolean().optional(),
      keyboardShortcuts: z.boolean().optional(),
      timezone: z.string().max(100).optional(),
      aiPrivacyAccepted: z.boolean().optional(),
      browserDirectAi: z.boolean().optional(),
      customQuickActions: z
        .array(
          z.object({
            id: z.string().min(1).max(64),
            labelKey: z.string().max(128),
            customLabel: z.string().max(128).optional(),
            prompt: z.string().min(1).max(4000),
            icon: z.string().max(64).optional(),
          })
        )
        .optional(),
    })
    .optional(),
});

export const createCourseSchema = z.object({
  name: z.string().trim().min(1).max(160),
  code: z.string().trim().max(40).optional().default(''),
  lecturer: z.string().trim().max(120).optional().default(''),
  semester: z.string().trim().max(60).optional().default(''),
  color: z.string().trim().max(32).optional().default('#4338CA'),
  meetingCount: z.number().int().min(1).max(40).optional().default(16),
  startDate: z.string().trim().nullable().optional().default(null),
});

export const updateCourseSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  code: z.string().trim().max(40).optional(),
  lecturer: z.string().trim().max(120).optional(),
  semester: z.string().trim().max(60).optional(),
  color: z.string().trim().max(32).optional(),
  meetingCount: z.number().int().min(1).max(40).optional(),
  startDate: z.string().trim().nullable().optional(),
  archived: z.boolean().optional(),
});

export const createMeetingSchema = z.object({
  number: z.number().int().min(0).max(99).optional(),
  title: z.string().trim().max(160).optional().default(''),
  date: z.string().trim().nullable().optional().default(null),
  objectivesMd: z.string().max(20000).optional().default(''),
});

export const updateMeetingSchema = z.object({
  number: z.number().int().min(0).max(99).optional(),
  title: z.string().trim().max(160).optional(),
  date: z.string().trim().nullable().optional(),
  objectivesMd: z.string().max(20000).optional(),
});

export const reorderMeetingsSchema = z.object({
  meetingIds: z.array(z.string().min(1)).min(1),
});

export const itemTypeSchema = z.enum(['material', 'assignment', 'note', 'other']);
export const assignmentStatusSchema = z.enum(['todo', 'in_progress', 'submitted', 'graded']);

export const createNoteItemSchema = z.object({
  meetingId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  noteMd: z.string().max(200000).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
  type: itemTypeSchema.optional().default('note'),
  dueAt: z.string().nullable().optional().default(null),
  status: assignmentStatusSchema.optional().default('todo'),
  description: z.string().max(5000).optional().default(''),
});

export const updateItemSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  type: itemTypeSchema.optional(),
  meetingId: z.string().min(1).optional(),
  description: z.string().max(5000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  status: assignmentStatusSchema.optional(),
  dueAt: z.string().nullable().optional(),
  score: z.string().max(40).nullable().optional(),
  submissionNote: z.string().max(2000).nullable().optional(),
  receivedAt: z.string().nullable().optional(),
  reviewed: z.boolean().optional(),
  noAi: z.boolean().optional(),
  noteMd: z.string().max(200000).nullable().optional(),
});

export const moveOrCopyItemSchema = z.object({
  targetMeetingId: z.string().min(1),
});

export const bulkItemsSchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1).max(100),
  action: z.enum(['move', 'copy', 'delete', 'retag', 'mark_reviewed']),
  targetMeetingId: z.string().min(1).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).optional(),
  reviewed: z.boolean().optional(),
});

export const uploadSuggestSchema = z.object({
  courseId: z.string().min(1),
  defaultMeetingNumber: z.number().int().min(0).max(99).nullable().optional(),
  files: z
    .array(
      z.object({
        filename: z.string().min(1).max(300),
        size: z.number().int().nonnegative().optional(),
        sha256: z.string().max(128).optional(),
      })
    )
    .min(1)
    .max(100),
});

export const aiProfileInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  baseUrl: z.string().trim().min(1).max(500),
  apiKey: z.string().max(500).optional(),
  clearApiKey: z.boolean().optional(),
  chatModel: z.string().trim().min(1).max(160),
  embedModel: z.string().trim().max(160).optional().default(''),
  params: z
    .object({
      temperature: z.number().min(0).max(2).default(0.3),
      maxOutputTokens: z.number().int().min(64).max(32768).default(2048),
      contextWindow: z.number().int().min(1024).max(2000000).default(32768),
      timeoutMs: z.number().int().min(2000).max(180000).default(120000),
      browserDirect: z.boolean().optional(),
    })
    .optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
  supportsTools: z.enum(['auto', 'enabled', 'disabled']).optional().default('auto'),
  browserDirect: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const contextScopeSchema = z.object({
  type: z.enum(['file', 'meeting', 'selected_meetings', 'course', 'all_courses']),
  courseId: z.string().optional(),
  meetingIds: z.array(z.string()).optional(),
  meetingNumbers: z.array(z.number().int().min(0).max(99)).optional(),
  itemIds: z.array(z.string()).optional(),
  excludeItemIds: z.array(z.string()).optional(),
});

export const aiCitationValidationSchema = z.object({
  scope: contextScopeSchema,
  content: z.string().max(200000),
});

export const aiChatRequestSchema = z.object({
  threadId: z.string().optional(),
  profileId: z.string().optional(),
  message: z.string().trim().min(1).max(20000),
  scope: contextScopeSchema,
  options: z
    .object({
      length: z.enum(['brief', 'standard', 'detailed']).optional().default('standard'),
      level: z.enum(['simple', 'normal', 'advanced']).optional().default('normal'),
      lang: z.enum(['ui', 'match_question', 'en', 'id']).optional().default('match_question'),
      uiLocale: z.enum(['en', 'id']).optional().default('en'),
    })
    .optional(),
  regenerateFromMessageId: z.string().optional(),
  continueMessageId: z.string().optional(),
});
