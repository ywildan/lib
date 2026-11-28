import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import mammoth from 'mammoth';
import sanitizeHtml from 'sanitize-html';
import { getExtension, type FileSlideOutline } from '@studyshelf/shared';
import type { PageTextInput } from './chunker.js';

export interface ExtractionResult {
  pageCount: number;
  pages: PageTextInput[];
  outline: FileSlideOutline[] | null;
  htmlContent: string | null;
  scannedEmpty?: boolean;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  trimValues: false,
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function collectTextNodes(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectTextNodes).join('');
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if ('t' in obj) {
      return asArray(obj.t).map(collectTextNodes).join('');
    }
    let acc = '';
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('@_')) continue;
      acc += collectTextNodes(v);
    }
    return acc;
  }
  return '';
}

function extractParagraphLinesFromShape(sp: Record<string, unknown>): {
  isTitle: boolean;
  lines: string[];
} {
  const nvSpPr = sp.nvSpPr as Record<string, unknown> | undefined;
  const nvPr = nvSpPr?.nvPr as Record<string, unknown> | undefined;
  const ph = nvPr?.ph as Record<string, unknown> | undefined;
  const phType = String(ph?.['@_type'] || '').toLowerCase();
  const isTitle = phType === 'title' || phType === 'ctrtitle';

  const txBody = sp.txBody as Record<string, unknown> | undefined;
  const paragraphs = asArray(txBody?.p);
  const lines: string[] = [];

  for (const p of paragraphs) {
    if (!p || typeof p !== 'object') continue;
    const pObj = p as Record<string, unknown>;
    const runs = asArray(pObj.r);
    let line = '';
    if (runs.length > 0) {
      for (const r of runs) {
        line += collectTextNodes(r);
      }
    } else {
      line = collectTextNodes(pObj);
    }
    const trimmed = line.replace(/\s+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
  }

  return { isTitle, lines };
}

async function extractPptx(buffer: Uint8Array): Promise<ExtractionResult> {
  const zip = await JSZip.loadAsync(buffer);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number.parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] || '0', 10);
      const nb = Number.parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] || '0', 10);
      return na - nb;
    });

  const outline: FileSlideOutline[] = [];
  const pages: PageTextInput[] = [];

  for (let idx = 0; idx < slideFiles.length; idx++) {
    const slidePath = slideFiles[idx];
    const slideNum = idx + 1;
    const xmlStr = await zip.files[slidePath].async('string');
    const parsed = xmlParser.parse(xmlStr) as Record<string, unknown>;
    const sld = (parsed.sld ?? parsed) as Record<string, unknown>;
    const cSld = (sld.cSld ?? {}) as Record<string, unknown>;
    const spTree = (cSld.spTree ?? {}) as Record<string, unknown>;

    let title = '';
    const bullets: string[] = [];

    for (const sp of asArray(spTree.sp)) {
      if (!sp || typeof sp !== 'object') continue;
      const { isTitle, lines } = extractParagraphLinesFromShape(
        sp as Record<string, unknown>
      );
      if (isTitle && !title && lines.length > 0) {
        title = lines[0];
        bullets.push(...lines.slice(1));
      } else {
        bullets.push(...lines);
      }
    }

    // Also collect text inside graphicFrame tables (<a:tbl>)
    for (const gf of asArray(spTree.graphicFrame)) {
      const tblText = collectTextNodes(gf).replace(/\s+/g, ' ').trim();
      if (tblText) bullets.push(tblText);
    }

    if (!title && bullets.length > 0) {
      title = bullets[0];
      bullets.shift();
    }

    // Check matching speaker notes
    let notes = '';
    const notePath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
    if (zip.files[notePath]) {
      const noteXml = await zip.files[notePath].async('string');
      const noteParsed = xmlParser.parse(noteXml) as Record<string, unknown>;
      const noteSld = (noteParsed.notes ?? {}) as Record<string, unknown>;
      const noteCSld = (noteSld.cSld ?? {}) as Record<string, unknown>;
      const noteTree = (noteCSld.spTree ?? {}) as Record<string, unknown>;
      const noteLines: string[] = [];
      for (const sp of asArray(noteTree.sp)) {
        if (!sp || typeof sp !== 'object') continue;
        const { lines } = extractParagraphLinesFromShape(sp as Record<string, unknown>);
        for (const l of lines) {
          // Ignore bare slide-number placeholder lines
          if (l !== String(slideNum)) noteLines.push(l);
        }
      }
      notes = noteLines.join('\n').trim();
    }

    const slideHeading = title || `Slide ${slideNum}`;
    const rawParts = [
      title ? `# ${title}` : '',
      ...bullets.map((b) => `- ${b}`),
      notes ? `\nSpeaker Notes:\n${notes}` : '',
    ].filter(Boolean);
    const rawText = rawParts.join('\n').trim();

    outline.push({
      pageNo: slideNum,
      title: slideHeading,
      bullets,
      notes: notes || undefined,
      rawText,
    });

    if (rawText) {
      pages.push({
        pageNo: slideNum,
        heading: slideHeading,
        text: rawText,
      });
    }
  }

  return {
    pageCount: Math.max(1, slideFiles.length),
    pages,
    outline,
    htmlContent: null,
    scannedEmpty: slideFiles.length > 0 && pages.length === 0,
  };
}

