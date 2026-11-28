import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.js';
import { createStorageAdapter } from './storage/index.js';

describe('disk and S3-compatible storage adapters', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
    tempDirs.length = 0;
  });

  it('stores, ranges, stats, and safely deletes local objects', async () => {
    const storagePath = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    tempDirs.push(storagePath);
    const storage = createStorageAdapter(loadConfig({ storagePath }));

    await storage.put('user-1/files/lecture.txt', Buffer.from('hello world'), 'text/plain');
    expect((await storage.get('user-1/files/lecture.txt'))?.toString()).toBe('hello world');
    expect(await storage.stat('user-1/files/lecture.txt')).toEqual({ size: 11 });
    expect(await storage.getRange('user-1/files/lecture.txt', 2, 6)).toEqual({
      data: Buffer.from('llo w'),
      totalSize: 11,
    });
    await expect(storage.get('user-1/../outside.txt')).rejects.toThrow('Invalid storage key');
    await storage.delete('user-1/files/lecture.txt');
    expect(await storage.get('user-1/files/lecture.txt')).toBeNull();
    expect(await storage.stat('user-1/files/missing.txt')).toBeNull();
  });

  it('signs requests for S3-compatible endpoints and returns ranged object data', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(
        new Response('ell', {
          status: 206,
          headers: { 'Content-Range': 'bytes 1-3/5' },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const storage = createStorageAdapter(
      loadConfig({
        storageDriver: 's3',
        s3Endpoint: 'http://object-store.example:9000',
        s3Bucket: 'studyshelf',
        s3Region: 'us-east-1',
        s3AccessKeyId: 'test-access',
        s3SecretAccessKey: 'test-secret',
      })
    );

    await storage.put('user-1/files/test file.txt', Buffer.from('hello'), 'text/plain');
    const putUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(putUrl.pathname).toBe('/studyshelf/user-1/files/test%20file.txt');
    const putInit = fetchMock.mock.calls[0][1] as RequestInit;
    const putHeaders = new Headers(putInit.headers);
    expect(putHeaders.get('authorization')).toContain(
      'Credential=test-access/20'
    );
    expect(putHeaders.get('x-amz-content-sha256')).toMatch(/^[a-f0-9]{64}$/);
    expect(Buffer.from(putInit.body as Uint8Array).toString()).toBe('hello');

    const range = await storage.getRange('user-1/files/test file.txt', 1, 3);
    expect(range).toEqual({ data: Buffer.from('ell'), totalSize: 5 });
    const rangeInit = fetchMock.mock.calls[1][1] as RequestInit;
    const rangeHeaders = new Headers(rangeInit.headers);
    expect(rangeHeaders.get('range')).toBe('bytes=1-3');
    expect(rangeHeaders.get('authorization')).toContain('SignedHeaders=host;range;');
  });

  it('requires complete S3 credentials before accepting the S3 driver', () => {
    expect(() =>
      createStorageAdapter(
        loadConfig({ storageDriver: 's3', s3Bucket: 'studyshelf' })
      )
    ).toThrow('S3 storage requires');
  });
});
