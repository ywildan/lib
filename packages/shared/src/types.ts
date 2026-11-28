export type Locale = 'en' | 'id';
export type ThemeMode = 'light' | 'dark' | 'system';
export type FontSizeScale = 'sm' | 'md' | 'lg' | 'xl';
export type LineSpacingScale = 'normal' | 'relaxed' | 'loose';

export interface QuickActionTemplate {
  id: string;
  labelKey: string;
  customLabel?: string;
  prompt: string;
  icon?: string;
}

export interface UserSettings {
  highContrast: boolean;
  fontSize: FontSizeScale;
  lineSpacing: LineSpacingScale;
  dyslexiaFont: boolean;
  reduceMotion: boolean;
  keyboardShortcuts: boolean;
  timezone: string;
  aiPrivacyAccepted: boolean;
  browserDirectAi: boolean;
  customQuickActions?: QuickActionTemplate[];
}

export interface User {
  id: string;
  email: string;
  locale: Locale;
  theme: ThemeMode;
  settings: UserSettings;
  createdAt: string;
  updatedAt: string;
}

export interface AuthConfig {
  authMode: 'standard' | 'none';
  smtpEnabled: boolean;
  oauthGoogleEnabled: boolean;
  maxUploadMb: number;
  userQuotaMb: number;
  allowPrivateAiUrls: boolean;
}

export type ItemType = 'material' | 'assignment' | 'note' | 'other';
export type AssignmentStatus = 'todo' | 'in_progress' | 'submitted' | 'graded';
export type ProcessingStatus = 'pending' | 'processing' | 'ready' | 'failed';

export interface Course {
  id: string;
  userId: string;
  name: string;
  code: string;
  lecturer: string;
  semester: string;
  color: string;
  startDate: string | null;
  meetingCount: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  // Computed dashboard fields (FR-CRS-04)
  currentMeetingNumber?: number | null;
  nextDeadline?: {
    id: string;
    title: string;
    dueAt: string;
    meetingNumber: number;
    status: AssignmentStatus;
  } | null;
  lastUpload?: {
    id: string;
    title: string;
    createdAt: string;
    meetingNumber: number;
  } | null;
  itemCount?: number;
  storageBytes?: number;
}

export interface MeetingItemCounts {
  material: number;
  assignment: number;
  note: number;
  other: number;
  total: number;
}

export interface Meeting {
  id: string;
  courseId: string;
  number: number;
  title: string;
  date: string | null;
  objectivesMd: string;
  summaryId: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  // Computed fields
  isCurrentWeek?: boolean;
  itemCounts?: MeetingItemCounts;
  nextDeadlineAt?: string | null;
  overdueCount?: number;
  items?: Item[];
}

export interface FileSlideOutline {
  pageNo: number;
  title: string;
  bullets: string[];
  notes?: string;
  rawText: string;
}

export interface FileRecord {
  id: string;
  userId: string;
  storageKey: string;
  originalName: string;
  mime: string;
  ext: string;
  size: number;
  sha256: string;
  pageCount: number;
  previewKey: string | null;
  previewStatus: ProcessingStatus;
  extractStatus: ProcessingStatus;
  extractError: string | null;
  outlineJson: FileSlideOutline[] | null;
  htmlContent?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface Item {
  id: string;
  meetingId: string;
  courseId: string;
  type: ItemType;
  title: string;
  description: string;
  tags: string[];
  status: AssignmentStatus;
  dueAt: string | null;
  score: string | null;
  submissionNote: string | null;
  receivedAt: string | null;
  reviewed: boolean;
  noAi: boolean;
  fileId: string | null;
  noteMd: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // Joined fields
  file?: FileRecord | null;
  meetingNumber?: number;
  meetingTitle?: string;
  courseName?: string;
  courseCode?: string;
  courseColor?: string;
}

export interface Chunk {
  id: string;
  itemId: string;
  meetingId: string;
  courseId: string;
  pageNo: number;
  heading: string;
  text: string;
  tokenCount: number;
  contentHash: string;
}

export interface Summary {
  id: string;
  userId: string;
  scopeType: 'item' | 'meeting' | 'range';
  scopeRef: string;
  textMd: string;
  model: string;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiProfileParams {
  temperature: number;
  maxOutputTokens: number;
  contextWindow: number;
  timeoutMs: number;
  browserDirect?: boolean;
}

export type ToolSupportSetting = 'auto' | 'enabled' | 'disabled';

export interface AiProfile {
  id: string;
  userId: string;
  name: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  chatModel: string;
  embedModel: string;
  params: AiProfileParams;
  customHeaderKeys: string[];
  supportsTools: ToolSupportSetting;
  browserDirect?: boolean;
  hints?: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ContextScopeType =
  | 'file'
  | 'meeting'
  | 'selected_meetings'
  | 'course'
  | 'all_courses';

export interface ContextScope {
  type: ContextScopeType;
  courseId?: string;
  meetingIds?: string[];
  meetingNumbers?: number[];
  itemIds?: string[];
  excludeItemIds?: string[];
}

export interface Citation {
  id: string;
  raw: string;
  courseId: string;
  meetingId: string;
  meetingNumber: number;
  itemId: string;
  itemTitle: string;
  filename: string;
  pageNo: number;
  pageKind: 'Slide' | 'Page';
  valid: boolean;
  sourceRemoved?: boolean;
}

export interface ToolCallTrace {
  id: string;
  name: string;
  args: Record<string, unknown>;
  resultSummary?: string;
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimatedPromptTokens?: number;
}

export interface ChatThread {
  id: string;
  userId: string;
  courseId: string | null;
  meetingId: string | null;
  title: string;
  scope: ContextScope;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  role: 'user' | 'assistant' | 'system';
  contentMd: string;
  citations: Citation[];
  toolCalls: ToolCallTrace[];
  usage: TokenUsage | null;
  model: string | null;
  incomplete?: boolean;
  createdAt: string;
}

export interface SearchResult {
  chunkId: string;
  itemId: string;
  itemTitle: string;
  itemType: ItemType;
  tags: string[];
  courseId: string;
  courseName: string;
  courseCode: string;
  courseColor: string;
  meetingId: string;
  meetingNumber: number;
  meetingTitle: string;
  pageNo: number;
  heading: string;
  snippetHtml: string;
  filename: string | null;
  createdAt: string;
  score: number;
}

export interface UploadSuggestion {
  filename: string;
  suggestedTitle: string;
  meetingNumber: number | null;
  type: ItemType;
  duplicateItemId?: string | null;
  duplicateItemTitle?: string | null;
  tooLarge?: boolean;
  unsupportedType?: boolean;
}

export interface ApiErrorShape {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
