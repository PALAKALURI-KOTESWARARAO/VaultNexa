export interface ArchiveEntryInfo {
  name: string;
  isDir: boolean;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  localHeaderOffset: number;
}

export interface ArchivePreviewResult {
  format: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'zip';
  entries: ArchiveEntryInfo[];
  extractedText: string;
  warnings: string[];
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_INLINE_ZIP_TEXT_FILES = 5;
const MAX_INLINE_ZIP_TEXT_BYTES = 32 * 1024;

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

async function decompressEntry(
  bytes: Uint8Array,
  entry: ArchiveEntryInfo,
): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = entry.localHeaderOffset;
  if (off + 30 > bytes.length || view.getUint32(off, true) !== LFH_SIG) {
    return null;
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) {
    return null;
  }

  const slice = bytes.slice(dataStart, dataEnd);
  if (entry.method === 0) {
    return slice;
  }
  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      return null;
    }
    try {
      const ds = new DecompressionStream('deflate-raw');
      const stream = new Blob([slice]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }
  return null;
}

function parseZipDirectory(bytes: Uint8Array): ArchiveEntryInfo[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Archive directory signature not found');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries: ArchiveEntryInfo[] = [];

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries && cursor + 46 <= eocdOffset; i++) {
    if (view.getUint32(cursor, true) !== CD_SIG) {
      break;
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen > bytes.length) {
      break;
    }
    const name = decodeUtf8(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    entries.push({
      name,
      isDir: name.endsWith('/'),
      compressedSize,
      uncompressedSize,
      method,
      localHeaderOffset,
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const all = root.getElementsByTagName('*');
  const out: Element[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName === localName || el.tagName === localName) {
      out.push(el);
    }
  }
  return out;
}

function extractDocxText(xmlText: string): string {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const paragraphs = getElementsByLocalName(doc, 'p');
  const lines: string[] = [];
  for (const p of paragraphs) {
    const runs = getElementsByLocalName(p, 't');
    const text = runs.map((r) => r.textContent ?? '').join('').trim();
    if (text) {
      lines.push(text);
    }
  }
  return lines.join('\n\n');
}

function extractOdtText(xmlText: string): string {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const blocks = [
    ...getElementsByLocalName(doc, 'h'),
    ...getElementsByLocalName(doc, 'p'),
  ];
  const lines = blocks
    .map((el) => (el.textContent ?? '').trim())
    .filter(Boolean);
  return lines.join('\n\n');
}

function extractXlsxSharedStrings(xmlText: string): string[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const items = getElementsByLocalName(doc, 'si');
  return items.map((si) =>
    getElementsByLocalName(si, 't')
      .map((t) => t.textContent ?? '')
      .join(''),
  );
}

function extractXlsxSheetText(xmlText: string, sharedStrings: string[]): string {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const rows = getElementsByLocalName(doc, 'row');
  const lines: string[] = [];
  for (const row of rows) {
    const cells = getElementsByLocalName(row, 'c');
    const values: string[] = [];
    for (const cell of cells) {
      const cellType = cell.getAttribute('t');
      if (cellType === 'inlineStr') {
        const inlineText = getElementsByLocalName(cell, 't')
          .map((t) => t.textContent ?? '')
          .join('');
        values.push(inlineText);
      } else {
        const vNode = getElementsByLocalName(cell, 'v')[0];
        const raw = vNode?.textContent ?? '';
        if (cellType === 's' && raw !== '') {
          const idx = Number.parseInt(raw, 10);
          values.push(Number.isFinite(idx) ? (sharedStrings[idx] ?? raw) : raw);
        } else {
          values.push(raw);
        }
      }
    }
    const joined = values.join('  |  ').trim();
    if (joined) {
      lines.push(joined);
    }
  }
  return lines.join('\n');
}

function extractPptxSlideText(xmlText: string): string {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const paragraphs = getElementsByLocalName(doc, 'p');
  const lines: string[] = [];
  for (const p of paragraphs) {
    const runs = getElementsByLocalName(p, 't');
    const text = runs.map((r) => r.textContent ?? '').join('').trim();
    if (text) {
      lines.push(text);
    }
  }
  return lines.join('\n');
}

function isPreviewableTextPath(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return [
    'txt',
    'md',
    'csv',
    'json',
    'xml',
    'yaml',
    'yml',
    'log',
    'ts',
    'tsx',
    'js',
    'jsx',
    'py',
    'java',
    'css',
    'sql',
    'env',
    'ini',
  ].includes(ext);
}

export async function parseArchivePreview(
  buffer: ArrayBuffer,
  filename?: string,
  mimeType?: string,
): Promise<ArchivePreviewResult> {
  const bytes = new Uint8Array(buffer);
  const entries = parseZipDirectory(bytes);
  const ext = filename?.split('.').pop()?.toLowerCase() ?? '';
  const mime = (mimeType ?? '').toLowerCase();
  const warnings: string[] = [];

  const byName = new Map(entries.map((e) => [e.name, e]));

  let format: ArchivePreviewResult['format'] = 'zip';
  if (ext === 'docx' || mime.includes('wordprocessingml') || byName.has('word/document.xml')) {
    format = 'docx';
  } else if (ext === 'xlsx' || mime.includes('spreadsheetml') || byName.has('xl/workbook.xml')) {
    format = 'xlsx';
  } else if (ext === 'pptx' || mime.includes('presentationml') || byName.has('ppt/presentation.xml')) {
    format = 'pptx';
  } else if (ext === 'odt' || mime.includes('opendocument.text')) {
    format = 'odt';
  }

  let extractedText = '';

  if (format === 'docx') {
    const docEntry = byName.get('word/document.xml');
    if (docEntry) {
      const raw = await decompressEntry(bytes, docEntry);
      if (raw) {
        extractedText = extractDocxText(decodeUtf8(raw));
      } else {
        warnings.push('Could not decompress Word document body in this browser.');
      }
    }
  } else if (format === 'odt') {
    const contentEntry = byName.get('content.xml');
    if (contentEntry) {
      const raw = await decompressEntry(bytes, contentEntry);
      if (raw) {
        extractedText = extractOdtText(decodeUtf8(raw));
      }
    }
  } else if (format === 'xlsx') {
    let sharedStrings: string[] = [];
    const ssEntry = byName.get('xl/sharedStrings.xml');
    if (ssEntry) {
      const raw = await decompressEntry(bytes, ssEntry);
      if (raw) {
        sharedStrings = extractXlsxSharedStrings(decodeUtf8(raw));
      }
    }
    const sheets = entries
      .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const sections: string[] = [];
    for (const sheet of sheets.slice(0, 8)) {
      const raw = await decompressEntry(bytes, sheet);
      if (raw) {
        const sheetName = sheet.name.replace(/^xl\/worksheets\//, '').replace(/\.xml$/, '');
        const body = extractXlsxSheetText(decodeUtf8(raw), sharedStrings);
        sections.push(`[${sheetName}]\n${body || '(empty sheet)'}`);
      }
    }
    extractedText = sections.join('\n\n');
  } else if (format === 'pptx') {
    const slides = entries
      .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const sections: string[] = [];
    for (const slide of slides.slice(0, 30)) {
      const raw = await decompressEntry(bytes, slide);
      if (raw) {
        const slideLabel = slide.name.replace(/^ppt\/slides\//, '').replace(/\.xml$/, '');
        const body = extractPptxSlideText(decodeUtf8(raw));
        sections.push(`[${slideLabel}]\n${body || '(no text runs on slide)'}`);
      }
    }
    extractedText = sections.join('\n\n');
  } else {
    const textFiles = entries
      .filter((e) => !e.isDir && isPreviewableTextPath(e.name) && e.uncompressedSize <= MAX_INLINE_ZIP_TEXT_BYTES)
      .slice(0, MAX_INLINE_ZIP_TEXT_FILES);
    const sections: string[] = [];
    for (const item of textFiles) {
      const raw = await decompressEntry(bytes, item);
      if (raw) {
        sections.push(`=== ${item.name} ===\n${decodeUtf8(raw)}`);
      }
    }
    extractedText = sections.join('\n\n');
  }

  return { format, entries, extractedText, warnings };
}
