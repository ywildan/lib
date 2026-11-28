import React, { useState } from 'react';
import type { FontSizeScale, LineSpacingScale, Locale, ThemeMode } from '@studyshelf/shared';
import { useI18n } from '../i18n/index.js';
import { ApiClientError } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.js';
import { useAuth } from '../state/auth.js';
import { Modal } from '../components/ui/Modal.js';
import { useToast } from '../components/ui/Toast.js';

export function SettingsPage({
  activeTab = 'general',
  aiTabSlot,
  dataTabSlot,
}: {
  activeTab?: 'general' | 'ai' | 'data' | 'account';
  aiTabSlot?: React.ReactNode;
  dataTabSlot?: React.ReactNode;
}) {
  const { t } = useI18n();
  const { user, authConfig, locale, theme, settings, updatePreferences, deleteAccount, logout } =
    useAuth();
  const { navigate } = useRouter();
  const { pushToast } = useToast();

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);

  const tabs = [
    { id: 'general' as const, label: t('settings.tab.general'), to: '/settings/general' },
    { id: 'ai' as const, label: t('settings.tab.ai'), to: '/settings/ai' },
    { id: 'data' as const, label: t('settings.tab.data'), to: '/settings/data' },
    { id: 'account' as const, label: t('settings.tab.account'), to: '/settings/account' },
  ];

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleting(true);
    try {
      await deleteAccount(deletePassword);
      setDeleteModalOpen(false);
      navigate('/login', { replace: true });
    } catch (err) {
      pushToast({
        variant: 'error',
        message: err instanceof ApiClientError ? err.message : 'Failed to delete account',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-primary">{t('settings.title')}</h1>
      </div>

      <div
        role="tablist"
        aria-label={t('settings.title')}
        className="flex flex-wrap gap-1.5 border-b border-border pb-2"
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <Link
              key={tab.id}
              to={tab.to}
              aria-current={isActive ? 'page' : undefined}
              className={`min-h-touch px-3.5 py-2 rounded-lg text-sm font-medium inline-flex items-center ${
                isActive
                  ? 'bg-accent text-accent-fg font-semibold'
                  : 'text-secondary hover:bg-subtle hover:text-primary'
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>

      {activeTab === 'general' && (
        <section className="space-y-6 bg-surface border border-border rounded-xl p-5">
          {/* Theme */}
          <div>
            <label className="block text-sm font-semibold text-primary mb-2">
              {t('settings.theme')}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(['light', 'dark', 'system'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={theme === mode}
                  onClick={() => void updatePreferences({ theme: mode })}
                  className={`min-h-touch px-3 py-2 rounded-lg border text-sm font-medium ${
                    theme === mode
                      ? 'bg-accent text-accent-fg border-accent font-semibold'
                      : 'bg-app text-secondary border-border hover:border-border-strong'
                  }`}
                >
                  {t(`settings.theme.${mode}`)}
                </button>
              ))}
            </div>
          </div>

          {/* Language */}
          <div>
            <label
              htmlFor="setting-locale"
              className="block text-sm font-semibold text-primary mb-2"
            >
              {t('settings.language')}
            </label>
            <select
              id="setting-locale"
              value={locale}
              onChange={(e) =>
                void updatePreferences({ locale: e.target.value as Locale })
              }
              className="w-full sm:w-64 min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            >
              <option value="en">English</option>
              <option value="id">Bahasa Indonesia</option>
            </select>
          </div>

          {/* Font Size */}
          <div>
            <label className="block text-sm font-semibold text-primary mb-2">
              {t('settings.fontSize')}
            </label>
            <div className="grid grid-cols-4 gap-2 max-w-md">
              {(['sm', 'md', 'lg', 'xl'] as FontSizeScale[]).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  aria-pressed={settings.fontSize === sz}
                  onClick={() =>
                    void updatePreferences({ settings: { fontSize: sz } })
                  }
                  className={`min-h-touch px-3 py-2 rounded-lg border text-sm uppercase font-semibold ${
                    settings.fontSize === sz
                      ? 'bg-accent text-accent-fg border-accent'
                      : 'bg-app text-secondary border-border'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
          </div>

          {/* Line Spacing */}
          <div>
            <label
              htmlFor="setting-linespacing"
              className="block text-sm font-semibold text-primary mb-2"
            >
              {t('settings.lineSpacing')}
            </label>
            <select
              id="setting-linespacing"
              value={settings.lineSpacing}
              onChange={(e) =>
                void updatePreferences({
                  settings: { lineSpacing: e.target.value as LineSpacingScale },
                })
              }
              className="w-full sm:w-64 min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            >
              <option value="normal">Normal (1.5)</option>
              <option value="relaxed">Relaxed (1.75)</option>
              <option value="loose">Loose (2.0)</option>
            </select>
          </div>

          {/* Timezone */}
          <div>
            <label
              htmlFor="setting-timezone"
              className="block text-sm font-semibold text-primary mb-2"
            >
              {t('settings.timezone')}
            </label>
            <input
              id="setting-timezone"
              type="text"
              value={settings.timezone}
              onChange={(e) =>
                void updatePreferences({
                  settings: { timezone: e.target.value },
                })
              }
              placeholder="Asia/Jakarta"
              className="w-full sm:w-64 min-h-touch px-3 py-2 rounded-lg bg-app border border-border text-primary"
            />
          </div>

          {/* Accessibility Toggles */}
          <div className="space-y-3 pt-2 border-t border-border">
            <label className="flex items-center gap-3 cursor-pointer min-h-touch">
              <input
                type="checkbox"
                checked={settings.highContrast}
                onChange={(e) =>
                  void updatePreferences({
                    settings: { highContrast: e.target.checked },
                  })
                }
                className="w-5 h-5 accent-accent rounded"
              />
              <span className="text-sm text-primary">{t('settings.highContrast')}</span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer min-h-touch">
              <input
                type="checkbox"
                checked={settings.dyslexiaFont}
                onChange={(e) =>
                  void updatePreferences({
                    settings: { dyslexiaFont: e.target.checked },
                  })
                }
                className="w-5 h-5 accent-accent rounded"
              />
              <span className="text-sm text-primary">{t('settings.dyslexiaFont')}</span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer min-h-touch">
              <input
                type="checkbox"
                checked={settings.reduceMotion}
                onChange={(e) =>
                  void updatePreferences({
                    settings: { reduceMotion: e.target.checked },
                  })
                }
                className="w-5 h-5 accent-accent rounded"
              />
              <span className="text-sm text-primary">{t('settings.reduceMotion')}</span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer min-h-touch">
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
              <span className="text-sm text-primary">
                {t('settings.keyboardShortcuts')}
              </span>
            </label>
          </div>
        </section>
      )}

      {activeTab === 'ai' && (
        <div>
          {aiTabSlot ?? (
            <div className="bg-surface border border-border rounded-xl p-5 text-sm text-secondary">
              {t('ai.noProvider')}
            </div>
          )}
        </div>
      )}

      {activeTab === 'data' && (
        <div>
          {dataTabSlot ?? (
            <div className="bg-surface border border-border rounded-xl p-5 text-sm text-secondary">
              {t('settings.data.exportDesc')}
            </div>
          )}
        </div>
      )}

      {activeTab === 'account' && (
        <section className="space-y-6 bg-surface border border-border rounded-xl p-5">
          <div>
            <div className="text-xs font-semibold uppercase text-muted mb-1">
              {t('settings.account.email')}
            </div>
            <div className="text-base font-semibold text-primary">{user?.email}</div>
            {authConfig?.authMode === 'none' ? (
              <p className="text-sm text-secondary mt-2">
                {t('settings.account.singleUserNotice')}
              </p>
            ) : (
              <button
                type="button"
                onClick={() => void logout()}
                className="mt-3 min-h-touch px-4 py-2 rounded-lg border border-border bg-app text-sm font-medium text-primary hover:bg-subtle"
              >
                {t('nav.logout')}
              </button>
            )}
          </div>

          <div className="pt-5 border-t border-border">
            <h2 className="text-base font-bold text-danger">
              {t('settings.account.deleteTitle')}
            </h2>
            <p className="text-sm text-secondary mt-1 mb-3">
              {t('settings.account.deleteDesc')}
            </p>
            <button
              type="button"
              onClick={() => setDeleteModalOpen(true)}
              className="min-h-touch px-4 py-2 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90"
            >
              {t('settings.account.deleteBtn')}
            </button>
          </div>
        </section>
      )}

      <Modal
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title={t('settings.account.deleteTitle')}
      >
        <form onSubmit={handleDeleteAccount} className="space-y-4">
          <p className="text-sm text-secondary">{t('settings.account.deleteDesc')}</p>
          {authConfig?.authMode !== 'none' && (
            <div>
              <label
                htmlFor="confirm-delete-password"
                className="block text-sm font-medium text-primary mb-1"
              >
                {t('auth.password')}
              </label>
              <input
                id="confirm-delete-password"
                type="password"
                required
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                className="w-full min-h-touch px-3.5 py-2 rounded-lg bg-app border border-border text-primary"
              />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDeleteModalOpen(false)}
              className="min-h-touch px-4 py-2 rounded-lg border border-border text-sm font-medium"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={deleting}
              className="min-h-touch px-4 py-2 rounded-lg bg-danger text-white text-sm font-semibold"
            >
              {deleting ? t('common.loading') : t('settings.account.deleteBtn')}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
