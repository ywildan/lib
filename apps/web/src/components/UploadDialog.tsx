import React, { useRef, useState } from 'react';
import type { Course, ItemType, Meeting, UploadSuggestion } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest, ApiClientError, uploadWithProgress } from '../lib/api.js';
import { useAuth } from '../state/auth.js';
import { Icon } from './ui/Icons.js';
import { Modal } from './ui/Modal.js';

interface StagedFile {
  id: string;
  file: File;
  title: string;
  meetingNumber: number;
  type: ItemType;
  duplicateItemTitle: string | null;
  duplicateAction: 'skip' | 'keep' | 'replace';
  tooLarge: boolean;
  unsupportedType: boolean;
  progress: number;
  state: 'ready' | 'uploading' | 'done' | 'error' | 'cancelled';
  errorMsg?: string;
  abortController?: AbortController;
}

async function computeSha256Hex(file: File): Promise<string | undefined> {
  try {
    if (file.size > 50 * 1024 * 1024 || !crypto?.subtle) return undefined;
    const buf = await file.arrayBuffer();
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

export default function UploadDialog({
  open,
  onClose,
  course,
  meetings,
  defaultMeetingNumber,
  onUploaded,
}: {
  open: boolean;
  onClose: () => void;
  course: Course;
  meetings: Meeting[];
  defaultMeetingNumber: number | null;
  onUploaded: (lastMeetingNumber: number | null) => void;
}) {
  const { t } = useI18n();
  const { authConfig } = useAuth();
  const maxMb = authConfig?.maxUploadMb ?? 50;

  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [bulkMeetingNum, setBulkMeetingNum] = useState<number>(
    defaultMeetingNumber ?? 1
  );
  const [dragActive, setDragActive] = useState(false);
  const [uploadingAll, setUploadingAll] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const ingestFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const hashes = await Promise.all(incoming.map((f) => computeSha256Hex(f)));
    const res = await apiRequest<{ suggestions: UploadSuggestion[] }>(
      '/api/uploads/suggest',
      {
        method: 'POST',
        body: JSON.stringify({
          courseId: course.id,
          defaultMeetingNumber,
          files: incoming.map((f, idx) => ({
            filename: f.name,
            size: f.size,
            sha256: hashes[idx],
          })),
        }),
      }
    );

    const fallbackMtg = defaultMeetingNumber ?? meetings.find((m) => m.number >= 1)?.number ?? 0;

    const newRows: StagedFile[] = incoming.map((file, idx) => {
      const sug = res.suggestions[idx];
      return {
        id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        title: sug?.suggestedTitle || file.name,
        meetingNumber:
          sug?.meetingNumber !== null && sug?.meetingNumber !== undefined
            ? sug.meetingNumber
            : fallbackMtg,
        type: sug?.type || 'material',
        duplicateItemTitle: sug?.duplicateItemTitle || null,
        duplicateAction: sug?.duplicateItemTitle ? 'keep' : 'keep',
        tooLarge: Boolean(sug?.tooLarge || file.size > maxMb * 1024 * 1024),
        unsupportedType: Boolean(sug?.unsupportedType),
        progress: 0,
        state: 'ready',
      };
    });

    setStaged((prev) => [...prev, ...newRows]);
  };

  const applyMeetingToAll = () => {
    setStaged((prev) =>
      prev.map((row) => ({
        ...row,
        meetingNumber: bulkMeetingNum,
      }))
    );
  };

  const uploadSingleRow = async (row: StagedFile): Promise<boolean> => {
    if (row.tooLarge || row.unsupportedType) return false;
    if (row.duplicateItemTitle && row.duplicateAction === 'skip') {
      setStaged((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, state: 'done', progress: 100 } : r))
      );
      return true;
    }

    const mtg =
      meetings.find((m) => m.number === row.meetingNumber) ?? meetings[0];
    if (!mtg) return false;

    const abortController = new AbortController();
    setStaged((prev) =>
      prev.map((r) =>
        r.id === row.id
          ? { ...r, state: 'uploading', progress: 0, errorMsg: undefined, abortController }
          : r
      )
    );

    try {
      const tenMb = 10 * 1024 * 1024;
      if (row.file.size > tenMb) {
        // Chunked upload for files > 10 MB (FR-UP-05)
        const initRes = await apiRequest<{ uploadId: string; partSizeBytes: number }>(
          '/api/uploads/init',
          {
            method: 'POST',
            body: JSON.stringify({
              courseId: course.id,
              meetingId: mtg.id,
              filename: row.file.name,
              mime: row.file.type || 'application/octet-stream',
              totalSize: row.file.size,
              title: row.title,
              type: row.type,
              duplicateAction: row.duplicateAction,
            }),
            signal: abortController.signal,
          }
        );

        const chunkSize = initRes.partSizeBytes || 5 * 1024 * 1024;
        let offset = 0;
        let partNum = 1;
        while (offset < row.file.size) {
          const slice = row.file.slice(offset, offset + chunkSize);
          const buf = await slice.arrayBuffer();
          await apiRequest(`/api/uploads/${initRes.uploadId}/part?partNumber=${partNum}`, {
            method: 'PUT',
            body: buf,
            signal: abortController.signal,
          });
          offset += slice.size;
          partNum += 1;
          const pct = Math.min(98, Math.round((offset / row.file.size) * 100));
          setStaged((prev) =>
            prev.map((r) => (r.id === row.id ? { ...r, progress: pct } : r))
          );
        }

        await apiRequest(`/api/uploads/${initRes.uploadId}/complete`, {
          method: 'POST',
          signal: abortController.signal,
        });
      } else {
        const form = new FormData();
        form.append('file', row.file);
        form.append('courseId', course.id);
        form.append('meetingId', mtg.id);
        form.append('title', row.title);
        form.append('type', row.type);
        form.append('duplicateAction', row.duplicateAction);

        await uploadWithProgress(
          '/api/items/upload',
          form,
          (loaded, total) => {
            const pct = Math.round((loaded / Math.max(1, total)) * 100);
            setStaged((prev) =>
              prev.map((r) => (r.id === row.id ? { ...r, progress: pct } : r))
            );
          },
          abortController.signal
        );
      }

      setStaged((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, state: 'done', progress: 100 } : r))
      );
      return true;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setStaged((prev) =>
          prev.map((r) => (r.id === row.id ? { ...r, state: 'cancelled' } : r))
        );
        return false;
      }
      const msg = err instanceof ApiClientError ? err.message : 'Upload failed';
      setStaged((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, state: 'error', errorMsg: msg } : r))
      );
      return false;
    }
  };

  const handleUploadAll = async () => {
    setUploadingAll(true);
    let lastMeetingNumber: number | null = null;
    let allSucceeded = true;

    for (const row of staged) {
      if (row.tooLarge || row.unsupportedType || row.state === 'done') continue;
      const ok = await uploadSingleRow(row);
      if (ok) {
        lastMeetingNumber = row.meetingNumber;
      } else {
        allSucceeded = false;
      }
    }

    setUploadingAll(false);
    if (allSucceeded && lastMeetingNumber !== null) {
      setStaged([]);
      onUploaded(lastMeetingNumber);
      onClose();
    } else if (lastMeetingNumber !== null) {
      onUploaded(lastMeetingNumber);
    }
  };

  const eligibleCount = staged.filter(
    (s) => !s.tooLarge && !s.unsupportedType && s.state !== 'done'
  ).length;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('upload.title')}
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4">
        {/* Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            if (e.dataTransfer.files?.length) {
              void ingestFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
            dragActive
              ? 'border-accent bg-accent-soft'
              : 'border-border bg-app hover:border-border-strong'
          }`}
        >
          <Icon name="upload" className="w-8 h-8 text-accent mx-auto mb-2" />
          <p className="text-sm font-medium text-primary mb-3">
            {t('upload.dropzone')}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-touch px-4 py-2 rounded-lg bg-accent text-accent-fg text-xs font-semibold"
            >
              {t('upload.browseFiles')}
            </button>
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="min-h-touch px-4 py-2 rounded-lg border border-border bg-surface text-xs font-semibold text-primary"
            >
              {t('upload.browseFolder')}
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pptx,.ppt,.pdf,.docx,.doc,.txt,.md,.xlsx,.png,.jpg,.jpeg,.webp"
            onChange={(e) => {
              if (e.target.files) void ingestFiles(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            webkitdirectory="true"
            onChange={(e) => {
              if (e.target.files) void ingestFiles(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />
        </div>

        {/* Review Table */}
        {staged.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-subtle p-2.5 rounded-lg">
              <div className="flex items-center gap-2">
                <select
                  aria-label="Meeting to apply to all files"
                  value={bulkMeetingNum}
                  onChange={(e) => setBulkMeetingNum(Number.parseInt(e.target.value, 10))}
                  className="min-h-[36px] px-2.5 py-1 rounded bg-surface border border-border text-xs text-primary"
                >
                  {meetings.map((m) => (
                    <option key={m.id} value={m.number}>
                      {m.number === 0
                        ? t('meeting.general')
                        : `${t('meeting.week', { n: m.number })}${m.title ? ` — ${m.title}` : ''}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={applyMeetingToAll}
                  className="min-h-[36px] px-3 py-1 rounded bg-surface border border-border text-xs font-semibold text-primary hover:bg-app"
                >
                  {t('upload.applyMeetingAll')}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border border-border rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-subtle text-secondary font-semibold border-b border-border">
                  <tr>
                    <th className="p-2.5">{t('upload.colFile')}</th>
                    <th className="p-2.5">{t('upload.colTitle')}</th>
                    <th className="p-2.5">{t('upload.colMeeting')}</th>
                    <th className="p-2.5">{t('upload.colType')}</th>
                    <th className="p-2.5">{t('upload.colStatus')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {staged.map((row) => (
                    <tr key={row.id} className="bg-surface">
                      <td className="p-2.5 max-w-[180px]">
                        <div className="font-medium text-primary truncate">
                          {row.file.name}
                        </div>
                        <div className="text-muted">
                          {(row.file.size / (1024 * 1024)).toFixed(2)} MB
                        </div>
                      </td>

                      <td className="p-2.5">
                        <input
                          type="text"
                          aria-label={`Title for ${row.file.name}`}
                          value={row.title}
                          onChange={(e) =>
                            setStaged((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, title: e.target.value } : r
                              )
                            )
                          }
                          className="w-full min-w-[140px] px-2 py-1.5 rounded bg-app border border-border text-primary"
                        />
                      </td>

                      <td className="p-2.5">
                        <select
                          aria-label={`Meeting for ${row.file.name}`}
                          value={row.meetingNumber}
                          onChange={(e) =>
                            setStaged((prev) =>
                              prev.map((r) =>
                                r.id === row.id
                                  ? { ...r, meetingNumber: Number.parseInt(e.target.value, 10) }
                                  : r
                              )
                            )
                          }
                          className="px-2 py-1.5 rounded bg-app border border-border text-primary"
                        >
                          {meetings.map((m) => (
                            <option key={m.id} value={m.number}>
                              {m.number === 0
                                ? t('meeting.general')
                                : t('meeting.week', { n: m.number })}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="p-2.5">
                        <select
                          aria-label={`Type for ${row.file.name}`}
                          value={row.type}
                          onChange={(e) =>
                            setStaged((prev) =>
                              prev.map((r) =>
                                r.id === row.id
                                  ? { ...r, type: e.target.value as ItemType }
                                  : r
                              )
                            )
                          }
                          className="px-2 py-1.5 rounded bg-app border border-border text-primary"
                        >
                          <option value="material">{t('item.type.material')}</option>
                          <option value="assignment">{t('item.type.assignment')}</option>
                          <option value="note">{t('item.type.note')}</option>
                          <option value="other">{t('item.type.other')}</option>
                        </select>
                      </td>

                      <td className="p-2.5 min-w-[170px]">
                        {row.tooLarge ? (
                          <span className="text-danger font-semibold">
                            {t('upload.tooLarge', { max: maxMb })}
                          </span>
                        ) : row.unsupportedType ? (
                          <span className="text-danger font-semibold">
                            {t('upload.unsupported')}
                          </span>
                        ) : row.state === 'uploading' ? (
                          <div className="space-y-1">
                            <div className="h-2 rounded-full bg-subtle overflow-hidden">
                              <div
                                className="h-full bg-accent"
                                style={{ width: `${row.progress}%` }}
                              />
                            </div>
                            <div className="flex justify-between items-center">
                              <span>{row.progress}%</span>
                              <button
                                type="button"
                                onClick={() => row.abortController?.abort()}
                                className="text-danger underline"
                              >
                                {t('upload.cancel')}
                              </button>
                            </div>
                          </div>
                        ) : row.state === 'error' ? (
                          <div className="space-y-1">
                            <div className="text-danger font-semibold">{row.errorMsg}</div>
                            <button
                              type="button"
                              onClick={() => void uploadSingleRow(row)}
                              className="text-accent underline font-semibold"
                            >
                              {t('item.retry')}
                            </button>
                          </div>
                        ) : row.state === 'done' ? (
                          <span className="text-success font-semibold">
                            ✓ {t('item.status.ready')}
                          </span>
                        ) : row.duplicateItemTitle ? (
                          <div className="space-y-1">
                            <div className="text-warning font-semibold">
                              {t('upload.duplicateWarn', { title: row.duplicateItemTitle })}
                            </div>
                            <select
                              aria-label={`Duplicate action for ${row.file.name}`}
                              value={row.duplicateAction}
                              onChange={(e) =>
                                setStaged((prev) =>
                                  prev.map((r) =>
                                    r.id === row.id
                                      ? {
                                          ...r,
                                          duplicateAction: e.target.value as
                                            | 'skip'
                                            | 'keep'
                                            | 'replace',
                                        }
                                      : r
                                  )
                                )
                              }
                              className="px-2 py-1 rounded bg-app border border-border text-primary"
                            >
                              <option value="skip">{t('upload.dupSkip')}</option>
                              <option value="keep">{t('upload.dupKeep')}</option>
                              <option value="replace">{t('upload.dupReplace')}</option>
                            </select>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between">
                            <span className="text-secondary">{t('item.status.ready')}</span>
                            <button
                              type="button"
                              aria-label={`Remove ${row.file.name}`}
                              onClick={() =>
                                setStaged((prev) => prev.filter((r) => r.id !== row.id))
                              }
                              className="text-muted hover:text-danger"
                            >
                              <Icon name="close" className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="min-h-touch px-4 py-2 rounded-lg border border-border text-sm font-medium"
          >
            {t('common.close')}
          </button>
          <button
            type="button"
            disabled={eligibleCount === 0 || uploadingAll}
            onClick={() => void handleUploadAll()}
            className="min-h-touch px-5 py-2 rounded-lg bg-accent text-accent-fg text-sm font-semibold disabled:opacity-50"
          >
            {uploadingAll
              ? t('common.loading')
              : t('upload.startUpload', { count: eligibleCount })}
          </button>
        </div>
      </div>
    </Modal>
  );
}
