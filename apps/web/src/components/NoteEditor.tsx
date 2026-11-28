import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import MarkdownView, { type CourseItemRef } from './MarkdownView.js';

export default function NoteEditor({
  initialTitle,
  initialMarkdown,
  courseItems = [],
  onSave,
  autoFocus = false,
}: {
  initialTitle: string;
  initialMarkdown: string;
  courseItems?: CourseItemRef[];
  onSave: (title: string, noteMd: string) => Promise<void>;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState(initialTitle);
  const [md, setMd] = useState(initialMarkdown);
  const [viewMode, setViewMode] = useState<'edit' | 'preview' | 'split'>('split');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('saved');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastSavedRef = useRef({ title: initialTitle, md: initialMarkdown });

  const triggerSave = useCallback(
    async (nextTitle: string, nextMd: string) => {
      if (
        nextTitle === lastSavedRef.current.title &&
        nextMd === lastSavedRef.current.md
      ) {
        return;
      }
      setSaveState('saving');
      try {
        await onSave(nextTitle.trim() || t('note.newTitle'), nextMd);
        lastSavedRef.current = { title: nextTitle, md: nextMd };
        setSaveState('saved');
      } catch {
        setSaveState('idle');
      }
    },
    [onSave, t]
  );

  // Debounced 1s autosave (FR-NOTE-01)
  useEffect(() => {
    if (
      title === lastSavedRef.current.title &&
      md === lastSavedRef.current.md
    ) {
      return;
    }
    setSaveState('saving');
    const timer = window.setTimeout(() => {
      void triggerSave(title, md);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [title, md, triggerSave]);

  const insertFormatting = (prefix: string, suffix = '', placeholder = 'text') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? md.length;
    const end = el.selectionEnd ?? md.length;
    const selected = md.slice(start, end) || placeholder;
    const next = md.slice(0, start) + prefix + selected + suffix + md.slice(end);
    setMd(next);
    window.setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }, 0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.metaKey || e.ctrlKey) {
      const k = e.key.toLowerCase();
      if (k === 'b') {
        e.preventDefault();
        insertFormatting('**', '**', 'bold');
      } else if (k === 'i') {
        e.preventDefault();
        insertFormatting('*', '*', 'italic');
      } else if (k === 's') {
        e.preventDefault();
        void triggerSave(title, md);
      }
    }
  };

  return (
    <div className="space-y-3 bg-surface border border-border rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label="Note title"
          placeholder={t('note.newTitle')}
          className="flex-1 min-w-[200px] min-h-touch px-3 py-1.5 rounded-lg bg-app border border-border font-semibold text-primary"
        />

        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted" aria-live="polite">
            {saveState === 'saving' ? t('note.saving') : t('note.saved')}
          </span>
          <div className="inline-flex rounded-lg border border-border overflow-hidden">
            {(['edit', 'split', 'preview'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={viewMode === m}
                onClick={() => setViewMode(m)}
                className={`px-2.5 py-1.5 text-xs font-semibold min-h-[36px] ${
                  viewMode === m
                    ? 'bg-accent text-accent-fg'
                    : 'bg-app text-secondary hover:bg-subtle'
                }`}
              >
                {t(`note.${m}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Formatting Toolbar */}
      {viewMode !== 'preview' && (
        <div
          role="toolbar"
          aria-label="Markdown formatting"
          className="flex flex-wrap items-center gap-1 pb-2 border-b border-border"
        >
          <button
            type="button"
            onClick={() => insertFormatting('## ', '', 'Heading')}
            className="px-2.5 py-1 rounded bg-subtle text-xs font-bold hover:bg-border min-h-[34px]"
          >
            H2
          </button>
          <button
            type="button"
            onClick={() => insertFormatting('**', '**', 'bold')}
            className="px-2.5 py-1 rounded bg-subtle text-xs font-bold hover:bg-border min-h-[34px]"
            title="Ctrl+B"
          >
            B
          </button>
          <button
            type="button"
            onClick={() => insertFormatting('*', '*', 'italic')}
            className="px-2.5 py-1 rounded bg-subtle text-xs italic hover:bg-border min-h-[34px]"
            title="Ctrl+I"
          >
            I
          </button>
          <button
            type="button"
            onClick={() => insertFormatting('`', '`', 'code')}
            className="px-2.5 py-1 rounded bg-subtle text-xs font-mono hover:bg-border min-h-[34px]"
          >
            {'</>'}
          </button>
          <button
            type="button"
            onClick={() => insertFormatting('\n- ', '', 'List item')}
            className="px-2.5 py-1 rounded bg-subtle text-xs hover:bg-border min-h-[34px]"
          >
            • List
          </button>
          <button
            type="button"
            onClick={() => insertFormatting('\n- [ ] ', '', 'Task')}
            className="px-2.5 py-1 rounded bg-subtle text-xs hover:bg-border min-h-[34px]"
          >
            ☑ Task
          </button>
          <button
            type="button"
            onClick={() => insertFormatting('[[', '#slide-1]]', 'slides.pptx')}
            className="px-2.5 py-1 rounded bg-subtle text-xs hover:bg-border min-h-[34px]"
          >
            [[Slide Link]]
          </button>
        </div>
      )}

      <div
        className={
          viewMode === 'split'
            ? 'grid grid-cols-1 lg:grid-cols-2 gap-4'
            : 'block'
        }
      >
        {viewMode !== 'preview' && (
          <textarea
            ref={textareaRef}
            autoFocus={autoFocus}
            value={md}
            onChange={(e) => setMd(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={12}
            aria-label="Note Markdown content"
            placeholder={t('note.placeholder')}
            className="w-full p-3 rounded-lg bg-app border border-border font-mono text-sm text-primary resize-y"
          />
        )}

        {viewMode !== 'edit' && (
          <div className="p-3 rounded-lg bg-app border border-border min-h-[16rem] overflow-y-auto">
            {md.trim() ? (
              <MarkdownView markdown={md} courseItems={courseItems} />
            ) : (
              <p className="text-sm text-muted italic">{t('note.placeholder')}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
