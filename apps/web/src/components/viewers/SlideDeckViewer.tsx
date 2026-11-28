import React, { useState } from 'react';
import type { FileSlideOutline } from '@studyshelf/shared';
import { useI18n } from '../../i18n/index.js';

export default function SlideDeckViewer({
  slides,
  currentPage,
  onPageChange,
  outlineOnly = false,
}: {
  slides: FileSlideOutline[];
  currentPage: number;
  onPageChange: (page: number) => void;
  outlineOnly?: boolean;
}) {
  const { t } = useI18n();
  const [showThumbs, setShowThumbs] = useState(true);

  if (slides.length === 0) {
    return (
      <div className="p-8 rounded-2xl bg-surface border border-border text-center text-sm text-secondary">
        {t('preview.noTextScanned')}
      </div>
    );
  }

  if (outlineOnly) {
    return (
      <div className="space-y-3">
        {slides.map((s) => (
          <article
            key={s.pageNo}
            id={`slide-${s.pageNo}`}
            className={`p-4 rounded-xl bg-surface border ${
              s.pageNo === currentPage ? 'border-accent' : 'border-border'
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <h2 className="font-bold text-base text-primary">
                <span className="text-accent mr-2">#{s.pageNo}</span>
                {s.title}
              </h2>
              <button
                type="button"
                onClick={() => onPageChange(s.pageNo)}
                className="text-xs text-secondary hover:underline"
              >
                Slide {s.pageNo}
              </button>
            </div>
            {s.bullets.length > 0 && (
              <ul className="list-disc pl-5 space-y-1 text-sm text-primary">
                {s.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            )}
            {s.notes && (
              <div className="mt-3 pt-2 border-t border-border text-xs text-secondary">
                <strong>{t('preview.speakerNotes')}:</strong> {s.notes}
              </div>
            )}
          </article>
        ))}
      </div>
    );
  }

  const total = slides.length;
  const clamped = Math.max(1, Math.min(currentPage, total));
  const activeSlide = slides[clamped - 1] ?? slides[0];

  return (
    <div className="space-y-3">
      {/* Slide Navigation Bar */}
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
            disabled={clamped <= 1}
            onClick={() => onPageChange(clamped - 1)}
            className="min-h-[36px] px-3 py-1 rounded-lg border border-border bg-app text-xs font-semibold disabled:opacity-40"
          >
            ←
          </button>

          <span className="text-xs font-semibold text-primary">
            {t('preview.slideOf', { page: clamped, total })}
          </span>

          <input
            type="number"
            min={1}
            max={total}
            aria-label="Jump to slide"
            value={clamped}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value || '1', 10);
              if (n >= 1 && n <= total) onPageChange(n);
            }}
            className="w-16 min-h-[36px] px-2 py-1 rounded-lg bg-app border border-border text-xs text-center"
          />

          <button
            type="button"
            disabled={clamped >= total}
            onClick={() => onPageChange(clamped + 1)}
            className="min-h-[36px] px-3 py-1 rounded-lg border border-border bg-app text-xs font-semibold disabled:opacity-40"
          >
            →
          </button>
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-4">
        {showThumbs && (
          <aside
            aria-label={t('preview.thumbnails')}
            className="hidden md:block md:w-56 shrink-0 max-h-[65vh] overflow-y-auto bg-surface border border-border rounded-xl p-2 space-y-1.5"
          >
            {slides.map((s) => (
              <button
                key={s.pageNo}
                type="button"
                aria-label={`Slide ${s.pageNo}: ${s.title}`}
                onClick={() => onPageChange(s.pageNo)}
                className={`w-full text-left p-2.5 rounded-lg text-xs border transition-colors ${
                  s.pageNo === clamped
                    ? 'bg-accent-soft text-accent border-accent font-bold'
                    : 'bg-app text-secondary border-border hover:border-border-strong'
                }`}
              >
                <div className="font-semibold">Slide {s.pageNo}</div>
                <div className="truncate text-primary mt-0.5">{s.title}</div>
              </button>
            ))}
          </aside>
        )}

        {/* Active Slide Canvas Card */}
        <div className="flex-1 space-y-3 min-w-0">
          <article className="min-h-[320px] sm:min-h-[400px] rounded-2xl bg-surface border-2 border-border shadow-sm p-6 sm:p-10 flex flex-col justify-between select-text">
            <div className="space-y-5">
              <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-accent border-b border-border pb-3">
                <span>Slide {activeSlide.pageNo}</span>
                <span>
                  {activeSlide.pageNo} / {total}
                </span>
              </div>

              <h2 className="text-xl sm:text-2xl font-extrabold text-primary leading-snug">
                {activeSlide.title}
              </h2>

              {activeSlide.bullets.length > 0 && (
                <ul className="space-y-2.5 text-sm sm:text-base text-primary list-disc pl-6">
                  {activeSlide.bullets.map((bullet, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {bullet}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </article>

          {activeSlide.notes && (
            <section className="rounded-xl bg-subtle border border-border p-4 space-y-1 select-text">
              <h3 className="text-xs font-bold uppercase tracking-wider text-secondary">
                {t('preview.speakerNotes')}
              </h3>
              <p className="text-sm text-primary whitespace-pre-wrap">
                {activeSlide.notes}
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
