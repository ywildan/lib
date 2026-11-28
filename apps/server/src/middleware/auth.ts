import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { DEFAULT_USER_SETTINGS, type User, type UserSettings } from '@studyshelf/shared';
import type { AppEnv } from '../context.js';
import { queryOne, type AppDatabase } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/id.js';
import { hashPassword } from '../lib/password.js';

export const SESSION_COOKIE = 'studyshelf_session';
export const CSRF_COOKIE = 'studyshelf_csrf';

export interface DbUserRow {
  id: string;
  email: string;
  password_hash: string;
  locale: string;
  theme: string;
  settings_json: string;
  created_at: string;
  updated_at: string;
}

export function mapUserRow(row: DbUserRow): User {
  let parsedSettings: Partial<UserSettings> = {};
  try {
    parsedSettings = JSON.parse(row.settings_json || '{}') as Partial<UserSettings>;
  } catch {
    parsedSettings = {};
  }
  return {
    id: row.id,
    email: row.email,
    locale: row.locale === 'id' ? 'id' : 'en',
    theme: row.theme === 'light' || row.theme === 'dark' ? row.theme : 'system',
    settings: {
      ...DEFAULT_USER_SETTINGS,
      ...parsedSettings,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function ensureSingleUser(db: AppDatabase): User {
  const email = 'local@studyshelf.local';
  const existing = queryOne<DbUserRow>(db, 'SELECT * FROM users WHERE email = ?', email);
  if (existing) {
    return mapUserRow(existing);
  }
  const now = new Date().toISOString();
  const id = newId();
  const passwordHash = hashPassword(crypto.randomBytes(24).toString('hex'));
  db.prepare(
    `INSERT INTO users (id, email, password_hash, locale, theme, settings_json, created_at, updated_at)
     VALUES (?, ?, ?, 'en', 'system', ?, ?, ?)`
  ).run(id, email, passwordHash, JSON.stringify(DEFAULT_USER_SETTINGS), now, now);

  const created = queryOne<DbUserRow>(db, 'SELECT * FROM users WHERE id = ?', id)!;
  return mapUserRow(created);
}

export function resolveOptionalSession(c: Context<AppEnv>): {
  user: User | null;
  sessionId?: string;
  csrfToken?: string;
} {
  const { config, db } = c.get('services');
  if (config.authMode === 'none') {
    const user = ensureSingleUser(db);
    return { user, csrfToken: 'single-user-mode' };
  }

  const rawToken = getCookie(c, SESSION_COOKIE);
  if (!rawToken) return { user: null };

  const tokenHash = hashSessionToken(rawToken);
  const sessionRow = queryOne<{
    id: string;
    user_id: string;
    csrf_token: string;
    expires_at: string;
  }>(db, 'SELECT id, user_id, csrf_token, expires_at FROM sessions WHERE token_hash = ?', tokenHash);

  if (!sessionRow) return { user: null };

  if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionRow.id);
    return { user: null };
  }

  const userRow = queryOne<DbUserRow>(db, 'SELECT * FROM users WHERE id = ?', sessionRow.user_id);
  if (!userRow) return { user: null };

  return {
    user: mapUserRow(userRow),
    sessionId: sessionRow.id,
    csrfToken: sessionRow.csrf_token,
  };
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { config } = c.get('services');
  const resolved = resolveOptionalSession(c);
  if (!resolved.user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  }

  const method = c.req.method.toUpperCase();
  const isMutating =
    method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';

  if (isMutating && config.authMode === 'standard' && resolved.csrfToken) {
    const headerCsrf = c.req.header('x-csrf-token') || '';
    const expectedBuf = Buffer.from(resolved.csrfToken, 'utf8');
    const actualBuf = Buffer.from(headerCsrf, 'utf8');
    if (
      expectedBuf.length !== actualBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, actualBuf)
    ) {
      throw new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token');
    }
  }

  c.set('user', resolved.user);
  if (resolved.sessionId) c.set('sessionId', resolved.sessionId);
  if (resolved.csrfToken) c.set('csrfToken', resolved.csrfToken);
  await next();
};
