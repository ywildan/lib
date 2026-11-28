import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { hashPassword, verifyPassword } from './lib/password.js';

function extractCookieHeader(setCookieHeaders: string[]): string {
  return setCookieHeaders
    .map((raw) => raw.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

describe('Auth & Foundation API (FR-AUTH-01..05)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('hashes and verifies passwords with RFC 9106 Argon2id', () => {
    const phc = hashPassword('CorrectHorseBatteryStaple!');
    expect(phc.startsWith('$argon2id$v=19$')).toBe(true);
    expect(verifyPassword('CorrectHorseBatteryStaple!', phc)).toBe(true);
    expect(verifyPassword('WrongPassword', phc)).toBe(false);
  });

  it('supports signup, session cookies, CSRF enforcement, preferences, and account deletion', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-auth-'));
    tempDirs.push(storageDir);

    const { app, services, close } = createApp({
      config: {
        databaseUrl: ':memory:',
        storagePath: storageDir,
        authMode: 'standard',
      },
    });

    try {
      // 1. Signup
      const signupRes = await app.request('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'rina@student.ac.id',
          password: 'securePassword123',
          locale: 'id',
        }),
      });
      expect(signupRes.status).toBe(201);
      const setCookies = signupRes.headers.getSetCookie();
      expect(setCookies.some((c) => c.includes('studyshelf_session=') && c.includes('HttpOnly') && c.includes('SameSite=Lax'))).toBe(true);

      const cookieHeader = extractCookieHeader(setCookies);
      const signupData = (await signupRes.json()) as {
        user: { id: string; email: string; locale: string };
        csrfToken: string;
      };
      expect(signupData.user.email).toBe('rina@student.ac.id');
      expect(signupData.user.locale).toBe('id');
      expect(signupData.csrfToken).toBeTruthy();

      // 2. Mutating request WITHOUT CSRF token must be rejected with 403
      const noCsrfRes = await app.request('/api/auth/preferences', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ theme: 'dark' }),
      });
      expect(noCsrfRes.status).toBe(403);

      // 3. Mutating request WITH valid CSRF token succeeds
      const prefRes = await app.request('/api/auth/preferences', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': signupData.csrfToken,
        },
        body: JSON.stringify({
          theme: 'dark',
          settings: { highContrast: true, fontSize: 'lg' },
        }),
      });
      expect(prefRes.status).toBe(200);
      const prefJson = (await prefRes.json()) as {
        user: { theme: string; settings: { highContrast: boolean; fontSize: string } };
      };
      expect(prefJson.user.theme).toBe('dark');
      expect(prefJson.user.settings.highContrast).toBe(true);
      expect(prefJson.user.settings.fontSize).toBe('lg');

      // 4. Seed a dummy storage file for user and delete account (FR-AUTH-04)
      await services.storage.put(`${signupData.user.id}/sample.txt`, Buffer.from('hello'));
      const now = new Date().toISOString();
      services.db
        .prepare(
          `INSERT INTO files (id, user_id, storage_key, original_name, mime, ext, size, sha256, created_at, updated_at)
           VALUES ('f1', ?, ?, 'sample.txt', 'text/plain', '.txt', 5, 'abc', ?, ?)`
        )
        .run(signupData.user.id, `${signupData.user.id}/sample.txt`, now, now);

      const delRes = await app.request('/api/auth/account', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': signupData.csrfToken,
        },
        body: JSON.stringify({ password: 'securePassword123' }),
      });
      expect(delRes.status).toBe(200);
      expect(await services.storage.get(`${signupData.user.id}/sample.txt`)).toBeNull();

      const meAfter = await app.request('/api/auth/me', {
        headers: { Cookie: cookieHeader },
      });
      const meJson = (await meAfter.json()) as { user: unknown };
      expect(meJson.user).toBeNull();
    } finally {
      close();
    }
  });

  it('supports AUTH_MODE=none single-user self-host mode (FR-AUTH-05)', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-none-'));
    tempDirs.push(storageDir);

    const { app, close } = createApp({
      config: {
        databaseUrl: ':memory:',
        storagePath: storageDir,
        authMode: 'none',
      },
    });

    try {
      const meRes = await app.request('/api/auth/me');
      expect(meRes.status).toBe(200);
      const data = (await meRes.json()) as { user: { email: string } };
      expect(data.user.email).toBe('local@studyshelf.local');
    } finally {
      close();
    }
  });

  it('supports password reset only when SMTP is configured (FR-AUTH-03)', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-smtp-'));
    tempDirs.push(storageDir);

    const { app, services, close } = createApp({
      config: {
        databaseUrl: ':memory:',
        storagePath: storageDir,
        smtpHost: 'smtp.example.local',
      },
    });

    try {
      await app.request('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'budi@student.ac.id',
          password: 'initialPassword123',
        }),
      });

      const forgotRes = await app.request('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'budi@student.ac.id' }),
      });
      expect(forgotRes.status).toBe(200);
      expect(services.sentEmails).toHaveLength(1);

      const match = /resetToken=([^&\s]+)/.exec(services.sentEmails[0].text);
      expect(match).toBeTruthy();
      const rawToken = decodeURIComponent(match![1]);

      const resetRes = await app.request('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: rawToken,
          password: 'updatedPassword456',
        }),
      });
      expect(resetRes.status).toBe(200);

      const loginRes = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'budi@student.ac.id',
          password: 'updatedPassword456',
        }),
      });
      expect(loginRes.status).toBe(200);
    } finally {
      close();
    }
  });
});
