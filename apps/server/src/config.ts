import path from 'node:path';

export interface ServerConfig {
  port: number;
  host: string;
  appUrl: string;
  databaseUrl: string;
  storageDriver: 'local' | 's3';
  storagePath: string;
  s3Endpoint?: string;
  s3Bucket?: string;
  s3Region?: string;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  secretKey: string;
  authMode: 'standard' | 'none';
  smtpHost?: string;
  smtpPort: number;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom: string;
  maxUploadMb: number;
  userQuotaMb: number;
  allowPrivateAiUrls: boolean;
  libreofficeUrl?: string;
  rateLimitAuthPerMin: number;
  rateLimitUploadPerMin: number;
  rateLimitAiPerMin: number;
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const env = process.env;
  return {
    port: overrides.port ?? Number.parseInt(env.PORT || '3000', 10),
    host: overrides.host ?? (env.HOST || '0.0.0.0'),
    appUrl: overrides.appUrl ?? (env.APP_URL || 'http://localhost:3000'),
    databaseUrl:
      overrides.databaseUrl ??
      (env.DATABASE_URL || path.resolve(process.cwd(), 'data/studyshelf.db')),
    storageDriver:
      overrides.storageDriver ?? (env.STORAGE_DRIVER === 's3' ? 's3' : 'local'),
    storagePath:
      overrides.storagePath ??
      (env.STORAGE_PATH || path.resolve(process.cwd(), 'data/storage')),
    s3Endpoint: overrides.s3Endpoint ?? env.S3_ENDPOINT,
    s3Bucket: overrides.s3Bucket ?? env.S3_BUCKET,
    s3Region: overrides.s3Region ?? (env.S3_REGION || 'auto'),
    s3AccessKeyId: overrides.s3AccessKeyId ?? env.S3_ACCESS_KEY_ID,
    s3SecretAccessKey: overrides.s3SecretAccessKey ?? env.S3_SECRET_ACCESS_KEY,
    secretKey:
      overrides.secretKey ??
      (env.SECRET_KEY || 'dev-only-secret-key-change-in-production-32chars'),
    authMode: overrides.authMode ?? (env.AUTH_MODE === 'none' ? 'none' : 'standard'),
    smtpHost: overrides.smtpHost ?? (env.SMTP_HOST || undefined),
    smtpPort: overrides.smtpPort ?? Number.parseInt(env.SMTP_PORT || '587', 10),
    smtpUser: overrides.smtpUser ?? env.SMTP_USER,
    smtpPass: overrides.smtpPass ?? env.SMTP_PASS,
    smtpFrom: overrides.smtpFrom ?? (env.SMTP_FROM || 'noreply@studyshelf.local'),
    maxUploadMb: overrides.maxUploadMb ?? Number.parseInt(env.MAX_UPLOAD_MB || '50', 10),
    userQuotaMb: overrides.userQuotaMb ?? Number.parseInt(env.USER_QUOTA_MB || '2048', 10),
    allowPrivateAiUrls:
      overrides.allowPrivateAiUrls ?? env.ALLOW_PRIVATE_AI_URLS === 'true',
    libreofficeUrl: overrides.libreofficeUrl ?? (env.LIBREOFFICE_URL || undefined),
    rateLimitAuthPerMin:
      overrides.rateLimitAuthPerMin ??
      Number.parseInt(env.RATE_LIMIT_AUTH_PER_MIN || '20', 10),
    rateLimitUploadPerMin:
      overrides.rateLimitUploadPerMin ??
      Number.parseInt(env.RATE_LIMIT_UPLOAD_PER_MIN || '60', 10),
    rateLimitAiPerMin:
      overrides.rateLimitAiPerMin ??
      Number.parseInt(env.RATE_LIMIT_AI_PER_MIN || '30', 10),
  };
}
