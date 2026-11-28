// @vitest-environment happy-dom
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import axe from 'axe-core';
import { en } from './i18n/en.js';
import { id } from './i18n/id.js';
import { I18nProvider } from './i18n/index.js';
import { RouterProvider } from './lib/router.js';
import { ToastProvider } from './components/ui/Toast.js';

describe('M0 Frontend Foundation & Accessibility', () => {
  it('maintains 100% translation key parity between English (en) and Indonesian (id) (FR-SET-02)', () => {
    const enKeys = Object.keys(en).sort();
    const idKeys = Object.keys(id).sort();
    expect(idKeys).toEqual(enKeys);
    for (const k of idKeys) {
      expect(id[k as keyof typeof en].trim().length).toBeGreaterThan(0);
    }
  });

  it('renders accessible landmarks and skip-link with zero critical/serious axe violations', async () => {
    const { container } = render(
      <RouterProvider>
        <I18nProvider locale="en" onLocaleChange={() => undefined}>
          <ToastProvider>
            <div>
              <a href="#main-content">Skip to main content</a>
              <header>
                <span>StudyShelf</span>
              </header>
              <nav aria-label="Main navigation">
                <a href="/">Courses</a>
              </nav>
              <main id="main-content">
                <h1>My Courses</h1>
                <p>Welcome to StudyShelf.</p>
              </main>
            </div>
          </ToastProvider>
        </I18nProvider>
      </RouterProvider>
    );

    const results = await axe.run(container, {
      rules: {
        'color-contrast': { enabled: false }, // computed CSS vars not evaluated by happy-dom
      },
    });
    const severe = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(severe).toEqual([]);
  });
});
