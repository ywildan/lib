import React, { useEffect, useRef, useState } from 'react';
import type { FileSlideOutline } from '@studyshelf/shared';
import { useI18n } from '../../i18n/index.js';

export default function PdfCanvasViewer({
  fileUrl,
  currentPage,
  onPageChange,
  outlines = [],
}: {
  fileUrl: string;
  currentPage: number;
  onPageChange: (page: number) => void;
  outlines?: FileSlideOutline[];
}) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [numPages, setNumPages] = useState(1);
  const [scale, setScale] = useState(1.2);
  const [showThumbs, setShowThumbs] = useState(false);
  const [pageText, setPageText] = useState('');
  const [error, setError] = useState<string | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfDocRef = useRef<any>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);

    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url
        ).toString();

        const task = pdfjs.getDocument({
          url: fileUrl,
          withCredentials: true,
        });
        const doc = await task.promise;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages || 1);
      } catch (err) {
        if (!cancelled) {
          setError((err as Error)?.message || 'Failed to render PDF');
        }
      }
    })();

    return () => {
      cancelled = true;
      if (pdfDocRef.current) {
        void pdfDocRef.current.destroy?.();
        pdfDocRef.current = null;
      }
    };
  }, [fileUrl]);

  useEffect(() => {
    let cancelled = false;
    const renderPage = async () => {
      const doc = pdfDocRef.current;
      const canvas = canvasRef.current;
      if (!doc || !canvas) return;
      const clamped = Math.max(1, Math.min(currentPage, doc.numPages || 1));
      try {
        const page = await doc.getPage(clamped);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: ctx, viewport }).promise;

        const tc = await page.getTextContent();
        if (!cancelled) {
          const txt = tc.items
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .map((it: any) => (typeof it.str === 'string' ? it.str : ''))
            .join(' ')
            .replace(/\s{2,}/g, ' ')
            .trim();
          setPageText(txt);
        }
      } catch {
        // ignore transient render cancel
      }
    };
    void renderPage();
    return () => {
      cancelled = true;
    };
  }, [currentPage, scale, numPages]);

  const safePage = Math.max(1, Math.min(currentPage, numPages));

  return (
    <div className="space-y-3">
      {/* Viewer Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-surface border border-border rounded-xl p-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowThumbs((v) => !v)}
            aria-pressed={showThumbs}
            className="min-h-[36px] px-3 py-1 rounded-lg border border-border bg-app text-xs font-semibold text-primary"
          >
            {t('preview.thumbnails')}
          </button>

          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            className="min-h-[36px] px-3 py-1 rounded-lg border border-border bg-app text-xs font-semibold disabled:opacity-40"
          >
            ←
          </button>
          <span className="text-xs font-semibold text-primary">
            {t('preview.pageOf', { page: safePage, total: numPages })}
          </span>
          <input
            type="number"
            min={1}
            max={numPages}
            aria-label="Jump to page"
            value={safePage}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value || '1', 10);
              if (n >= 1 && n <= numPages) onPageChange(n);
            }}
            className="w-16 min-h-[36px] px-2 py-1 rounded-lg bg-app border border-border text-xs text-center"
          />
          <button
            type="button"
            disabled={safePage >= numPages}
            onClick={() => onPageChange(safePage + 1)}
            className="min-h-[36px] px-3 py-1 rounded-lg border border-border bg-app text-xs font-semibold disabled:opacity-40"
          >
            →
          </button>
        </div>

        {/* Zoom */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.2).toFixed(1))))}
            className="min-h-[36px] px-2.5 py-1 rounded-lg border border-border bg-app text-xs font-bold"
          >
            −
          </button>
          <span className="text-xs font-mono w-12 text-center">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setScale((s) => Math.min(2.4, Number((s + 0.2).toFixed(1))))}
            className="min-h-[36px] px-2.5 py-1 rounded-lg border border-border bg-app text-xs font-bold"
          >
            +
          </button>
        </div>
      </div>

      {error ? (
        <div className="p-6 rounded-xl bg-danger-soft border border-danger text-danger text-sm">
          {error}
        </div>
      ) : (
        <div className="flex flex-col md:flex-row gap-3">
          {showThumbs && (
            <aside
              aria-label={t('preview.thumbnails')}
              className="md:w-52 shrink-0 max-h-[65vh] overflow-y-auto bg-surface border border-border rounded-xl p-2 space-y-1.5"
            >
              {Array.from({ length: numPages }, (_, i) => {
                const p = i + 1;
                const title = outlines.find((o) => o.pageNo === p)?.title || `Page ${p}`;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-label={`Page ${p}: ${title}`}
                    onClick={() => onPageChange(p)}
                    className={`w-full text-left p-2 rounded-lg text-xs border ${
                      p === safePage
                        ? 'bg-accent-soft text-accent border-accent font-bold'
                        : 'bg-app text-secondary border-border hover:border-border-strong'
                    }`}
                  >
                    <div className="font-semibold">Page {p}</div>
                    <div className="truncate text-muted">{title}</div>
                  </button>
                );
              })}
            </aside>
          )}

          <div className="flex-1 overflow-auto bg-subtle border border-border rounded-xl p-4 flex flex-col items-center gap-4">
            <canvas
              ref={canvasRef}
              className="max-w-full h-auto shadow-md bg-white rounded"
            />
            {pageText && (
              <details className="w-full max-w-3xl bg-surface border border-border rounded-lg p-3 text-xs">
                <summary className="cursor-pointer font-semibold text-secondary">
                  Selectable Page Text (highlight to Ask AI or Add to Notes)
                </summary>
                <p className="mt-2 text-primary whitespace-pre-wrap leading-relaxed select-text">
                  {pageText}
                </p>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
