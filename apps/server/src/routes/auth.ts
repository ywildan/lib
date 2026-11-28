import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import {
  DEFAULT_USER_SETTINGS,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  userPreferencesSchema,
  type AuthConfig,
} from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { AppError } from '../lib/errors.js';
import { newId, newToken } from '../lib/id.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import {
  CSRF_COOKIE,
  hashSessionToken,
  mapUserRow,
  requireAuth,
  resolveOptionalSession,
  SESSION_COOKIE,
  type DbUserRow,
} from '../middleware/auth.js';
import { queryAll, queryOne, withTransaction } from '../db/index.js';

const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;

function isRequestSecure(reqProto: string | undefined, appUrl: string): boolean {
  if (reqProto === 'https') return true;
  return appUrl.startsWith('https://') && process.env.NODE_ENV === 'production';
}

function getClientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  return (
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    c.req.header('x-real-ip') ||
    '127.0.0.1'
  );
}

export function createAuthRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/config', (c) => {
    const { config } = c.get('services');
    const authConfig: AuthConfig = {
      authMode: config.authMode,
      smtpEnabled: Boolean(config.smtpHost),
      oauthGoogleEnabled: false,
      maxUploadMb: config.maxUploadMb,
      userQuotaMb: config.userQuotaMb,
      allowPrivateAiUrls: config.allowPrivateAiUrls,
    };
    return c.json(authConfig);
  });

  router.get('/me', (c) => {
    const resolved = resolveOptionalSession(c);
    if (!resolved.user) {
      return c.json({ user: null, csrfToken: null });
    }
    return c.json({
      user: resolved.user,
      csrfToken: resolved.csrfToken ?? null,
    });
  });

  router.post('/signup', async (c) => {
    const { config, db, authLimiter } = c.get('services');
    const ip = getClientIp(c);
    const rate = authLimiter.check(`signup:${ip}`);
    if (!rate.allowed) {
      c.header('Retry-After', String(rate.retryAfterSec));
      throw new AppError(429, 'RATE_LIMITED', 'Too many signup attempts. Please wait.');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid signup input',
        parsed.error.flatten()
      );
    }

    const email = parsed.data.email.toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const now = new Date().toISOString();
    const userId = newId();
    const passwordHash = hashPassword(parsed.data.password);

    const rawSessionToken = newToken(32);
    const tokenHash = hashSessionToken(rawSessionToken);
    const csrfToken = newToken(24);
    const sessionId = newId();
    const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SEC * 1000).toISOString();

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, password_hash, locale, theme, settings_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'system', ?, ?, ?)`
      ).run(
        userId,
        email,
        passwordHash,
        parsed.data.locale,
        JSON.stringify(DEFAULT_USER_SETTINGS),
        now,
        now
      );

      db.prepare(
        `INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(sessionId, userId, tokenHash, csrfToken, expiresAt, now);
    });

    const secure = isRequestSecure(c.req.header('x-forwarded-proto'), config.appUrl);
    setCookie(c, SESSION_COOKIE, rawSessionToken, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_SEC,
    });
    setCookie(c, CSRF_COOKIE, csrfToken, {
      httpOnly: false,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_SEC,
    });

    const userRow = queryOne<DbUserRow>(db, 'SELECT * FROM users WHERE id = ?', userId)!;
    return c.json({ user: mapUserRow(userRow), csrfToken }, 201);
  });

  router.post('/login', async (c) => {
    const { config, db, authLimiter, loginLockout } = c.get('services');
    const ip = getClientIp(c);
    const rate = authLimiter.check(`login:${ip}`);
    if (!rate.allowed) {
      c.header('Retry-After', String(rate.retryAfterSec));
      throw new AppError(429, 'RATE_LIMITED', 'Too many login attempts. Please wait.');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Valid email and password are required');
    }

    const email = parsed.data.email.toLowerCase();
    const lockKey = `${ip}:${email}`;
    const lock = loginLockout.isLocked(lockKey);
    if (lock.locked) {
      c.header('Retry-After', String(lock.retryAfterSec));
      throw new AppError(
        429,
        'ACCOUNT_LOCKED',
        `Too many failed login attempts. Try again in ${lock.retryAfterSec}s.`
      );
    }

    const userRow = queryOne<DbUserRow>(db, 'SELECT * FROM users WHERE email = ?', email);

    if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
      loginLockout.recordFailure(lockKey);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    loginLockout.reset(lockKey);

    const now = new Date().toISOString();
    const rawSessionToken = newToken(32);
    const tokenHash = hashSessionToken(rawSessionToken);
    const csrfToken = newToken(24);
    const sessionId = newId();
    const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SEC * 1000).toISOString();

    db.prepare(
      `INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(sessionId, userRow.id, tokenHash, csrfToken, expiresAt, now);

    const secure = isRequestSecure(c.req.header('x-forwarded-proto'), config.appUrl);
    setCookie(c, SESSION_COOKIE, rawSessionToken, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_SEC,
    });
    setCookie(c, CSRF_COOKIE, csrfToken, {
      httpOnly: false,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_SEC,
    });

    return c.json({ user: mapUserRow(userRow), csrfToken });
  });

  router.post('/logout', requireAuth, (c) => {
    const { db } = c.get('services');
    const sessionId = c.get('sessionId');
    if (sessionId) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    }
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    deleteCookie(c, CSRF_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  router.post('/forgot-password', async (c) => {
    const { config, db, authLimiter, sentEmails } = c.get('services');
    if (!config.smtpHost) {
      throw new AppError(
        400,
        'SMTP_NOT_CONFIGURED',
        'Password reset by email is not configured on this server'
      );
    }

    const ip = getClientIp(c);
    const rate = authLimiter.check(`forgot:${ip}`);
    if (!rate.allowed) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many reset requests');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = forgotPasswordSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Valid email is required');
    }

    const email = parsed.data.email.toLowerCase();
    const userRow = queryOne<{ id: string; email: string }>(
      db,
      'SELECT id, email FROM users WHERE email = ?',
      email
    );

    if (userRow) {
      const rawToken = newToken(24);
      const tokenHash = hashSessionToken(rawToken);
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      db.prepare(
        `INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(newId(), userRow.id, tokenHash, expiresAt, now);

      const resetLink = `${config.appUrl.replace(/\/+$/, '')}/login?resetToken=${encodeURIComponent(rawToken)}`;
      sentEmails.push({
        to: userRow.email,
        subject: 'StudyShelf Password Reset',
        text: `Reset your StudyShelf password using this link (valid for 1 hour): ${resetLink}`,
      });
    }

    // Always return generic success to avoid email enumeration
    return c.json({ ok: true });
  });

  router.post('/reset-password', async (c) => {
    const { config, db } = c.get('services');
    if (!config.smtpHost) {
      throw new AppError(400, 'SMTP_NOT_CONFIGURED', 'Password reset is not enabled');
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = resetPasswordSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid reset input'
      );
    }

    const tokenHash = hashSessionToken(parsed.data.token);
    const resetRow = queryOne<{
      id: string;
      user_id: string;
      expires_at: string;
      used_at: string | null;
    }>(
      db,
      'SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?',
      tokenHash
    );

    if (
      !resetRow ||
      resetRow.used_at ||
      new Date(resetRow.expires_at).getTime() <= Date.now()
    ) {
      throw new AppError(400, 'INVALID_RESET_TOKEN', 'Reset token is invalid or expired');
    }

    const now = new Date().toISOString();
    const newHash = hashPassword(parsed.data.password);

    withTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        newHash,
        now,
        resetRow.user_id
      );
      db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(
        now,
        resetRow.id
      );
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(resetRow.user_id);
    });

    return c.json({ ok: true });
  });

  router.patch('/preferences', requireAuth, async (c) => {
    const { db } = c.get('services');
    const user = c.get('user');

    const body = await c.req.json().catch(() => ({}));
    const parsed = userPreferencesSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid preferences payload');
    }

    const nextLocale = parsed.data.locale ?? user.locale;
    const nextTheme = parsed.data.theme ?? user.theme;
    const nextSettings = {
      ...user.settings,
      ...(parsed.data.settings ?? {}),
    };
    const now = new Date().toISOString();

    db.prepare(
      'UPDATE users SET locale = ?, theme = ?, settings_json = ?, updated_at = ? WHERE id = ?'
    ).run(nextLocale, nextTheme, JSON.stringify(nextSettings), now, user.id);

    const updatedRow = queryOne<DbUserRow>(db, 'SELECT * FROM users WHERE id = ?', user.id)!;
    return c.json({ user: mapUserRow(updatedRow) });
  });

  router.delete('/account', requireAuth, async (c) => {
    const { config, db, storage } = c.get('services');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));

    if (config.authMode === 'standard') {
      const password = typeof body.password === 'string' ? body.password : '';
      const row = queryOne<{ password_hash: string }>(
        db,
        'SELECT password_hash FROM users WHERE id = ?',
        user.id
      );
      if (!row || !verifyPassword(password, row.password_hash)) {
        throw new AppError(401, 'INVALID_PASSWORD', 'Please enter your current password to confirm account deletion');
      }
    }

    const fileRows = queryAll<{ storage_key: string; preview_key: string | null }>(
      db,
      'SELECT storage_key, preview_key FROM files WHERE user_id = ?',
      user.id
    );

    withTransaction(db, () => {
      db.prepare('DELETE FROM chunks_fts WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    });

    for (const f of fileRows) {
      await storage.delete(f.storage_key).catch(() => undefined);
      if (f.preview_key) {
        await storage.delete(f.preview_key).catch(() => undefined);
      }
    }

    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    deleteCookie(c, CSRF_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  return router;
}
