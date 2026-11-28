import crypto from 'node:crypto';

export interface PageTextInput {
  pageNo: number;
  heading?: string;
  text: string;
}

export interface TextChunkOutput {
  pageNo: number;
  heading: string;
  text: string;
  tokenCount: number;
  contentHash: string;
}

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function hashText(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
}

/**
 * Splits extracted pages/slides into ~500-800 token chunks (~2000-3000 chars)
 * with ~10% overlap while respecting slide/page and paragraph boundaries (FR-AI-21).
 */
export function chunkDocumentPages(
  pages: PageTextInput[],
  options?: { targetTokens?: number; overlapTokens?: number }
): TextChunkOutput[] {
  const targetChars = (options?.targetTokens ?? 600) * 4;
  const overlapChars = (options?.overlapTokens ?? 60) * 4;
  const chunks: TextChunkOutput[] = [];

  for (const page of pages) {
    const normalized = page.text.replace(/\r\n/g, '\n').trim();
    if (!normalized) continue;

    const defaultHeading =
      page.heading?.trim() ||
      extractFirstHeading(normalized) ||
      `Page ${page.pageNo}`;

    if (normalized.length <= targetChars * 1.25) {
      chunks.push({
        pageNo: page.pageNo,
        heading: defaultHeading,
        text: normalized,
        tokenCount: estimateTokenCount(normalized),
        contentHash: hashText(`${page.pageNo}:${normalized}`),
      });
      continue;
    }

    // Split long page by paragraphs/sentences with ~10% overlap
    let cursor = 0;
    while (cursor < normalized.length) {
      let end = Math.min(cursor + targetChars, normalized.length);
      if (end < normalized.length) {
        const breakNewline = normalized.lastIndexOf('\n\n', end);
        const breakLine = normalized.lastIndexOf('\n', end);
        const breakSentence = normalized.lastIndexOf('. ', end);
        if (breakNewline > cursor + targetChars * 0.5) {
          end = breakNewline;
        } else if (breakLine > cursor + targetChars * 0.5) {
          end = breakLine;
        } else if (breakSentence > cursor + targetChars * 0.5) {
          end = breakSentence + 1;
        }
      }

      const slice = normalized.slice(cursor, end).trim();
      if (slice) {
        chunks.push({
          pageNo: page.pageNo,
          heading: extractFirstHeading(slice) || defaultHeading,
          text: slice,
          tokenCount: estimateTokenCount(slice),
          contentHash: hashText(`${page.pageNo}:${cursor}:${slice}`),
        });
      }

      if (end >= normalized.length) break;
      cursor = Math.max(cursor + 1, end - overlapChars);
    }
  }

  return chunks;
}

function extractFirstHeading(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return '';
  const first = lines[0].replace(/^#+\s*/, '').trim();
  return first.slice(0, 120);
}
