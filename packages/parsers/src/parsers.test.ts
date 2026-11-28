import { describe, expect, it } from 'vitest';
import {
  chunkDocumentPages,
  createSamplePdfBuffer,
  createSamplePptxBuffer,
  extractDocumentContent,
  validateFileMagicBytes,
} from './index.js';

describe('M2 Document Parsers & Magic Bytes (FR-UP-02, FR-UP-07, NFR-PERF-06)', () => {
  it('validates real PPTX and PDF magic bytes and rejects spoofed files', async () => {
    const pptxBuf = await createSamplePptxBuffer([
      { title: 'ER Model', bullets: ['Entities', 'Relationships'] },
    ]);
    const pdfBuf = createSamplePdfBuffer([
      { title: 'Assignment 1', lines: ['Design an ER diagram for a hospital.'] },
    ]);

    expect((await validateFileMagicBytes('week2.pptx', pptxBuf)).valid).toBe(true);
    expect((await validateFileMagicBytes('tugas1.pdf', pdfBuf)).valid).toBe(true);

    // Spoofed executable disguised as .pdf
    const fakePdf = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    const spoofCheck = await validateFileMagicBytes('malware.pdf', fakePdf);
    expect(spoofCheck.valid).toBe(false);
    expect(spoofCheck.reason).toContain('PDF');
  });

  it('extracts 50-slide PPTX deck with speaker notes in well under 10s (NFR-PERF-06)', async () => {
    const slides = Array.from({ length: 50 }, (_, i) => ({
      title: `Slide ${i + 1}: Database Concept ${i + 1}`,
      bullets: [
        `Primary key constraint rule ${i + 1}`,
        `Foreign key referential integrity ${i + 1}`,
      ],
      notes: i === 4 ? 'Emphasize 3NF dependency preservation for the quiz.' : undefined,
    }));

    const pptxBuf = await createSamplePptxBuffer(slides);
    const t0 = Date.now();
    const res = await extractDocumentContent('Minggu 5 - Normalisasi.pptx', pptxBuf);
    const elapsedMs = Date.now() - t0;

    expect(elapsedMs).toBeLessThan(10_000);
    expect(res.pageCount).toBe(50);
    expect(res.outline).toHaveLength(50);
    expect(res.outline![4].title).toContain('Slide 5');
    expect(res.outline![4].notes).toContain('3NF dependency preservation');

    const chunks = chunkDocumentPages(res.pages);
    expect(chunks.length).toBeGreaterThanOrEqual(50);
  });

  it('extracts multi-page PDF text accurately per page', async () => {
    const pdfBuf = createSamplePdfBuffer([
      { title: 'Page 1: BCNF Overview', lines: ['Boyce-Codd Normal Form eliminates redundancy.'] },
      { title: 'Page 2: Lossless Join', lines: ['Decomposition R1 and R2 must be lossless.'] },
    ]);

    const res = await extractDocumentContent('normalization.pdf', pdfBuf);
    expect(res.pageCount).toBe(2);
    expect(res.pages).toHaveLength(2);
    expect(res.pages[0].text).toContain('Boyce-Codd Normal Form');
    expect(res.pages[1].text).toContain('Lossless Join');
  });
});
