import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Hono } from 'hono';
import { loadConfig, type ServerConfig } from './config.js';
import type { AppEnv, AppServices } from './context.js';
import { openDatabase, type AppDatabase } from './db/index.js';
import { AppError } from './lib/errors.js';
import { LoginLockoutTracker, SlidingWindowLimiter } from './lib/rate-limit.js';
import { requireAuth } from './middleware/auth.js';
import { createAiRoutes } from './routes/ai.js';
import { createAuthRoutes } from './routes/auth.js';
import { createCourseRoutes } from './routes/courses.js';
import { createDeadlineRoutes, handleDeadlinesIcs } from './routes/deadlines.js';
import { createFileRoutes } from './routes/files.js';
import { createItemRoutes } from './routes/items.js';
import { createMeetingRoutes } from './routes/meetings.js';
import { createSearchRoutes } from './routes/search.js';
import { createUploadRoutes } from './routes/uploads.js';
import { drainPendingJobs } from './services/jobs.js';
import { createStorageAdapter, type StorageAdapter } from './storage/index.js';

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE_EXTS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.webmanifest',
  '.svg',
]);

export interface CreateAppOptions {
  config?: Partial<ServerConfig>;
  db?: AppDatabase;
  storage?: StorageAdapter;
  webDistDir?: string;
}

export function createApp(options: CreateAppOptions = {}): {
  app: Hono<AppEnv>;
  services: AppServices;
  flushJobs: () => Promise<number>;
  close: () => void;
} {
  const config = loadConfig(options.config);
  const db = options.db ?? openDatabase(config.databaseUrl);
  const storage = options.storage ?? createStorageAdapter(config);

  let workerRunning = false;
  let closed = false;

  const services: AppServices = {
    config,
    db,
    storage,
    authLimiter: new SlidingWindowLimiter(config.rateLimitAuthPerMin),
    uploadLimiter: new SlidingWindowLimiter(config.rateLimitUploadPerMin),
    aiLimiter: new SlidingWindowLimiter(config.rateLimitAiPerMin),
    loginLockout: new LoginLockoutTracker(),
    sentEmails: [],
  };

  const runWorker = async (): Promise<number> => {
    if (closed || workerRunning) return 0;
    workerRunning = true;
    try {
      return await drainPendingJobs(services);
    } catch {
      return 0;
    } finally {
      workerRunning = false;
    }
  };

  services.triggerJobWorker = () => {
    setImmediate(() => {
      void runWorker();
    });
  };

  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    c.set('services', services);
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (c.req.header('x-forwarded-proto') === 'https' || config.appUrl.startsWith('https://')) {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (!c.req.path.startsWith('/api/files/')) {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http:; object-src 'none'; base-uri 'self';"
      );
    }
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details !== undefined ? { details: err.details } : {}),
          },
        },
        err.status
      );
    }
    console.error('[server error]', err instanceof Error ? err.message : 'Unknown error');
    return c.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected error occurred',
        },
      },
      500
    );
  });

  app.get('/api/health', (c) => {
    return c.json({
      status: 'ok',
      version: '1.0.0',
      authMode: config.authMode,
      timestamp: new Date().toISOString(),
    });
  });

  app.route('/api/auth', createAuthRoutes());
  app.route('/api/courses', createCourseRoutes());
  app.route('/api/meetings', createMeetingRoutes());
  app.route('/api/items', createItemRoutes());
  app.route('/api/uploads', createUploadRoutes());
  app.route('/api/files', createFileRoutes());
  app.route('/api/search', createSearchRoutes());
  app.route('/api/ai', createAiRoutes());
  app.route('/api/deadlines', createDeadlineRoutes());
  app.get('/api/deadlines.ics', requireAuth, handleDeadlinesIcs);

  app.all('/api/*', (c) => {
    return c.json(
      {
        error: {
          code: 'NOT_FOUND',
          message: `API route not found: ${c.req.method} ${c.req.path}`,
        },
      },
      404
    );
  });

  // Serve built frontend SPA with Brotli/gzip compression & immutable caching (NFR-PERF-07)
  const webDistDir =
    options.webDistDir ?? path.resolve(process.cwd(), 'apps/web/dist');

  app.get('*', (c) => {
    if (!fs.existsSync(webDistDir)) {
      return c.text('StudyShelf API running. Build apps/web for UI.', 200);
    }

    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const normalizedRel = reqPath.replace(/^\/+/, '').replace(/\.\./g, '');
    let candidate = path.resolve(webDistDir, normalizedRel);
    let isImmutableAsset = normalizedRel.startsWith('assets/');

    if (
      !candidate.startsWith(path.resolve(webDistDir)) ||
      !fs.existsSync(candidate) ||
      fs.statSync(candidate).isDirectory()
    ) {
      candidate = path.resolve(webDistDir, 'index.html');
      isImmutableAsset = false;
      if (!fs.existsSync(candidate)) {
        return c.notFound();
      }
    }

    const ext = path.extname(candidate).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
    const raw = fs.readFileSync(candidate);

    const headers = new Headers();
    headers.set('Content-Type', contentType);
    if (isImmutableAsset) {
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      headers.set('Cache-Control', 'no-cache');
    }

    const acceptEnc = c.req.header('accept-encoding') || '';
    if (COMPRESSIBLE_EXTS.has(ext) && raw.length > 512) {
      headers.set('Vary', 'Accept-Encoding');
      if (acceptEnc.includes('br')) {
        const compressed = zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
        });
        headers.set('Content-Encoding', 'br');
        return new Response(compressed, { status: 200, headers });
      }
      if (acceptEnc.includes('gzip')) {
        const compressed = zlib.gzipSync(raw, { level: 6 });
        headers.set('Content-Encoding', 'gzip');
        return new Response(compressed, { status: 200, headers });
      }
    }

    return new Response(raw, { status: 200, headers });
  });

  return {
    app,
    services,
    flushJobs: runWorker,
    close: () => {
      closed = true;
      db.close();
    },
  };
}
