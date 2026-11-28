import JSZip from 'jszip';
import { getExtension, isSupportedExtension } from '@studyshelf/shared';

export interface MagicValidationResult {
  valid: boolean;
  ext: string;
  mime: string;
  reason?: string;
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWithBytes(buf: Uint8Array, sig: number[]): boolean {
  if (buf.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[i] !== sig[i]) return false;
  }
  return true;
}

/**
 * Validates uploaded file content by magic bytes (FR-UP-02), not just extension.
 */
export async function validateFileMagicBytes(
  filename: string,
  buffer: Uint8Array
): Promise<MagicValidationResult> {
  const ext = getExtension(filename);
  if (!isSupportedExtension(filename)) {
    return {
      valid: false,
      ext,
      mime: 'application/octet-stream',
      reason: `Unsupported file extension "${ext || 'none'}"`,
    };
  }

  if (buffer.length === 0) {
    return { valid: false, ext, mime: 'application/octet-stream', reason: 'File is empty' };
  }

  if (ext === '.pdf') {
    // PDF header %PDF- (allow leading whitespace/BOM in first 1024 bytes per PDF spec, usually at 0)
    const head = Buffer.from(buffer.subarray(0, Math.min(buffer.length, 1024))).toString('latin1');
    if (!head.includes('%PDF-')) {
      return {
        valid: false,
        ext,
        mime: 'application/pdf',
        reason: 'File content is not a valid PDF document (missing %PDF- signature)',
      };
    }
    return { valid: true, ext, mime: 'application/pdf' };
  }

  if (ext === '.pptx' || ext === '.docx' || ext === '.xlsx') {
    if (!startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04])) {
      return {
        valid: false,
        ext,
        mime: 'application/octet-stream',
        reason: `File is not a valid OOXML archive (${ext})`,
      };
    }
    try {
      const zip = await JSZip.loadAsync(buffer);
      const names = Object.keys(zip.files);
      if (ext === '.pptx' && !names.some((n) => n.startsWith('ppt/'))) {
        return { valid: false, ext, mime: 'application/octet-stream', reason: 'Invalid PPTX structure' };
      }
      if (ext === '.docx' && !names.some((n) => n.startsWith('word/'))) {
        return { valid: false, ext, mime: 'application/octet-stream', reason: 'Invalid DOCX structure' };
      }
      if (ext === '.xlsx' && !names.some((n) => n.startsWith('xl/'))) {
        return { valid: false, ext, mime: 'application/octet-stream', reason: 'Invalid XLSX structure' };
      }
      const mimeMap: Record<string, string> = {
        '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
      return { valid: true, ext, mime: mimeMap[ext] };
    } catch {
      return {
        valid: false,
        ext,
        mime: 'application/octet-stream',
        reason: `Corrupt or unreadable ${ext.toUpperCase()} archive`,
      };
    }
  }

  if (ext === '.ppt' || ext === '.doc') {
    if (!startsWithBytes(buffer, OLE2_MAGIC)) {
      return {
        valid: false,
        ext,
        mime: 'application/octet-stream',
        reason: `File is not a valid legacy Office document (${ext})`,
      };
    }
    return {
      valid: true,
      ext,
      mime: ext === '.ppt' ? 'application/vnd.ms-powerpoint' : 'application/msword',
    };
  }

  if (ext === '.png') {
    if (!startsWithBytes(buffer, PNG_MAGIC)) {
      return { valid: false, ext, mime: 'image/png', reason: 'Invalid PNG signature' };
    }
    return { valid: true, ext, mime: 'image/png' };
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    if (!startsWithBytes(buffer, [0xff, 0xd8, 0xff])) {
      return { valid: false, ext, mime: 'image/jpeg', reason: 'Invalid JPEG signature' };
    }
    return { valid: true, ext: '.jpg', mime: 'image/jpeg' };
  }

  if (ext === '.webp') {
    const isRiff = startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46]);
    const isWebp =
      buffer.length >= 12 &&
      buffer[8] === 0x57 &&
      buffer[9] === 0x45 &&
      buffer[10] === 0x42 &&
      buffer[11] === 0x50;
    if (!isRiff || !isWebp) {
      return { valid: false, ext, mime: 'image/webp', reason: 'Invalid WebP signature' };
    }
    return { valid: true, ext, mime: 'image/webp' };
  }

  if (ext === '.txt' || ext === '.md') {
    const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
    for (let i = 0; i < sample.length; i++) {
      if (sample[i] === 0x00) {
        return {
          valid: false,
          ext,
          mime: 'text/plain',
          reason: 'Binary content detected in plain-text file',
        };
      }
    }
    return {
      valid: true,
      ext,
      mime: ext === '.md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
    };
  }

  return { valid: false, ext, mime: 'application/octet-stream', reason: 'Unsupported type' };
}
