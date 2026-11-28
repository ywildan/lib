import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import type { Course, Meeting, Summary } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest, ApiClientError } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.js';
import { ItemRow } from '../components/ItemRow.js';
import { Icon } from '../components/ui/Icons.js';
import { Modal } from '../components/ui/Modal.js';
import { useToast } from '../components/ui/Toast.js';

const NoteEditor = lazy(() => import('../components/NoteEditor.js'));
const MarkdownView = lazy(() => import('../components/MarkdownView.js'));

export default function MeetingPage({
  courseId,
  meetingNumber,
  onOpenUpload,
  onAskAiSummarize,
  onRetryExtract,
}: {
  courseId: string;
  meetingNumber: number;
  onOpenUpload?: (course: Course, meetings: Meeting[], defaultMeetingNumber: number) => void;
  onAskAiSummarize?: (courseId: string, meetingId: string) => void;
  onRetryExtract?: (itemId: string) => void;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { pushToast } = useToast();

  const [course, setCourse] = useState<Course | null>(null);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);

  const [topic, setTopic] = useState('');
  const [date, setDate] = useState('');
  const [objectivesMd, setObjectivesMd] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  const [newNoteId, setNewNoteId] = useState<string | null>(null);
  const [newAsgOpen, setNewAsgOpen] = useState(false);
  const [asgTitle, setAsgTitle] = useState('');
  const [asgDueAt, setAsgDueAt] = useState('');
  const [asgDesc, setAsgDesc] = useState('');

  const loadData = useCallback(async () => {
    try {
      const crsRes = await apiRequest<{ course: Course; meetings: Meeting[] }>(
        `/api/courses/${courseId}`
      );
      setCourse(crsRes.course);
      setMeetings(crsRes.meetings);
      const found = crsRes.meetings.find((m) => m.number === meetingNumber);
      if (!found) {
        pushToast({ variant: 'error', message: 'Meeting not found' });
        navigate(`/courses/${courseId}`);
        return;
      }
      const mtgDetail = await apiRequest<{
        course: Course;
        meeting: Meeting;
        summary: Summary | null;
      }>(`/api/meetings/${found.id}`);
      setMeeting(mtgDetail.meeting);
      setSummary(mtgDetail.summary);
      setTopic(mtgDetail.meeting.title);
      setDate(mtgDetail.meeting.date || '');
      setObjectivesMd(mtgDetail.meeting.objectivesMd || '');
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Failed to load meeting',
      });
    } finally {
      setLoading(false);
    }
  }, [courseId, meetingNumber, navigate, pushToast]);

  useEffect(() => {
    setLoading(true);
    void loadData();
  }, [loadData]);

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meeting) return;
    setSavingMeta(true);
    try {
      await apiRequest(`/api/meetings/${meeting.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: topic,
          date: date || null,
          objectivesMd,
        }),
      });
      pushToast({ variant: 'success', message: t('note.saved') });
      await loadData();
    } finally {
      setSavingMeta(false);
    }
  };

  const handleCreateNote = async () => {
    if (!meeting) return;
    const res = await apiRequest<{ item: { id: string } }>('/api/items/notes', {
      method: 'POST',
      body: JSON.stringify({
        meetingId: meeting.id,
        title: t('note.newTitle'),
        noteMd: '',
      }),
    });
    setNewNoteId(res.item.id);
    await loadData();
  };

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meeting) return;
    await apiRequest('/api/items/notes', {
      method: 'POST',
      body: JSON.stringify({
        meetingId: meeting.id,
        title: asgTitle,
        type: 'assignment',
        dueAt: asgDueAt ? new Date(asgDueAt).toISOString() : null,
        description: asgDesc,
        noteMd: asgDesc,
      }),
    });
    setAsgTitle('');
    setAsgDueAt('');
    setAsgDesc('');
    setNewAsgOpen(false);
    await loadData();
  };

  const handleSuggestObjectives = async () => {
    if (!meeting) return;
    try {
      const res = await apiRequest<{ summary: Summary }>('/api/ai/summaries', {
        method: 'POST',
        body: JSON.stringify({
          scopeType: 'meeting',
          scopeRef: meeting.id,
          mode: 'objectives',
        }),
      });
      setObjectivesMd(res.summary.textMd);
    } catch (err) {
      pushToast({
        variant: 'error',
        message:
          err instanceof ApiClientError
            ? err.message
            : 'Configure an AI provider in Settings first',
      });
    }
  };

  if (loading || !course || !meeting) {
    return (
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="h-20 rounded-2xl bg-surface border border-border animate-pulse" />
        <div className="h-56 rounded-2xl bg-surface border border-border animate-pulse" />
      </div>
    );
  }

  const courseItemsList = meetings.flatMap((m) =>
    (m.items ?? []).map((it) => ({
      id: it.id,
      title: it.title,
      filename: it.file?.originalName ?? null,
    }))
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-secondary">
        <Link to="/" className="hover:text-accent hover:underline">
          {t('nav.dashboard')}
        </Link>
        <span>›</span>
        <Link
          to={`/courses/${course.id}`}
          className="hover:text-accent hover:underline font-medium"
        >
          {course.name}
        </Link>
        <span>›</span>
        <span className="text-primary font-semibold">
          {meeting.number === 0
            ? t('meeting.general')
            : t('meeting.week', { n: meeting.number })}
        </span>
      </nav>

      {/* Header & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-primary">
          {meeting.number === 0
            ? t('meeting.general')
            : `${t('meeting.week', { n: meeting.number })}${
                meeting.title ? ` — ${meeting.title}` : ''
              }`}
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenUpload && (
            <button
              type="button"
              onClick={() => onOpenUpload(course, meetings, meeting.number)}
              className="min-h-touch px-4 py-2 rounded-xl bg-accent text-accent-fg text-sm font-semibold inline-flex items-center gap-1.5"
            >
              <Icon name="upload" className="w-4 h-4" />
              <span>{t('meeting.uploadFiles')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCreateNote()}
            className="min-h-touch px-3.5 py-2 rounded-xl border border-border bg-surface text-sm font-semibold text-primary inline-flex items-center gap-1.5 hover:bg-subtle"
          >
            <Icon name="note" className="w-4 h-4" />
            <span>{t('meeting.addNote')}</span>
          </button>
          <button
            type="button"
            onClick={() => setNewAsgOpen(true)}
            className="min-h-touch px-3.5 py-2 rounded-xl border border-border bg-surface text-sm font-semibold text-primary inline-flex items-center gap-1.5 hover:bg-subtle"
          >
            <Icon name="assignment" className="w-4 h-4" />
            <span>+ {t('item.type.assignment')}</span>
          </button>
          {onAskAiSummarize && (
            <button
              type="button"
              onClick={() => onAskAiSummarize(course.id, meeting.id)}
              className="min-h-touch px-3.5 py-2 rounded-xl bg-accent-soft text-accent border border-border text-sm font-semibold inline-flex items-center gap-1.5"
            >
              <Icon name="sparkle" className="w-4 h-4" />
              <span>{t('meeting.summarize')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Topic, Date & Learning Objectives (FR-MTG-05) */}
      <form
        onSubmit={handleSaveMeta}
        className="rounded-2xl bg-surface border border-border p-5 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2">
            <label
              htmlFor="mtg-topic"
              className="block text-xs font-semibold uppercase tracking-wider text-secondary mb-1"
            >
              {t('meeting.topic')}
            </label>
            <input
              id="mtg-topic"
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder={t('meeting.topicPlaceholder')}
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="mtg-date"
              className="block text-xs font-semibold uppercase tracking-wider text-secondary mb-1"
            >
              {t('meeting.date')}
            </label>
            <input
              id="mtg-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label
              htmlFor="mtg-objectives"
              className="text-xs font-semibold uppercase tracking-wider text-secondary"
            >
              {t('meeting.objectives')}
            </label>
            <button
              type="button"
              onClick={() => void handleSuggestObjectives()}
              className="text-xs font-semibold text-accent hover:underline inline-flex items-center gap-1"
            >
              <Icon name="sparkle" className="w-3.5 h-3.5" />
              <span>{t('meeting.suggestObjectives')}</span>
            </button>
          </div>
          <textarea
            id="mtg-objectives"
            rows={3}
            value={objectivesMd}
            onChange={(e) => setObjectivesMd(e.target.value)}
            placeholder={t('meeting.objectivesPlaceholder')}
            className="w-full p-3 rounded-lg bg-app border border-border text-primary text-sm"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingMeta}
            className="min-h-[38px] px-4 py-1.5 rounded-lg bg-accent text-accent-fg text-xs font-semibold"
          >
            {savingMeta ? t('common.loading') : t('common.save')}
          </button>
        </div>
      </form>

      {/* Pinned / Cached AI Summary */}
      {summary && (
        <section className="rounded-2xl bg-accent-soft/50 border border-accent/40 p-5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-primary inline-flex items-center gap-1.5">
              <Icon name="sparkle" className="w-4 h-4 text-accent" />
              <span>{t('meeting.pinnedSummary')}</span>
            </h2>
            <span className="text-xs text-muted">
              Generated by {summary.model} · {new Date(summary.updatedAt).toLocaleDateString()}
            </span>
          </div>
          <Suspense fallback={<div className="text-sm">{t('common.loading')}</div>}>
            <MarkdownView markdown={summary.textMd} courseItems={courseItemsList} />
          </Suspense>
        </section>
      )}

      {/* Items List */}
      <section className="space-y-3">
        {meeting.items && meeting.items.length > 0 ? (
          meeting.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              meetings={meetings}
              onChanged={() => void loadData()}
              onRetryExtract={onRetryExtract}
            />
          ))
        ) : (
          <div className="rounded-2xl bg-surface border border-dashed border-border p-8 text-center text-sm text-secondary">
            {t('meeting.emptyPrompt')}
          </div>
        )}
      </section>

      {/* Note Creation Modal */}
      <Modal
        open={Boolean(newNoteId)}
        onClose={() => {
          setNewNoteId(null);
          void loadData();
        }}
        title={t('meeting.addNote')}
        maxWidthClass="max-w-3xl"
      >
        {newNoteId && (
          <Suspense fallback={<div className="p-4 text-sm">{t('common.loading')}</div>}>
            <NoteEditor
              autoFocus
              initialTitle={t('note.newTitle')}
              initialMarkdown=""
              courseItems={courseItemsList}
              onSave={async (nextTitle, nextMd) => {
                await apiRequest(`/api/items/${newNoteId}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ title: nextTitle, noteMd: nextMd }),
                });
              }}
            />
          </Suspense>
        )}
      </Modal>

      {/* Quick Assignment Modal */}
      <Modal
        open={newAsgOpen}
        onClose={() => setNewAsgOpen(false)}
        title={`+ ${t('item.type.assignment')}`}
      >
        <form onSubmit={handleCreateAssignment} className="space-y-3">
          <div>
            <label className="block text-sm font-medium text-primary mb-1">
              {t('upload.colTitle')} *
            </label>
            <input
              type="text"
              required
              value={asgTitle}
              onChange={(e) => setAsgTitle(e.target.value)}
              placeholder="Tugas 1 — ER Diagram"
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-primary mb-1">
              {t('assignment.dueAt')}
            </label>
            <input
              type="datetime-local"
              value={asgDueAt}
              onChange={(e) => setAsgDueAt(e.target.value)}
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-primary mb-1">
              Description / Instructions
            </label>
            <textarea
              rows={3}
              value={asgDesc}
              onChange={(e) => setAsgDesc(e.target.value)}
              className="w-full p-2.5 rounded-lg bg-app border border-border text-primary text-sm"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setNewAsgOpen(false)}
              className="min-h-touch px-4 py-2 rounded-lg border border-border text-sm font-medium"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="min-h-touch px-4 py-2 rounded-lg bg-accent text-accent-fg text-sm font-semibold"
            >
              {t('common.save')}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
