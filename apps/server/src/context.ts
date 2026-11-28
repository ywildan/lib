import type { User } from '@studyshelf/shared';
import type { ServerConfig } from './config.js';
import type { AppDatabase } from './db/index.js';
import type { StorageAdapter } from './storage/index.js';
import type { LoginLockoutTracker, SlidingWindowLimiter } from './lib/rate-limit.js';

export interface AppServices {
  config: ServerConfig;
  db: AppDatabase;
  storage: StorageAdapter;
  authLimiter: SlidingWindowLimiter;
  uploadLimiter: SlidingWindowLimiter;
  aiLimiter: SlidingWindowLimiter;
  loginLockout: LoginLockoutTracker;
  sentEmails: Array<{ to: string; subject: string; text: string }>;
  triggerJobWorker?: () => void;
}

export interface AppEnv {
  Variables: {
    services: AppServices;
    user: User;
    sessionId?: string;
    csrfToken?: string;
  };
}
