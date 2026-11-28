import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import type { Course, Meeting } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest, ApiClientError } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.js';
import { CourseFormModal } from '../components/CourseFormModal.js';
import { ItemRow } from '../components/ItemRow.js';
import { Icon } from '../components/ui/Icons.js';
import { Modal } from '../components/ui/Modal.js';
import { useToast } from '../components/ui/Toast.js';

const NoteEditor = lazy(() => import('../components/NoteEditor.js'));

export default function CoursePage({
  courseId,
  onOpenUpload,
  onRetryExtract,
  onCourseChanged,
}: {
  courseId: string;
  onOpenUpload?: (course: Course, meetings: Meeting[], defaultMeetingNumber: number | null) => void;
  onRetryExtract?: (itemId: string) => void;
  onCourseChanged?: () => void;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { pushToast } = useToast();

  const [course, setCourse] = useState<Course | null>(null);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [topicMap, setTopicMap] = useState<Record<string, string[]>>({});
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<'timeline' | 'topicMap'>('timeline');
  const [topicFilter, setTopicFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const [editCourseOpen, setEditCourseOpen] = useState(false);
  const [noteModalMtg, setNoteModalMtg] = useState<Meeting | null>(null);
  const [createdNoteId, setCreatedNoteId] = useState<string | null>(null);

  // Bulk selection
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [bulkMoveTarget, setBulkMoveTarget] = useState('');

  const loadCourse = useCallback(async () => {
    try {
      const res = await apiRequest<{
        course: Course;
        meetings: Meeting[];
        topicMap: Record<string, string[]>;
      }>(`/api/courses/${courseId}`);
      setCourse(res.course);
      setMeetings(res.meetings);
      setTopicMap(res.topicMap);
      setExpandedIds((prev) => {
        if (prev.size > 0) return prev;
        const initial = new Set<string>();
        for (const m of res.meetings) {
          if (m.isCurrentWeek || (m.itemCounts && m.itemCounts.total > 0 && initial.size < 3)) {
            initial.add(m.id);
          }
        }
        return initial;
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Could not load course',
      });
    } finally {
      setLoading(false);
    }
  }, [courseId, pushToast]);

  useEffect(() => {
    setLoading(true);
    setExpandedIds(new Set());
    void loadCourse();
  }, [loadCourse]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleReorder = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= meetings.length) return;
    const nextOrder = [...meetings];
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(targetIdx, 0, moved);
    setMeetings(nextOrder);
    await apiRequest(`/api/courses/${courseId}/meetings/reorder`, {
      method: 'POST',
      body: JSON.stringify({ meetingIds: nextOrder.map((m) => m.id) }),
    });
  };

  const handleAddMeeting = async () => {
    await apiRequest(`/api/courses/${courseId}/meetings`, {
      method: 'POST',
      body: JSON.stringify({ title: '' }),
    });
    await loadCourse();
  };

  const handleOpenNewNote = async (mtg: Meeting) => {
    const res = await apiRequest<{ item: { id: string } }>('/api/items/notes', {
      method: 'POST',
      body: JSON.stringify({
        meetingId: mtg.id,
        title: t('note.newTitle'),
        noteMd: '',
      }),
    });
    setCreatedNoteId(res.item.id);
    setNoteModalMtg(mtg);
    await loadCourse();
  };

  const toggleSelectItem = (itemId: string) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const executeBulkAction = async (
    action: 'move' | 'delete' | 'mark_reviewed',
    targetMeetingId?: string
  ) => {
    const ids = [...selectedItemIds];
    if (ids.length === 0) return;
    await apiRequest('/api/items/bulk', {
      method: 'POST',
      body: JSON.stringify({
        itemIds: ids,
        action,
        targetMeetingId,
        reviewed: true,
      }),
    });
    setSelectedItemIds(new Set());
    await loadCourse();
  };

  const handleArchiveToggle = async () => {
    if (!course) return;
    await apiRequest(`/api/courses/${course.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ archived: !course.archived }),
    });
    await loadCourse();
    onCourseChanged?.();
  };

  const handleDeleteCourse = async () => {
    if (!course) return;
    if (!window.confirm(t('course.deleteConfirm'))) return;
    await apiRequest(`/api/courses/${course.id}`, { method: 'DELETE' });
    onCourseChanged?.();
    navigate('/');
  };

  if (loading || !course) {
    return (
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="h-24 rounded-2xl bg-surface border border-border animate-pulse" />
        <div className="h-64 rounded-2xl bg-surface border border-border animate-pulse" />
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

  const filteredTopicMeetings = meetings.filter((m) => {
    if (!topicFilter.trim()) return true;
    const q = topicFilter.toLowerCase();
    const headings = topicMap[m.id] ?? [];
    const itemTitles = (m.items ?? []).map((i) => i.title.toLowerCase());
    return (
      m.title.toLowerCase().includes(q) ||
      m.objectivesMd.toLowerCase().includes(q) ||
      headings.some((h) => h.toLowerCase().includes(q)) ||
      itemTitles.some((it) => it.includes(q))
    );
  });

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Course Header */}
      <div className="rounded-2xl bg-surface border border-border p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-secondary">
            <span
              className="w-3 h-3 rounded-full"
              style={{ backgroundColor: course.color }}
              aria-hidden="true"
            />
            <span>{[course.code, course.semester].filter(Boolean).join(' · ')}</span>
            {course.archived && (
              <span className="px-2 py-0.5 rounded bg-subtle text-muted">
                {t('course.archivedBadge')}
              </span>
            )}
          </div>
          <h1 className="text-2xl font-bold text-primary">{course.name}</h1>
          {course.lecturer && (
            <p className="text-sm text-secondary">{course.lecturer}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenUpload && (
            <button
              type="button"
              onClick={() => onOpenUpload(course, meetings, null)}
              className="min-h-touch px-4 py-2 rounded-xl bg-accent text-accent-fg text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-accent-hover"
            >
              <Icon name="upload" className="w-4 h-4" />
              <span>{t('meeting.uploadFiles')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditCourseOpen(true)}
            className="min-h-touch px-3 py-2 rounded-xl border border-border bg-app text-xs font-semibold text-primary hover:bg-subtle"
          >
            {t('course.edit')}
          </button>
          <button
            type="button"
            onClick={() => void handleArchiveToggle()}
            className="min-h-touch px-3 py-2 rounded-xl border border-border bg-app text-xs font-semibold text-secondary hover:bg-subtle"
          >
            {course.archived ? t('course.unarchive') : t('course.archive')}
          </button>
          <button
            type="button"
            onClick={() => void handleDeleteCourse()}
            className="min-h-touch px-3 py-2 rounded-xl border border-border bg-app text-xs font-semibold text-danger hover:bg-danger-soft"
          >
            {t('course.delete')}
          </button>
        </div>
      </div>

      {/* Bulk Selection Bar */}
      {selectedItemIds.size > 0 && (
        <div className="sticky top-16 z-20 rounded-xl bg-elevated border border-accent shadow-md p-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-semibold text-primary">
            {t('item.bulkSelected', { count: selectedItemIds.size })}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Target meeting for bulk move"
              value={bulkMoveTarget}
              onChange={(e) => setBulkMoveTarget(e.target.value)}
              className="min-h-[38px] px-2.5 py-1 rounded-lg bg-surface border border-border text-xs"
            >
              <option value="">{t('item.move')}</option>
              {meetings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.number === 0 ? t('meeting.general') : t('meeting.week', { n: m.number })}
                </option>
              ))}
            </select>
            {bulkMoveTarget && (
              <button
                type="button"
                onClick={() => void executeBulkAction('move', bulkMoveTarget)}
                className="min-h-[38px] px-3 py-1 rounded-lg bg-accent text-accent-fg text-xs font-semibold"
              >
                {t('common.confirm')}
              </button>
            )}
            <button
              type="button"
              onClick={() => void executeBulkAction('mark_reviewed')}
              className="min-h-[38px] px-3 py-1 rounded-lg border border-border bg-surface text-xs font-semibold"
            >
              {t('item.reviewed')}
            </button>
            <button
              type="button"
              onClick={() => void executeBulkAction('delete')}
              className="min-h-[38px] px-3 py-1 rounded-lg bg-danger text-white text-xs font-semibold"
            >
              {t('item.delete')}
            </button>
          </div>
        </div>
      )}

      {/* View Switcher Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={tab === 'timeline'}
            onClick={() => setTab('timeline')}
            className={`min-h-touch px-3.5 py-2 rounded-lg text-sm font-semibold ${
              tab === 'timeline'
                ? 'bg-accent text-accent-fg'
                : 'text-secondary hover:bg-subtle'
            }`}
          >
            {t('course.timelineTab')}
          </button>
          <button
            type="button"
            aria-pressed={tab === 'topicMap'}
            onClick={() => setTab('topicMap')}
            className={`min-h-touch px-3.5 py-2 rounded-lg text-sm font-semibold ${
              tab === 'topicMap'
                ? 'bg-accent text-accent-fg'
                : 'text-secondary hover:bg-subtle'
            }`}
          >
            {t('course.topicMapTab')}
          </button>
        </div>

        <button
          type="button"
          onClick={() => void handleAddMeeting()}
          className="min-h-touch px-3 py-1.5 rounded-lg border border-border bg-surface text-xs font-semibold text-primary inline-flex items-center gap-1 hover:bg-subtle"
        >
          <Icon name="plus" className="w-4 h-4" />
          <span>{t('course.addMeeting')}</span>
        </button>
      </div>

      {tab === 'topicMap' ? (
        <div className="space-y-4">
          <input
            type="search"
            value={topicFilter}
            onChange={(e) => setTopicFilter(e.target.value)}
            placeholder={t('course.topicMapPlaceholder')}
            aria-label={t('course.topicMapTab')}
            className="w-full min-h-touch px-4 py-2.5 rounded-xl bg-surface border border-border text-primary text-sm"
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredTopicMeetings.map((m) => {
              const headings = topicMap[m.id] ?? [];
              return (
                <Link
                  key={m.id}
                  to={`/courses/${course.id}/m/${m.number}`}
                  className="p-4 rounded-xl bg-surface border border-border hover:border-accent space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase text-accent">
                      {m.number === 0
                        ? t('meeting.general')
                        : t('meeting.week', { n: m.number })}
                    </span>
                    {m.date && <span className="text-xs text-muted">{m.date}</span>}
                  </div>
                  <h2 className="font-bold text-base text-primary">
                    {m.title || t('meeting.emptyBadge')}
                  </h2>
                  {headings.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {headings.slice(0, 6).map((h) => (
                        <span
                          key={h}
                          className="px-2 py-0.5 rounded bg-subtle text-xs text-secondary truncate max-w-[220px]"
                        >
                          {h}
                        </span>
                      ))}
                    </div>
                  )}
                </Link>
              );
            })}
          </div>
        </div>
      ) : (
        /* Weekly Timeline Accordion List (FR-MTG-01..04) */
        <div className="space-y-3">
          {meetings.map((m, idx) => {
            const isExpanded = expandedIds.has(m.id);
            const isEmpty = (m.itemCounts?.total ?? 0) === 0;
            const panelId = `meeting-panel-${m.id}`;

            return (
              <section
                key={m.id}
                className={`rounded-2xl border transition-colors ${
                  m.isCurrentWeek
                    ? 'bg-surface border-accent shadow-sm'
                    : isEmpty
                      ? 'bg-surface/75 border-dashed border-border'
                      : 'bg-surface border-border'
                }`}
              >
                <div className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={panelId}
                    onClick={() => toggleExpand(m.id)}
                    className="flex-1 min-w-[200px] text-left flex items-center gap-3 min-h-[40px]"
                  >
                    <Icon
                      name={isExpanded ? 'chevronDown' : 'chevronRight'}
                      className="w-5 h-5 text-secondary shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm text-primary">
                          {m.number === 0
                            ? t('meeting.general')
                            : t('meeting.week', { n: m.number })}
                        </span>
                        {m.title && m.number !== 0 && (
                          <span className="text-sm font-medium text-secondary truncate">
                            — {m.title}
                          </span>
                        )}
                        {m.isCurrentWeek && (
                          <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-accent text-accent-fg">
                            {t('meeting.currentBadge')}
                          </span>
                        )}
                        {isEmpty && m.number > 0 && (
                          <span className="px-2 py-0.5 rounded text-xs font-medium bg-subtle text-muted">
                            {t('meeting.emptyBadge')}
                          </span>
                        )}
                      </div>
                      {m.date && (
                        <div className="text-xs text-muted mt-0.5">{m.date}</div>
                      )}
                    </div>
                  </button>

                  {/* Counts, Deadline Badge & Quick Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    {m.itemCounts && m.itemCounts.total > 0 && (
                      <div className="flex items-center gap-1.5 text-xs text-secondary">
                        {m.itemCounts.material > 0 && (
                          <span className="px-2 py-0.5 rounded bg-subtle">
                            {m.itemCounts.material} {t('item.type.material')}
                          </span>
                        )}
                        {m.itemCounts.assignment > 0 && (
                          <span className="px-2 py-0.5 rounded bg-warning-soft text-warning font-semibold inline-flex items-center gap-1">
                            <Icon name="assignment" className="w-3.5 h-3.5" />
                            {m.itemCounts.assignment} {t('item.type.assignment')}
                          </span>
                        )}
                        {m.itemCounts.note > 0 && (
                          <span className="px-2 py-0.5 rounded bg-subtle">
                            {m.itemCounts.note} {t('item.type.note')}
                          </span>
                        )}
                      </div>
                    )}

                    {(m.overdueCount ?? 0) > 0 && (
                      <span className="px-2 py-0.5 rounded bg-danger-soft text-danger border border-danger text-xs font-bold inline-flex items-center gap-1">
                        <Icon name="alert" className="w-3.5 h-3.5" />
                        {t('deadlines.overdue')}
                      </span>
                    )}

                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void handleReorder(idx, -1)}
                        aria-label={`${t('meeting.moveUp')}: ${m.number}`}
                        title={t('meeting.moveUp')}
                        className="p-1.5 rounded text-muted hover:bg-subtle disabled:opacity-30"
                      >
                        <Icon name="arrowUp" className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === meetings.length - 1}
                        onClick={() => void handleReorder(idx, 1)}
                        aria-label={`${t('meeting.moveDown')}: ${m.number}`}
                        title={t('meeting.moveDown')}
                        className="p-1.5 rounded text-muted hover:bg-subtle disabled:opacity-30"
                      >
                        <Icon name="arrowDown" className="w-4 h-4" />
                      </button>
                    </div>

                    <Link
                      to={`/courses/${course.id}/m/${m.number}`}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold text-primary hover:bg-subtle inline-flex items-center"
                    >
                      {t('meeting.openPage')}
                    </Link>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    id={panelId}
                    className="px-4 pb-4 pt-2 border-t border-border space-y-3"
                  >
                    {m.items && m.items.length > 0 ? (
                      <div className="space-y-2">
                        {m.items.map((item) => (
                          <ItemRow
                            key={item.id}
                            item={item}
                            meetings={meetings}
                            selected={selectedItemIds.has(item.id)}
                            onToggleSelect={toggleSelectItem}
                            onChanged={() => void loadCourse()}
                            onRetryExtract={onRetryExtract}
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-secondary py-2">
                        {t('meeting.emptyPrompt')}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {onOpenUpload && (
                        <button
                          type="button"
                          onClick={() => onOpenUpload(course, meetings, m.number)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-accent-soft text-accent text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-accent hover:text-accent-fg"
                        >
                          <Icon name="upload" className="w-4 h-4" />
                          <span>{t('meeting.uploadFiles')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleOpenNewNote(m)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold text-primary inline-flex items-center gap-1.5 hover:bg-subtle"
                      >
                        <Icon name="note" className="w-4 h-4" />
                        <span>{t('meeting.addNote')}</span>
                      </button>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      <CourseFormModal
        open={editCourseOpen}
        onClose={() => setEditCourseOpen(false)}
        initialCourse={course}
        onSaved={() => {
          void loadCourse();
          onCourseChanged?.();
        }}
      />

      {/* Quick Inline Note Editor Modal */}
      <Modal
        open={Boolean(noteModalMtg && createdNoteId)}
        onClose={() => {
          setNoteModalMtg(null);
          setCreatedNoteId(null);
          void loadCourse();
        }}
        title={t('meeting.addNote')}
        maxWidthClass="max-w-3xl"
      >
        {createdNoteId && (
          <Suspense fallback={<div className="p-4 text-sm">{t('common.loading')}</div>}>
            <NoteEditor
              autoFocus
              initialTitle={t('note.newTitle')}
              initialMarkdown=""
              courseItems={courseItemsList}
              onSave={async (nextTitle, nextMd) => {
                await apiRequest(`/api/items/${createdNoteId}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ title: nextTitle, noteMd: nextMd }),
                });
              }}
            />
          </Suspense>
        )}
      </Modal>
    </div>
  );
}
