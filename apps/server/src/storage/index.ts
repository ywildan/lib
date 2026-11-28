import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ServerConfig } from '../config.js';

export interface StoredRange {
  data: Buffer;
  totalSize: number;
}

export interface StorageAdapter {
  put(key: string, data: Buffer, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  getRange(key: string, start: number, end: number): Promise<StoredRange | null>;
  stat(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
}

function normalizeStorageKey(key: string): string {
  const normalized = key.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/');
  if (
    !normalized ||
    segments.some((part) => !part || part === '.' || part === '..') ||
    normalized.includes('\0')
  ) {
    throw new Error('Invalid storage key');
  }
  return normalized;
}

class LocalStorageAdapter implements StorageAdapter {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private resolve(key: string): string {
    const safeKey = normalizeStorageKey(key);
    const result = path.resolve(this.root, ...safeKey.split('/'));
    if (result !== this.root && !result.startsWith(`${this.root}${path.sep}`)) {
      throw new Error('Invalid storage key');
    }
    return result;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const destination = this.resolve(key);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const tempPath = `${destination}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(tempPath, data, { flag: 'wx', mode: 0o600 });
      await fs.rename(tempPath, destination);
    } finally {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
    }
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.resolve(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async getRange(key: string, start: number, end: number): Promise<StoredRange | null> {
    const filePath = this.resolve(key);
    let handle;
    try {
      handle = await fs.open(filePath, 'r');
      const stat = await handle.stat();
      const safeStart = Math.max(0, Math.min(Math.trunc(start), Math.max(0, stat.size - 1)));
      const safeEnd = Math.max(safeStart, Math.min(Math.trunc(end), Math.max(0, stat.size - 1)));
      const length = stat.size === 0 ? 0 : safeEnd - safeStart + 1;
      const data = Buffer.alloc(length);
      if (length) await handle.read(data, 0, length, safeStart);
      return { data, totalSize: stat.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    } finally {
      await handle?.close();
    }
  }

  async stat(key: string): Promise<{ size: number } | null> {
    try {
      const stat = await fs.stat(this.resolve(key));
      return stat.isFile() ? { size: stat.size } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(this.resolve(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function hmac(key: Buffer | string, value: string): Buffer {
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest();
}

function sha256(value: Buffer | string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3Path(key: string): string {
  return key.split('/').map(awsEncode).join('/');
}

interface S3Request {
  method: 'GET' | 'HEAD' | 'PUT' | 'DELETE';
  key: string;
  data?: Buffer;
  contentType?: string;
  range?: string;
}

class S3StorageAdapter implements StorageAdapter {
  private readonly endpoint: URL;
  private readonly bucket: string;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;

  constructor(config: ServerConfig) {
    if (!config.s3Bucket || !config.s3AccessKeyId || !config.s3SecretAccessKey) {
      throw new Error('S3 storage requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY.');
    }
    this.bucket = config.s3Bucket;
    this.region = config.s3Region || 'us-east-1';
    this.accessKeyId = config.s3AccessKeyId;
    this.secretAccessKey = config.s3SecretAccessKey;
    this.endpoint = new URL(
      config.s3Endpoint || `https://s3.${this.region}.amazonaws.com`
    );
    if (!['http:', 'https:'].includes(this.endpoint.protocol)) {
      throw new Error('S3_ENDPOINT must use HTTP or HTTPS.');
    }
  }

  private async request({ method, key, data, contentType, range }: S3Request): Promise<Response> {
    const safeKey = normalizeStorageKey(key);
    const endpointPath = this.endpoint.pathname.replace(/\/+$/, '');
    // Custom endpoints (MinIO, R2 gateway, etc.) use path-style bucket addressing.
    const canonicalPath = `${endpointPath}/${awsEncode(this.bucket)}/${encodeS3Path(safeKey)}`;
    const url = new URL(this.endpoint.origin);
    url.pathname = canonicalPath;

    const body = data ?? Buffer.alloc(0);
    const payloadHash = sha256(body);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (method === 'PUT') headers['content-type'] = contentType || 'application/octet-stream';
    if (range) headers.range = range;

    const signedHeaders = Object.keys(headers).sort().join(';');
    const canonicalHeaders = Object.keys(headers)
      .sort()
      .map((name) => `${name}:${headers[name].trim().replace(/\s+/g, ' ')}\n`)
      .join('');
    const canonicalRequest = [
      method,
      url.pathname,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256(canonicalRequest),
    ].join('\n');
    const dateKey = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const regionKey = hmac(dateKey, this.region);
    const serviceKey = hmac(regionKey, 's3');
    const signingKey = hmac(serviceKey, 'aws4_request');
    const signature = hmac(signingKey, stringToSign).toString('hex');
    headers.authorization =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const requestHeaders = new Headers();
    for (const [name, value] of Object.entries(headers)) {
      if (name !== 'host') requestHeaders.set(name, value);
    }
    return fetch(url, {
      method,
      headers: requestHeaders,
      body: method === 'PUT' ? new Uint8Array(body) : undefined,
    });
  }

  async put(key: string, data: Buffer, contentType?: string): Promise<void> {
    const response = await this.request({ method: 'PUT', key, data, contentType });
    if (!response.ok) throw new Error(`S3 object upload failed (HTTP ${response.status}).`);
  }

  async get(key: string): Promise<Buffer | null> {
    const response = await this.request({ method: 'GET', key });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`S3 object download failed (HTTP ${response.status}).`);
    return Buffer.from(await response.arrayBuffer());
  }

  async getRange(key: string, start: number, end: number): Promise<StoredRange | null> {
    const response = await this.request({
      method: 'GET',
      key,
      range: `bytes=${Math.max(0, Math.trunc(start))}-${Math.max(0, Math.trunc(end))}`,
    });
    if (response.status === 404) return null;
    if (!response.ok && response.status !== 206) {
      throw new Error(`S3 ranged download failed (HTTP ${response.status}).`);
    }
    const contentRange = response.headers.get('content-range') || '';
    const totalSize = Number.parseInt(contentRange.split('/')[1] || '', 10);
    if (!Number.isFinite(totalSize)) {
      throw new Error('S3 storage did not return a valid Content-Range header.');
    }
    return { data: Buffer.from(await response.arrayBuffer()), totalSize };
  }

  async stat(key: string): Promise<{ size: number } | null> {
    const response = await this.request({ method: 'HEAD', key });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`S3 object metadata request failed (HTTP ${response.status}).`);
    const size = Number.parseInt(response.headers.get('content-length') || '', 10);
    if (!Number.isFinite(size)) throw new Error('S3 storage returned an invalid object size.');
    return { size };
  }

  async delete(key: string): Promise<void> {
    const response = await this.request({ method: 'DELETE', key });
    if (!response.ok && response.status !== 404) {
      throw new Error(`S3 object deletion failed (HTTP ${response.status}).`);
    }
  }
}

export function createStorageAdapter(config: ServerConfig): StorageAdapter {
  if (config.storageDriver === 's3') return new S3StorageAdapter(config);
  return new LocalStorageAdapter(config.storagePath);
}