async function extractPdf(buffer: Uint8Array): Promise<ExtractionResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
  });

  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (err: unknown) {
    const name = (err as { name?: string })?.name || '';
    const msg = (err as Error)?.message || 'Unable to parse PDF';
    if (name === 'PasswordException' || msg.toLowerCase().includes('password')) {
      throw new Error('Password-protected PDF cannot be indexed');
    }
    throw new Error(`Corrupt or unreadable PDF: ${msg}`);
  }

  try {
    const numPages = doc.numPages || 1;
    const pages: PageTextInput[] = [];
    const outline: FileSlideOutline[] = [];

    for (let p = 1; p <= numPages; p++) {
      const page = await doc.getPage(p);
      const textContent = await page.getTextContent();
      const strings: string[] = [];
      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string') {
          strings.push(item.str);
          if (item.hasEOL) strings.push('\n');
          else strings.push(' ');
        }
      }
      const cleaned = strings
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();

      const lines = cleaned
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const heading = lines[0]?.slice(0, 120) || `Page ${p}`;

      outline.push({
        pageNo: p,
        title: heading,
        bullets: lines.slice(1, 20),
        rawText: cleaned,
      });

      if (cleaned) {
        pages.push({
          pageNo: p,
          heading,
          text: cleaned,
        });
      }
    }

    return {
      pageCount: numPages,
      pages,
      outline,
      htmlContent: null,
      scannedEmpty: pages.length === 0,
    };
  } finally {
    await doc.destroy().catch(() => undefined);
  }
}

