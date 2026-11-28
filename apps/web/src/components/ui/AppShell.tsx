import React, { useEffect, useState } from 'react';
import type { Course } from '@studyshelf/shared';
import { useI18n } from '../../i18n/index.js';
import { Link, useRouter } from '../../lib/router.js';
import { useAuth } from '../../state/auth.js';
import { Icon } from './Icons.js';
import { KeyboardShortcutsModal } from './KeyboardShortcutsModal.js';

export function AppShell({
  courses = [],
  aiOpen,
  onToggleAi,
  aiSidebarSlot,
  onOpenSearch,
  children,
}: {
  courses?: Course[];
  aiOpen: boolean;
  onToggleAi: () => void;
  aiSidebarSlot?: React.ReactNode;
  onOpenSearch: () => void;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const { pathname } = useRouter();
  const { user, authConfig, theme, settings, updatePreferences, logout } = useAuth();
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenSearch();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        onToggleAi();
        return;
      }
      if (!isEditable && settings.keyboardShortcuts) {
        if (e.key === '/') {
          e.preventDefault();
          onOpenSearch();
        } else if (e.key === '?') {
          e.preventDefault();
          setShortcutsOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenSearch, onToggleAi, settings.keyboardShortcuts]);

  const cycleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    void updatePreferences({ theme: next });
  };

  const navItems = [
    { to: '/', label: t('nav.dashboard'), icon: 'book' as const, active: pathname === '/' || pathname.startsWith('/courses') },
    { to: '/deadlines', label: t('nav.deadlines'), icon: 'calendar' as const, active: pathname.startsWith('/deadlines') },
    { to: '/search', label: t('nav.search'), icon: 'search' as const, active: pathname.startsWith('/search') },
    { to: '/settings', label: t('nav.settings'), icon: 'settings' as const, active: pathname.startsWith('/settings') },
  ];

  const activeCourses = courses.filter((c) => !c.archived);

  return (
    <div className="min-h-screen flex flex-col bg-app text-primary">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:rounded-lg focus:bg-accent focus:text-accent-fg focus:font-semibold"
      >
        {t('a11y.skipToContent')}
      </a>

      {/* Top Header */}
      <header className="sticky top-0 z-30 h-14 bg-surface border-b border-border px-3 md:px-5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setNavCollapsed((v) => !v)}
            aria-label={t('a11y.toggleSidebar')}
            className="hidden md:inline-flex min-h-touch min-w-touch items-center justify-center rounded-lg text-secondary hover:bg-subtle"
          >
            <Icon name="menu" className="w-5 h-5" />
          </button>
          <Link
            to="/"
            className="inline-flex items-center gap-2 font-bold text-lg tracking-tight text-primary px-1 py-1 rounded-lg"
          >
            <span className="w-7 h-7 rounded-lg bg-accent text-accent-fg inline-flex items-center justify-center font-extrabold text-sm">
              S
            </span>
            <span>{t('app.name')}</span>
          </Link>
        </div>

        {/* Global Search Trigger */}
        <button
          type="button"
          onClick={onOpenSearch}
          className="flex-1 max-w-md mx-2 min-h-[40px] px-3 py-1.5 rounded-lg bg-subtle border border-border text-secondary text-sm flex items-center justify-between gap-2 hover:border-border-strong"
        >
          <span className="flex items-center gap-2 truncate">
            <Icon name="search" className="w-4 h-4 shrink-0" />
            <span className="truncate">{t('nav.searchPlaceholder')}</span>
          </span>
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-xs font-mono bg-surface border border-border rounded">
            ⌘K
          </kbd>
        </button>

        {/* Right Actions */}
        <div className="flex items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={onToggleAi}
            aria-expanded={aiOpen}
            className={`hidden md:inline-flex min-h-touch items-center gap-1.5 px-3 rounded-lg text-sm font-semibold border transition-colors ${
              aiOpen
                ? 'bg-accent text-accent-fg border-accent'
                : 'bg-accent-soft text-accent border-border hover:border-accent'
            }`}
          >
            <Icon name="sparkle" className="w-4 h-4" />
            <span>{t('nav.askAi')}</span>
          </button>

          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            aria-label={t('a11y.shortcutsHelp')}
            title={t('a11y.shortcutsHelp')}
            className="hidden sm:inline-flex min-h-touch min-w-touch items-center justify-center rounded-lg text-secondary hover:bg-subtle"
          >
            <Icon name="keyboard" className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={cycleTheme}
            aria-label={t('nav.themeSwitch')}
            title={t('nav.themeSwitch')}
            className="min-h-touch min-w-touch inline-flex items-center justify-center rounded-lg text-secondary hover:bg-subtle"
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} className="w-5 h-5" />
          </button>

          {user && authConfig?.authMode !== 'none' && (
            <button
              type="button"
              onClick={() => void logout()}
              className="hidden sm:inline-flex min-h-touch items-center px-2.5 rounded-lg text-xs font-medium text-secondary hover:bg-subtle"
            >
              {t('nav.logout')}
            </button>
          )}
        </div>
      </header>

      {/* Main Workspace Row */}
      <div className="flex-1 flex min-h-0">
        {/* Desktop Left Navigation */}
        {!navCollapsed && (
          <nav
            aria-label={t('a11y.mainNav')}
            className="hidden md:flex md:w-60 shrink-0 flex-col border-r border-border bg-surface p-3 gap-4"
          >
            <ul className="space-y-1">
              {navItems.map((item) => (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    aria-current={item.active ? 'page' : undefined}
                    className={`min-h-touch px-3 py-2 rounded-lg flex items-center gap-2.5 text-sm font-medium ${
                      item.active
                        ? 'bg-accent-soft text-accent font-semibold'
                        : 'text-secondary hover:bg-subtle hover:text-primary'
                    }`}
                  >
                    <Icon name={item.icon} className="w-5 h-5 shrink-0" />
                    <span>{item.label}</span>
                  </Link>
                </li>
              ))}
            </ul>

            {activeCourses.length > 0 && (
              <div className="pt-3 border-t border-border">
                <div className="px-3 pb-1.5 text-xs font-semibold uppercase tracking-wider text-muted">
                  {t('nav.dashboard')}
                </div>
                <ul className="space-y-0.5 max-h-80 overflow-y-auto">
                  {activeCourses.map((course) => {
                    const isActive = pathname.startsWith(`/courses/${course.id}`);
                    return (
                      <li key={course.id}>
                        <Link
                          to={`/courses/${course.id}`}
                          aria-current={isActive ? 'page' : undefined}
                          className={`min-h-[40px] px-3 py-1.5 rounded-lg flex items-center gap-2.5 text-sm truncate ${
                            isActive
                              ? 'bg-subtle text-primary font-semibold'
                              : 'text-secondary hover:bg-subtle hover:text-primary'
                          }`}
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: course.color }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{course.name}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </nav>
        )}

        {/* Primary Page Content */}
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 min-w-0 pb-24 md:pb-10 px-4 sm:px-6 lg:px-8 py-6"
        >
          {children}
        </main>

        {/* Right AI Sidebar / Mobile Bottom Sheet Slot */}
        {aiOpen && aiSidebarSlot}
      </div>

      {/* Mobile Floating Ask AI Button */}
      {!aiOpen && (
        <button
          type="button"
          onClick={onToggleAi}
          className="md:hidden fixed right-4 bottom-20 z-30 min-h-touch px-4 py-2.5 rounded-full bg-accent text-accent-fg shadow-lg font-semibold text-sm inline-flex items-center gap-1.5"
        >
          <Icon name="sparkle" className="w-4 h-4" />
          <span>{t('nav.askAi')}</span>
        </button>
      )}

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label={t('a11y.mobileNav')}
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-16 bg-surface border-t border-border grid grid-cols-4"
      >
        {navItems.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            aria-current={item.active ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium min-h-touch ${
              item.active ? 'text-accent font-semibold' : 'text-secondary'
            }`}
          >
            <Icon name={item.icon} className="w-5 h-5" />
            <span>{item.label}</span>
          </Link>
        ))}
      </nav>

      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
    </div>
  );
}
