import React, { useState } from 'react';
import type { AssignmentStatus, Item, ItemType, Meeting } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest, ApiClientError } from '../lib/api.js';
import { Link } from '../lib/router.js';
import { Icon } from './ui/Icons.js';
import { Modal } from './ui/Modal.js';
import { useToast } from './ui/Toast.js';

export function ItemRow({
  item,
  meetings = [],
  selected,
  onToggleSelect,
  onChanged,
  onRetryExtract,
}: {
  item: Item;
  meetings?: Meeting[];
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  onChanged: () => void;
  onRetryExtract?: (itemId: string) => void;
}) {
  const { t } = useI18n();
  const { pushToast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [moveMode, setMoveMode] = useState<'move' | 'copy' | null>(null);
  const [targetMeetingId, setTargetMeetingId] = useState(item.meetingId);

  // Edit form fields
  const [title, setTitle] = useState(item.title);
  const [type, setType] = useState<ItemType>(item.type);
  const [description, setDescription] = useState(item.description);
  const [tagsStr, setTagsStr] = useState(item.tags.join(', '));
  const [dueAt, setDueAt] = useState(item.dueAt ? item.dueAt.slice(0, 16) : '');
  const [status, setStatus] = useState<AssignmentStatus>(item.status);
  const [score, setScore] = useState(item.score || '');
  const [submissionNote, setSubmissionNote] = useState(item.submissionNote || '');
  const [noAi, setNoAi] = useState(item.noAi);

  const toggleReviewed = async () => {
    await apiRequest(`/api/items/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ reviewed: !item.reviewed }),
    });
    onChanged();
  };

  const handleDelete = async () => {
    try {
      await apiRequest(`/api/items/${item.id}`, { method: 'DELETE' });
      onChanged();
      pushToast({
        message: t('item.deletedToast', { title: item.title }),
        actionLabel: t('item.undo'),
        durationMs: 10_000,
        onAction: () => {
          void apiRequest(`/api/items/${item.id}/restore`, { method: 'POST' }).then(() =>
            onChanged()
          );
        },
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Delete failed',
      });
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const tags = tagsStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await apiRequest(`/api/items/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title,
          type,
          description,
          tags,
          dueAt: dueAt ? new Date(dueAt).toISOString() : null,
          status,
          score: score || null,
          submissionNote: submissionNote || null,
          noAi,
        }),
      });
      setEditOpen(false);
      onChanged();
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Update failed',
      });
    }
  };

  const handleMoveOrCopy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveMode) return;
    try {
      await apiRequest(`/api/items/${item.id}/${moveMode}`, {
        method: 'POST',
        body: JSON.stringify({ targetMeetingId }),
      });
      setMoveMode(null);
      onChanged();
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Operation failed',
      });
    }
  };

  const extractStatus = item.file?.extractStatus;
  const isOverdue =
    item.type === 'assignment' &&
    item.dueAt &&
    item.status !== 'submitted' &&
    item.status !== 'graded' &&
    new Date(item.dueAt).getTime() < Date.now();

  const iconName =
    item.type === 'assignment'
      ? 'assignment'
      : item.type === 'note'
        ? 'note'
        : 'file';

  return (
    <>
      <div className="group flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-3 rounded-xl bg-app border border-border hover:border-border-strong">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          {onToggleSelect && (
            <input
              type="checkbox"
              checked={Boolean(selected)}
              onChange={() => onToggleSelect(item.id)}
              aria-label={`Select ${item.title}`}
              className="w-4 h-4 accent-accent rounded shrink-0"
            />
          )}

          <button
            type="button"
            onClick={() => void toggleReviewed()}
            aria-pressed={item.reviewed}
            aria-label={`${t('item.reviewed')}: ${item.title}`}
            title={t('item.reviewed')}
            className={`w-6 h-6 rounded-full border flex items-center justify-center shrink-0 ${
              item.reviewed
                ? 'bg-success text-white border-success'
                : 'border-border-strong text-transparent hover:border-accent'
            }`}
          >
            <Icon name="check" className="w-3.5 h-3.5" />
          </button>

          <Icon name={iconName} className="w-5 h-5 text-accent shrink-0" />

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to={`/items/${item.id}`}
                className="font-semibold text-sm text-primary hover:text-accent hover:underline truncate"
              >
                {item.title}
              </Link>

              <span className="px-2 py-0.5 rounded text-xs font-medium bg-subtle text-secondary border border-border">
                {t(`item.type.${item.type}`)}
              </span>

              {extractStatus && extractStatus !== 'ready' && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold border ${
                    extractStatus === 'failed'
                      ? 'bg-danger-soft text-danger border-danger'
                      : 'bg-warning-soft text-warning border-warning'
                  }`}
                >
                  <Icon
                    name={extractStatus === 'failed' ? 'alert' : 'clock'}
                    className="w-3.5 h-3.5"
                  />
                  {extractStatus === 'failed'
                    ? t('item.status.failed')
                    : t('item.status.processing')}
                  {extractStatus === 'failed' && onRetryExtract && (
                    <button
                      type="button"
                      onClick={() => onRetryExtract(item.id)}
                      className="ml-1 underline font-bold"
                    >
                      {t('item.retry')}
                    </button>
                  )}
                </span>
              )}

              {item.noAi && (
                <span className="px-2 py-0.5 rounded text-xs font-medium bg-subtle text-muted border border-border">
                  {t('item.noAi')}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-secondary">
              {item.file && (
                <span>
                  {item.file.originalName} · {Math.max(1, Math.round(item.file.size / 1024))} KB
                  {item.file.pageCount > 1 ? ` · ${item.file.pageCount}p` : ''}
                </span>
              )}
              {item.type === 'assignment' && item.dueAt && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-medium ${
                    isOverdue
                      ? 'bg-danger-soft text-danger border border-danger'
                      : 'bg-warning-soft text-warning border border-warning'
                  }`}
                >
                  <Icon name={isOverdue ? 'alert' : 'clock'} className="w-3.5 h-3.5" />
                  <span>{new Date(item.dueAt).toLocaleString()}</span>
                </span>
              )}
              {item.tags.map((tag) => (
                <span key={tag} className="px-1.5 py-0.5 rounded bg-subtle text-muted">
                  #{tag}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {item.type === 'assignment' && (
            <select
              aria-label={`${t('assignment.status')}: ${item.title}`}
              value={item.status}
              onChange={(e) =>
                void apiRequest(`/api/items/${item.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ status: e.target.value }),
                }).then(() => onChanged())
              }
              className="px-2 py-1 rounded-lg bg-surface border border-border text-xs font-medium text-primary min-h-[36px]"
            >
              <option value="todo">{t('assignment.status.todo')}</option>
              <option value="in_progress">{t('assignment.status.in_progress')}</option>
              <option value="submitted">{t('assignment.status.submitted')}</option>
              <option value="graded">{t('assignment.status.graded')}</option>
            </select>
          )}

          {item.file && (
            <a
              href={`/api/files/${item.file.id}/download`}
              aria-label={`${t('item.download')}: ${item.title}`}
              title={t('item.download')}
              className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-secondary hover:bg-subtle"
            >
              <Icon name="download" className="w-4 h-4" />
            </a>
          )}

          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-secondary hover:bg-subtle min-h-[38px]"
          >
            {t('common.edit')}
          </button>

          {meetings.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setTargetMeetingId(item.meetingId);
                setMoveMode('move');
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-secondary hover:bg-subtle min-h-[38px]"
            >
              {t('item.move')}
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleDelete()}
            aria-label={`${t('item.delete')}: ${item.title}`}
            title={t('item.delete')}
            className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-danger hover:bg-danger-soft"
          >
            <Icon name="trash" className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Edit Metadata Modal */}
      <Modal open={editOpen} onClose={() => setEditOpen(false)} title={t('common.edit')}>
        <form onSubmit={handleSaveEdit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-secondary mb-1">
              {t('upload.colTitle')}
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-secondary mb-1">
                {t('upload.colType')}
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as ItemType)}
                className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
              >
                <option value="material">{t('item.type.material')}</option>
                <option value="assignment">{t('item.type.assignment')}</option>
                <option value="note">{t('item.type.note')}</option>
                <option value="other">{t('item.type.other')}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-secondary mb-1">
                Tags (comma-separated)
              </label>
              <input
                type="text"
                value={tagsStr}
                onChange={(e) => setTagsStr(e.target.value)}
                placeholder="exam, database, erd"
                className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
              />
            </div>
          </div>

          {type === 'assignment' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border">
              <div>
                <label className="block text-xs font-semibold text-secondary mb-1">
                  {t('assignment.dueAt')}
                </label>
                <input
                  type="datetime-local"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                  className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-secondary mb-1">
                  {t('assignment.score')}
                </label>
                <input
                  type="text"
                  value={score}
                  onChange={(e) => setScore(e.target.value)}
                  placeholder="95/100"
                  className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-secondary mb-1">
                  {t('assignment.submissionNote')}
                </label>
                <input
                  type="text"
                  value={submissionNote}
                  onChange={(e) => setSubmissionNote(e.target.value)}
                  placeholder="https://lms.campus.ac.id/submission/..."
                  className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary text-sm"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-secondary mb-1">
              Description / Notes
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full p-2.5 rounded-lg bg-app border border-border text-primary text-sm"
            />
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={noAi}
              onChange={(e) => setNoAi(e.target.checked)}
              className="w-4 h-4 accent-accent rounded"
            />
            <span className="text-sm text-primary">{t('item.noAi')}</span>
          </label>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <button
              type="button"
              onClick={() => setEditOpen(false)}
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

      {/* Move / Copy Modal */}
      <Modal
        open={moveMode !== null}
        onClose={() => setMoveMode(null)}
        title={moveMode === 'copy' ? t('item.copy') : t('item.move')}
      >
        <form onSubmit={handleMoveOrCopy} className="space-y-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMoveMode('move')}
              className={`flex-1 min-h-touch rounded-lg border text-sm font-semibold ${
                moveMode === 'move' ? 'bg-accent text-accent-fg border-accent' : 'border-border'
              }`}
            >
              {t('item.move')}
            </button>
            <button
              type="button"
              onClick={() => setMoveMode('copy')}
              className={`flex-1 min-h-touch rounded-lg border text-sm font-semibold ${
                moveMode === 'copy' ? 'bg-accent text-accent-fg border-accent' : 'border-border'
              }`}
            >
              {t('item.copy')}
            </button>
          </div>

          <div>
            <label className="block text-sm font-medium text-primary mb-1">
              {t('upload.colMeeting')}
            </label>
            <select
              value={targetMeetingId}
              onChange={(e) => setTargetMeetingId(e.target.value)}
              className="w-full min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            >
              {meetings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.number === 0
                    ? t('meeting.general')
                    : `${t('meeting.week', { n: m.number })}${m.title ? ` — ${m.title}` : ''}`}
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMoveMode(null)}
              className="min-h-touch px-4 py-2 rounded-lg border border-border text-sm font-medium"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="min-h-touch px-4 py-2 rounded-lg bg-accent text-accent-fg text-sm font-semibold"
            >
              {t('common.confirm')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
