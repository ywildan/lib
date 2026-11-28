import React from 'react';
import { useI18n } from '../../i18n/index.js';
import { useAuth } from '../../state/auth.js';
import { Modal } from './Modal.js';

export function KeyboardShortcutsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { settings, updatePreferences } = useAuth();

  const rows = [
    { keys: ['Ctrl / ⌘ + K', '/'], desc: t('shortcuts.search') },
    { keys: ['Ctrl / ⌘ + J'], desc: t('shortcuts.ai') },
    { keys: ['?'], desc: t('shortcuts.help') },
    { keys: ['Esc'], desc: t('shortcuts.escape') },
  ];

  return (
    <Modal open={open} onClose={onClose} title={t('shortcuts.title')}>
      <div className="space-y-4">
        <ul className="divide-y divide-border">
          {rows.map((r) => (
            <li key={r.desc} className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-sm text-primary">{r.desc}</span>
              <span className="flex items-center gap-1.5 shrink-0">
                {r.keys.map((k) => (
                  <kbd
                    key={k}
                    className="px-2 py-1 text-xs font-mono font-semibold bg-subtle border border-border rounded"
                  >
                    {k}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>

        <label className="flex items-center gap-3 pt-2 border-t border-border cursor-pointer">
          <input
            type="checkbox"
            checked={settings.keyboardShortcuts}
            onChange={(e) =>
              void updatePreferences({
                settings: { keyboardShortcuts: e.target.checked },
              })
            }
            className="w-5 h-5 accent-accent rounded"
          />
          <span className="text-sm text-secondary">
            {t('settings.keyboardShortcuts')}
          </span>
        </label>
      </div>
    </Modal>
  );
}
