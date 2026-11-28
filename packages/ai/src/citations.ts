import type { Citation } from '@studyshelf/shared';

export interface CitableItemEntry {
  itemId: string;
  courseId: string;
  meetingId: string;
  meetingNumber: number;
  itemTitle: string;
  filename: string;
  pageCount: number;
}

const CITATION_REGEX =
  /\[(?:W(\d{1,2})|General)\s*[·•|-]\s*(Slide|Page|S|P)\s*(\d{1,4})\s*[·•|-]\s*([^\]]+)\]/gi;

export function extractAndValidateCitations(
  contentMd: string,
  catalog: CitableItemEntry[]
): {
  cleanedContentMd: string;
  citations: Citation[];
} {
  const citations: Citation[] = [];
  const seenKey = new Set<string>();

  const cleanedContentMd = contentMd.replace(
    CITATION_REGEX,
    (fullMatch, rawWeek: string | undefined, rawKind: string, rawPage: string, rawFile: string) => {
      const meetingNumber = rawWeek !== undefined ? Number.parseInt(rawWeek, 10) : 0;
      const pageNo = Number.parseInt(rawPage, 10);
      const fileQuery = rawFile.trim().toLowerCase();
      const pageKind: 'Slide' | 'Page' = rawKind.toLowerCase().startsWith('s')
        ? 'Slide'
        : 'Page';

      // Match item in catalog: prefer exact meeting + filename/title match, then filename/title match
      const candidates = catalog.filter((entry) => {
        const fn = entry.filename.toLowerCase();
        const tt = entry.itemTitle.toLowerCase();
        return (
          fn === fileQuery ||
          tt === fileQuery ||
          fn.includes(fileQuery) ||
          fileQuery.includes(fn) ||
          tt.includes(fileQuery)
        );
      });

      const matched =
        candidates.find((c) => c.meetingNumber === meetingNumber) ?? candidates[0];

      if (!matched || pageNo < 1 || pageNo > Math.max(1, matched.pageCount)) {
        // Invalid/hallucinated citation: remove or flag per Flow C acceptance criteria
        return '';
      }

      const canonicalRaw = `[W${matched.meetingNumber} · ${pageKind} ${pageNo} · ${matched.filename}]`;
      const dedupKey = `${matched.itemId}:${pageNo}`;
      if (!seenKey.has(dedupKey)) {
        seenKey.add(dedupKey);
        citations.push({
          id: `${matched.itemId}-p${pageNo}`,
          raw: canonicalRaw,
          courseId: matched.courseId,
          meetingId: matched.meetingId,
          meetingNumber: matched.meetingNumber,
          itemId: matched.itemId,
          itemTitle: matched.itemTitle,
          filename: matched.filename,
          pageNo,
          pageKind,
          valid: true,
        });
      }

      return canonicalRaw;
    }
  );

  return {
    cleanedContentMd: cleanedContentMd.replace(/  +\./g, '.').trim(),
    citations,
  };
}