async function extractDocx(buffer: Uint8Array): Promise<ExtractionResult> {
  const buf = Buffer.from(buffer);
  const [htmlRes, rawRes] = await Promise.all([
    mammoth.convertToHtml({ buffer: buf }),
    mammoth.extractRawText({ buffer: buf }),
  ]);

  const cleanHtml = sanitizeHtml(htmlRes.value || '', {
    allowedTags: [
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'br',
      'hr',
      'strong',
      'b',
      'em',
      'i',
      'u',
      'code',
      'pre',
      'ul',
      'ol',
      'li',
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
      'blockquote',
      'a',
    ],
    allowedAttributes: {
      a: ['href', 'title'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
  });

  const rawText = (rawRes.value || '').trim();
  const paragraphs = rawText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  // Segment long DOCX into ~2500-char logical pages so page navigation & citations work cleanly
  const pages: PageTextInput[] = [];
  let acc = '';
  let pageNo = 1;
  for (const para of paragraphs) {
    if (acc.length + para.length > 2500 && acc.length > 0) {
      pages.push({
        pageNo,
        heading: acc.split('\n')[0]?.slice(0, 100) || `Section ${pageNo}`,
        text: acc.trim(),
      });
      pageNo += 1;
      acc = para;
    } else {
      acc = acc ? `${acc}\n\n${para}` : para;
    }
  }
  if (acc.trim()) {
    pages.push({
      pageNo,
      heading: acc.split('\n')[0]?.slice(0, 100) || `Section ${pageNo}`,
      text: acc.trim(),
    });
  }

  return {
    pageCount: Math.max(1, pages.length),
    pages,
    outline: null,
    htmlContent: cleanHtml,
  };
}

async function extractXlsx(buffer: Uint8Array): Promise<ExtractionResult> {
  const zip = await JSZip.loadAsync(buffer);
  const sharedStrings: string[] = [];
  if (zip.files['xl/sharedStrings.xml']) {
    const ssXml = await zip.files['xl/sharedStrings.xml'].async('string');
    const parsedSs = xmlParser.parse(ssXml) as Record<string, unknown>;
    const sst = (parsedSs.sst ?? {}) as Record<string, unknown>;
    for (const si of asArray(sst.si)) {
      sharedStrings.push(collectTextNodes(si).trim());
    }
  }

  const sheetFiles = Object.keys(zip.files)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
    .sort();

  const pages: PageTextInput[] = [];
  for (let idx = 0; idx < sheetFiles.length; idx++) {
    const shXml = await zip.files[sheetFiles[idx]].async('string');
    const parsedSh = xmlParser.parse(shXml) as Record<string, unknown>;
    const worksheet = (parsedSh.worksheet ?? {}) as Record<string, unknown>;
    const sheetData = (worksheet.sheetData ?? {}) as Record<string, unknown>;
    const rowLines: string[] = [];

    for (const row of asArray(sheetData.row)) {
      if (!row || typeof row !== 'object') continue;
      const cells = asArray((row as Record<string, unknown>).c);
      const cellVals: string[] = [];
      for (const cell of cells) {
        if (!cell || typeof cell !== 'object') continue;
        const cObj = cell as Record<string, unknown>;
        const cellType = String(cObj['@_t'] || '');
        const rawV = cObj.v !== undefined ? String(cObj.v) : '';
        if (cellType === 's') {
          const sIdx = Number.parseInt(rawV, 10);
          cellVals.push(sharedStrings[sIdx] ?? '');
        } else if (cellType === 'inlineStr') {
          cellVals.push(collectTextNodes(cObj.is));
        } else {
          cellVals.push(rawV);
        }
      }
      const joined = cellVals.filter(Boolean).join(' | ').trim();
      if (joined) rowLines.push(joined);
    }

    const sheetText = rowLines.join('\n').trim();
    if (sheetText) {
      pages.push({
        pageNo: idx + 1,
        heading: `Sheet ${idx + 1}`,
        text: sheetText,
      });
    }
  }

  return {
    pageCount: Math.max(1, sheetFiles.length),
    pages,
    outline: null,
    htmlContent: null,
  };
}

export async function extractDocumentContent(
  filename: string,
  buffer: Uint8Array
): Promise<ExtractionResult> {
  const ext = getExtension(filename);

  if (ext === '.pptx') {
    return extractPptx(buffer);
  }

  if (ext === '.pdf') {
    return extractPdf(buffer);
  }

  if (ext === '.docx') {
    return extractDocx(buffer);
  }

  if (ext === '.xlsx') {
    return extractXlsx(buffer);
  }

  if (ext === '.md' || ext === '.txt') {
    const text = Buffer.from(buffer).toString('utf8').trim();
    const pages: PageTextInput[] = text
      ? [
          {
            pageNo: 1,
            heading: filename,
            text,
          },
        ]
      : [];
    return {
      pageCount: 1,
      pages,
      outline: null,
      htmlContent: null,
    };
  }

  // Images (.png, .jpg, .webp) & legacy binary (.ppt, .doc)
  return {
    pageCount: 1,
    pages: [],
    outline: null,
    htmlContent: null,
  };
}
