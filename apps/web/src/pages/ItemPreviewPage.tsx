import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import type { Course, FileSlideOutline, Item, Meeting } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { apiRequest, ApiClientError, uploadWithProgress } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.js';
import { Icon } from '../components/ui/Icons.js';
import { useToast } from '../components/ui/Toast.js';
import type { CourseItemRef } from '../components/MarkdownView.js';

const PdfCanvasViewer = lazy(() => import('../components/viewers/PdfCanvasViewer.js'));
const SlideDeckViewer = lazy(() => import('../components/viewers/SlideDeckViewer.js'));
const NoteEditor = lazy(() => import('../components/NoteEditor.js'));
const MarkdownView = lazy(() => import('../components/MarkdownView.js'));

export default function ItemPreviewPage({
  itemId,
  onAskAiWithPrompt,
}: {
  itemId: string;
  onAskAiWithPrompt?: (prompt?: string) => void;
}) {
  const { t } = useI18n();
  const { search, navigate } = useRouter();
  const { pushToast } = useToast();

  const [item, setItem] = useState<Item | null>(null);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [course, setCourse] = useState<Course | null>(null);
  const [prevItemId, setPrevItemId] = useState<string | null>(null);
  const [nextItemId, setNextItemId] = useState<string | null>(null);
  const [chunks, setChunks] = useState<Array<{ pageNo: number; heading: string; text: string }>>(
    []
  );
  const [courseItems, setCourseItems] = useState<CourseItemRef[]>([]);
  const [loading, setLoading] = useState(true);

  const [currentPage, setCurrentPage] = useState(1);
  const [outlineMode, setOutlineMode] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [imgZoom, setImgZoom] = useState(100);
  const [selectedText, setSelectedText] = useState('');

  const replaceInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const loadItem = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        item: Item;
        meeting: Meeting;
        course: Course;
        prevItemId: string | null;
        nextItemId: string | null;
        chunks: Array<{ pageNo: number; heading: string; text: string }>;
        courseItems: CourseItemRef[];
      }>(`/api/items/${itemId}`);

      setItem(res.item);
      setMeeting(res.meeting);
      setCourse(res.course);
      setPrevItemId(res.prevItemId);
      setNextItemId(res.nextItemId);
      setChunks(res.chunks);
      setCourseItems(res.courseItems);

      // Deep-link ?page=N takes priority; otherwise restore last viewed page (FR-PRV-06)
      const params = new URLSearchParams(window.location.search);
      const queryPage = Number.parseInt(params.get('page') || '', 10);
      if (Number.isInteger(queryPage) && queryPage >= 1) {
        setCurrentPage(queryPage);
      } else {
        const saved = Number.parseInt(
          localStorage.getItem(`ss_last_page_${itemId}`) || '1',
          10
        );
        setCurrentPage(Number.isInteger(saved) && saved >= 1 ? saved : 1);
      }
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Item not found',
      });
    } finally {
      setLoading(false);
    }
  }, [itemId, pushToast]);

  useEffect(() => {
    void loadItem();
  }, [loadItem]);

  // React to citation / search query param changes on same itemId
  useEffect(() => {
    const params = new URLSearchParams(search);
    const qp = Number.parseInt(params.get('page') || '', 10);
    if (Number.isInteger(qp) && qp >= 1) {
      setCurrentPage(qp);
    }
  }, [search]);

  const handlePageChange = (next: number) => {
    setCurrentPage(next);
    try {
      localStorage.setItem(`ss_last_page_${itemId}`, String(next));
    } catch {
      // ignore storage quota
    }
  };

  const handleMouseUpSelection = () => {
    const sel = window.getSelection?.()?.toString().trim() || '';
    setSelectedText(sel.length >= 3 ? sel.slice(0, 1500) : '');
  };

  const handleAddSelectionToNotes = async () => {
    if (!selectedText || !meeting || !item) return;
    const refTag =
      meeting.number === 0
        ? `[General · Page ${currentPage} · ${item.file?.originalName || item.title}]`
        : `[W${meeting.number} · Slide ${currentPage} · ${item.file?.originalName || item.title}]`;
    const snippetMd = `> ${selectedText.replace(/\n/g, '\n> ')}\n\n— ${refTag}`;

    await apiRequest('/api/items/notes', {
      method: 'POST',
      body: JSON.stringify({
        meetingId: meeting.id,
        title: `Notes on ${item.title}`,
        noteMd: snippetMd,
      }),
    });
    setSelectedText('');
    pushToast({ variant: 'success', message: t('note.saved') });
  };

  const handleReplaceFile = async (file: File) => {
    if (!item) return;
    const form = new FormData();
    form.append('file', file);
    try {
      await uploadWithProgress(`/api/items/${item.id}/replace-file`, form);
      pushToast({ variant: 'success', message: 'File version updated' });
      window.setTimeout(() => void loadItem(), 400);
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Replace failed',
      });
    }
  };

  const toggleFlag = async (patch: { reviewed?: boolean; noAi?: boolean }) => {
    if (!item) return;
    const res = await apiRequest<{ item: Item }>(`/api/items/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    setItem((prev) =>
      prev ? { ...prev, reviewed: res.item.reviewed, noAi: res.item.noAi } : null
    );
  };

  const toggleFullscreen = () => {
    if (!fullscreen && containerRef.current?.requestFullscreen) {
      void containerRef.current.requestFullscreen().catch(() => undefined);
      setFullscreen(true);
    } else if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      setFullscreen(false);
    } else {
      setFullscreen((v) => !v);
    }
  };

  if (loading || !item || !meeting || !course) {
    return (
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="h-16 rounded-2xl bg-surface border border-border animate-pulse" />
        <div className="h-96 rounded-2xl bg-surface border border-border animate-pulse" />
      </div>
    );
  }

  const file = item.file;
  const ext = file?.ext || '';
  const hasPdfPreview = ext === '.pdf' || Boolean(file?.previewKey);
  const outlines: FileSlideOutline[] =
    file?.outlineJson && file.outlineJson.length > 0
      ? file.outlineJson
      : chunks.map((ch) => ({
          pageNo: ch.pageNo,
          title: ch.heading,
          bullets: ch.text.split('\n').filter(Boolean),
          rawText: ch.text,
        }));

  const isScannedEmpty =
    Boolean(file) &&
    file?.extractStatus === 'ready' &&
    (ext === '.pdf' || ext === '.pptx') &&
    chunks.length === 0;

  return (
    <div
      ref={containerRef}
      onMouseUp={handleMouseUpSelection}
      className={`max-w-5xl mx-auto space-y-4 ${
        fullscreen ? 'fixed inset-0 z-50 max-w-none bg-app p-4 overflow-y-auto' : ''
      }`}
    >
      {/* Breadcrumb (FR-PRV-01) */}
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center gap-2 text-sm text-secondary"
      >
        <Link to={`/courses/${course.id}`} className="hover:text-accent hover:underline">
          {course.name}
        </Link>
        <span>›</span>
        <Link
          to={`/courses/${course.id}/m/${meeting.number}`}
          className="hover:text-accent hover:underline"
        >
          {meeting.number === 0
            ? t('meeting.general')
            : t('meeting.week', { n: meeting.number })}
        </Link>
        <span>›</span>
        <span className="font-semibold text-primary truncate">{item.title}</span>
      </nav>

      {/* Preview Header & Toolbar (FR-PRV-03) */}
      <div className="rounded-2xl bg-surface border border-border p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-primary truncate">{item.title}</h1>
          {file && (
            <p className="text-xs text-secondary mt-0.5">
              {file.originalName} · v{file.version} · {Math.max(1, Math.round(file.size / 1024))} KB
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {prevItemId && (
            <button
              type="button"
              onClick={() => navigate(`/items/${prevItemId}`)}
              title={t('preview.prevItem')}
              aria-label={t('preview.prevItem')}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold"
            >
              ←
            </button>
          )}
          {nextItemId && (
            <button
              type="button"
              onClick={() => navigate(`/items/${nextItemId}`)}
              title={t('preview.nextItem')}
              aria-label={t('preview.nextItem')}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold"
            >
              →
            </button>
          )}

          {file && (ext === '.pdf' || ext === '.pptx' || ext === '.ppt') && (
            <button
              type="button"
              aria-pressed={outlineMode}
              onClick={() => setOutlineMode((v) => !v)}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                outlineMode
                  ? 'bg-accent text-accent-fg border-accent'
                  : 'bg-app text-secondary border-border'
              }`}
            >
              {outlineMode ? t('preview.visualMode') : t('preview.outlineMode')}
            </button>
          )}

          <button
            type="button"
            aria-pressed={item.reviewed}
            onClick={() => void toggleFlag({ reviewed: !item.reviewed })}
            className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 ${
              item.reviewed
                ? 'bg-success-soft text-success border-success'
                : 'bg-app text-secondary border-border'
            }`}
          >
            <Icon name="check" className="w-3.5 h-3.5" />
            <span>{t('item.reviewed')}</span>
          </button>

          <button
            type="button"
            aria-pressed={item.noAi}
            onClick={() => void toggleFlag({ noAi: !item.noAi })}
            className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold ${
              item.noAi
                ? 'bg-warning-soft text-warning border-warning'
                : 'bg-app text-secondary border-border'
            }`}
          >
            {t('item.noAi')}
          </button>

          {file && (
            <>
              <a
                href={`/api/files/${file.id}/preview`}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold text-primary inline-flex items-center gap-1"
              >
                <Icon name="external" className="w-3.5 h-3.5" />
                <span>{t('preview.openNewTab')}</span>
              </a>

              <a
                href={`/api/files/${file.id}/download`}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold text-primary inline-flex items-center gap-1"
              >
                <Icon name="download" className="w-3.5 h-3.5" />
                <span>{t('item.download')}</span>
              </a>

              <button
                type="button"
                onClick={() => replaceInputRef.current?.click()}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold text-secondary"
              >
                {t('item.replaceFile')}
              </button>
              <input
                ref={replaceInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleReplaceFile(f);
                  e.target.value = '';
                }}
              />
            </>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-border bg-app text-xs font-semibold text-secondary"
          >
            {fullscreen ? t('preview.exitFullscreen') : t('preview.fullscreen')}
          </button>

          {onAskAiWithPrompt && !item.noAi && (
            <button
              type="button"
              onClick={() => onAskAiWithPrompt()}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-accent text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Icon name="sparkle" className="w-3.5 h-3.5" />
              <span>{t('preview.askAiAboutThis')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Text Selection Floating Action Bar (FR-PRV-04) */}
      {selectedText && (
        <div
          role="region"
          aria-label="Selected text actions"
          className="sticky top-16 z-30 rounded-xl bg-elevated border-2 border-accent shadow-lg p-2.5 flex flex-wrap items-center justify-between gap-2"
        >
          <span className="text-xs text-secondary truncate max-w-md">
            “{selectedText.slice(0, 90)}…”
          </span>
          <div className="flex items-center gap-1.5">
            {onAskAiWithPrompt && !item.noAi && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onAskAiWithPrompt(
                      `Based on this excerpt from page/slide ${currentPage}:\n> ${selectedText}\n\nPlease answer my question about it:`
                    );
                    setSelectedText('');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-accent text-accent-fg text-xs font-semibold"
                >
                  {t('preview.selectionAskAi')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onAskAiWithPrompt(
                      `Explain this selected passage from page/slide ${currentPage} clearly with examples:\n\n> ${selectedText}`
                    );
                    setSelectedText('');
                  }}
                  className="px-3 py-1.5 rounded-lg border border-accent text-accent text-xs font-semibold"
                >
                  {t('preview.selectionExplain')}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleAddSelectionToNotes()}
              className="px-3 py-1.5 rounded-lg border border-border bg-surface text-xs font-semibold text-primary"
            >
              {t('preview.selectionAddNote')}
            </button>
            <button
              type="button"
              aria-label="Clear selection"
              onClick={() => setSelectedText('')}
              className="p-1 text-muted"
            >
              <Icon name="close" className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Scanned / Image-Only PDF Notice (§12) */}
      {isScannedEmpty && (
        <div className="rounded-xl bg-warning-soft border border-warning text-warning px-4 py-3 text-sm font-medium">
          {t('preview.noTextScanned')}
        </div>
      )}

      {/* Main Content Viewer by Type (FR-PRV-02) */}
      <Suspense
        fallback={
          <div className="p-10 rounded-2xl bg-surface border border-border text-center text-sm text-secondary">
            {t('common.loading')}
          </div>
        }
      >
        {!file ? (
          /* Editable In-App Markdown Note */
          <NoteEditor
            initialTitle={item.title}
            initialMarkdown={item.noteMd || ''}
            courseItems={courseItems}
            onSave={async (nextTitle, nextMd) => {
              const res = await apiRequest<{ item: Item }>(`/api/items/${item.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ title: nextTitle, noteMd: nextMd }),
              });
              setItem((prev) =>
                prev ? { ...prev, title: res.item.title, noteMd: res.item.noteMd } : null
              );
            }}
          />
        ) : outlineMode ? (
          <SlideDeckViewer
            slides={outlines}
            currentPage={currentPage}
            onPageChange={handlePageChange}
            outlineOnly
          />
        ) : hasPdfPreview ? (
          <PdfCanvasViewer
            fileUrl={`/api/files/${file.id}/preview`}
            currentPage={currentPage}
            onPageChange={handlePageChange}
            outlines={outlines}
          />
        ) : ext === '.pptx' || ext === '.ppt' ? (
          <SlideDeckViewer
            slides={outlines}
            currentPage={currentPage}
            onPageChange={handlePageChange}
          />
        ) : ext === '.docx' && file.htmlContent ? (
          <article
            className="prose-study rounded-2xl bg-surface border border-border p-6 sm:p-10 select-text"
            dangerouslySetInnerHTML={{
              __html: DOMPurify.sanitize(file.htmlContent, {
                USE_PROFILES: { html: true },
              }),
            }}
          />
        ) : ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' ? (
          <div className="space-y-3">
            <div className="flex items-center justify-end gap-2 bg-surface border border-border rounded-xl p-2">
              <button
                type="button"
                onClick={() => setImgZoom((z) => Math.max(40, z - 20))}
                className="px-2.5 py-1 rounded border border-border text-xs font-bold"
              >
                −
              </button>
              <span className="text-xs font-mono">{imgZoom}%</span>
              <button
                type="button"
                onClick={() => setImgZoom((z) => Math.min(260, z + 20))}
                className="px-2.5 py-1 rounded border border-border text-xs font-bold"
              >
                +
              </button>
            </div>
            <div className="overflow-auto rounded-2xl bg-subtle border border-border p-4 flex justify-center">
              <img
                src={`/api/files/${file.id}/preview`}
                alt={item.title}
                style={{ width: `${imgZoom}%`, maxWidth: 'none' }}
                className="rounded shadow"
              />
            </div>
          </div>
        ) : ext === '.md' ? (
          <div className="rounded-2xl bg-surface border border-border p-6 sm:p-8 select-text">
            <MarkdownView
              markdown={chunks.map((c) => c.text).join('\n\n')}
              courseItems={courseItems}
            />
          </div>
        ) : ext === '.txt' ? (
          <pre className="rounded-2xl bg-surface border border-border p-6 text-sm font-mono whitespace-pre-wrap overflow-x-auto select-text">
            {chunks.map((c) => c.text).join('\n\n')}
          </pre>
        ) : (
          /* XLSX / Other: Metadata Card + Download + Extracted Text Preview */
          <div className="rounded-2xl bg-surface border border-border p-6 space-y-4 select-text">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="font-bold text-base text-primary">{file.originalName}</h2>
                <p className="text-xs text-secondary">
                  {file.mime} · {(file.size / 1024).toFixed(1)} KB
                </p>
              </div>
              <a
                href={`/api/files/${file.id}/download`}
                className="min-h-touch px-4 py-2 rounded-xl bg-accent text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Icon name="download" className="w-4 h-4" />
                <span>{t('item.download')}</span>
              </a>
            </div>
            {chunks.length > 0 && (
              <div className="space-y-3 pt-3 border-t border-border">
                {chunks.map((ch, idx) => (
                  <div key={idx} className="space-y-1">
                    <h3 className="text-xs font-bold uppercase text-secondary">
                      {ch.heading}
                    </h3>
                    <pre className="p-3 rounded-lg bg-app border border-border text-xs font-mono overflow-x-auto whitespace-pre-wrap">
                      {ch.text}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Suspense>
    </div>
  );
}
