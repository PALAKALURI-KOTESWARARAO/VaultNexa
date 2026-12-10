export interface ArchiveEntryInfo {
  name: string;
  isDir: boolean;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  localHeaderOffset: number;
}

export type DocumentBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list-item'; text: string }
  | { type: 'table'; rows: string[][] };

export interface StructuredSheet {
  name: string;
  rows: string[][];
}

export interface StructuredSlide {
  title: string;
  blocks: DocumentBlock[];
}

export interface ArchivePreviewResult {
  format: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'zip';
  entries: ArchiveEntryInfo[];
  extractedText: string;
  blocks?: DocumentBlock[];
  sheets?: StructuredSheet[];
  slides?: StructuredSlide[];
  zipTextFiles?: Array<{ name: string; content: string }>;
  warnings: string[];
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_INLINE_ZIP_TEXT_FILES = 8;
const MAX_INLINE_ZIP_TEXT_BYTES = 64 * 1024;

/**
 * Decodes raw bytes with UTF-8 / UTF-16LE / UTF-16BE BOM detection and
 * normalizes line endings for reliable inline text readability.
 */
export function decodeTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let text: string;

  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le', { fatal: false }).decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be', { fatal: false }).decode(bytes.subarray(2));
  } else if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(3));
  } else {
    // Detect BOM-less UTF-16LE (common in Windows exports) when many odd bytes are 0x00
    let oddZeroes = 0;
    const sampleLimit = Math.min(bytes.length, 200);
    for (let i = 1; i < sampleLimit; i += 2) {
      if (bytes[i] === 0) oddZeroes++;
    }
    if (sampleLimit >= 8 && oddZeroes > (sampleLimit / 2) * 0.6) {
      text = new TextDecoder('utf-16le', { fatal: false }).decode(bytes);
    } else {
      text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
  }

  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\0/g, '');
}

export function parseCsvRows(text: string, delimiter: ',' | '\t' = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== '')) {
    rows.push(row);
  }
  return rows;
}

export function parseRtfToBlocks(raw: string): DocumentBlock[] {
  let out = '';
  let depth = 0;
  let skipGroupDepth: number | null = null;
  const skipDestinations = new Set([
    'fonttbl',
    'colortbl',
    'stylesheet',
    'info',
    'pict',
    'object',
    'header',
    'footer',
  ]);

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') {
      depth++;
      continue;
    }
    if (ch === '}') {
      if (skipGroupDepth === depth) {
        skipGroupDepth = null;
      }
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (skipGroupDepth !== null) {
      continue;
    }
    if (ch === '\\') {
      const next = raw[i + 1];
      if (!next) break;
      if (next === '\\' || next === '{' || next === '}') {
        out += next;
        i++;
        continue;
      }
      if (next === "'") {
        const hex = raw.slice(i + 2, i + 4);
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) {
          out += String.fromCharCode(code);
        }
        i += 3;
        continue;
      }
      if (next === '\n' || next === '\r') {
        out += '\n';
        i++;
        continue;
      }
      const match = /^([a-zA-Z]+)(-?\d+)? ?/.exec(raw.slice(i + 1));
      if (match) {
        const word = match[1];
        const param = match[2];
        i += match[0].length;
        if (skipDestinations.has(word)) {
          skipGroupDepth = depth;
        } else if (word === 'par' || word === 'line') {
          out += '\n';
        } else if (word === 'tab') {
          out += '\t';
        } else if (word === 'u' && param) {
          const code = Number.parseInt(param, 10);
          if (Number.isFinite(code)) {
            out += String.fromCharCode(code < 0 ? code + 65536 : code);
          }
          if (raw[i + 1] === '?') i++;
        }
        continue;
      }
      i++;
      continue;
    }
    if (ch !== '\r' && ch !== '\n') {
      out += ch;
    }
  }

  return out
    .split(/\n+/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .map((text) => ({ type: 'paragraph' as const, text }));
}

function decodeUtf8(bytes: Uint8Array): string {
  return decodeTextBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

async function decompressEntry(
  bytes: Uint8Array,
  entry: ArchiveEntryInfo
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

function getDirectChildrenByLocalName(parent: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName || child.tagName === localName) {
      out.push(child);
    }
  }
  return out;
}

function readWordParagraphText(p: Element): string {
  let out = '';

  function walk(node: Element) {
    const name = node.localName;
    if (name === 'instrText' || name === 'delText' || name === 'pPr' || name === 'rPr') {
      return;
    }
    if (name === 't') {
      out += node.textContent ?? '';
      return;
    }
    if (name === 'br' || name === 'cr') {
      out += '\n';
      return;
    }
    if (name === 'tab') {
      out += '  ';
      return;
    }
    for (let i = 0; i < node.children.length; i++) {
      walk(node.children[i]);
    }
  }

  walk(p);
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

function readWordParagraphBlock(p: Element): DocumentBlock | null {
  const text = readWordParagraphText(p);
  if (!text) return null;

  const pPr = getDirectChildrenByLocalName(p, 'pPr')[0];
  const pStyle = pPr ? getDirectChildrenByLocalName(pPr, 'pStyle')[0] : undefined;
  const styleVal = (pStyle?.getAttribute('w:val') ?? pStyle?.getAttribute('val') ?? '').toLowerCase();
  const hasNumPr = Boolean(pPr && getDirectChildrenByLocalName(pPr, 'numPr').length > 0);

  if (styleVal.includes('title') || styleVal === 'heading1' || styleVal === 'heading 1') {
    return { type: 'heading', level: 1, text };
  }
  if (styleVal === 'heading2' || styleVal === 'heading 2' || styleVal.includes('subtitle')) {
    return { type: 'heading', level: 2, text };
  }
  if (styleVal.startsWith('heading') || styleVal.startsWith('h')) {
    return { type: 'heading', level: 3, text };
  }
  if (hasNumPr) {
    return { type: 'list-item', text };
  }
  return { type: 'paragraph', text };
}

function readWordTable(tbl: Element): string[][] {
  const rows: string[][] = [];
  const trs = getDirectChildrenByLocalName(tbl, 'tr');
  for (const tr of trs) {
    const rowCells: string[] = [];
    const tcs = getDirectChildrenByLocalName(tr, 'tc');
    for (const tc of tcs) {
      const cellParagraphs = getDirectChildrenByLocalName(tc, 'p')
        .map((p) => readWordParagraphText(p))
        .filter(Boolean);
      rowCells.push(cellParagraphs.join('\n'));
    }
    if (rowCells.some((c) => c !== '')) {
      rows.push(rowCells);
    }
  }
  return rows;
}

function extractDocxBlocks(xmlText: string): DocumentBlock[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const body = getElementsByLocalName(doc, 'body')[0] ?? doc.documentElement;
  if (!body) return [];

  const blocks: DocumentBlock[] = [];
  for (let i = 0; i < body.children.length; i++) {
    const child = body.children[i];
    if (child.localName === 'p') {
      const block = readWordParagraphBlock(child);
      if (block) blocks.push(block);
    } else if (child.localName === 'tbl') {
      const rows = readWordTable(child);
      if (rows.length > 0) {
        blocks.push({ type: 'table', rows });
      }
    } else if (child.localName === 'sdt') {
      for (const p of getElementsByLocalName(child, 'p')) {
        const block = readWordParagraphBlock(p);
        if (block) blocks.push(block);
      }
    }
  }
  return blocks;
}

function readOdtInlineText(el: Element): string {
  let out = '';
  for (let i = 0; i < el.childNodes.length; i++) {
    const node = el.childNodes[i];
    if (node.nodeType === 3) {
      out += node.textContent ?? '';
    } else if (node.nodeType === 1) {
      const child = node as Element;
      if (child.localName === 's') {
        const count = Number.parseInt(child.getAttribute('text:c') ?? child.getAttribute('c') ?? '1', 10);
        out += ' '.repeat(Number.isFinite(count) && count > 0 ? count : 1);
      } else if (child.localName === 'tab') {
        out += '  ';
      } else if (child.localName === 'line-break') {
        out += '\n';
      } else {
        out += readOdtInlineText(child);
      }
    }
  }
  return out;
}

function extractOdtBlocks(xmlText: string): DocumentBlock[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const textRoot = getElementsByLocalName(doc, 'text')[0] ?? doc.documentElement;
  if (!textRoot) return [];

  const blocks: DocumentBlock[] = [];
  for (let i = 0; i < textRoot.children.length; i++) {
    const child = textRoot.children[i];
    if (child.localName === 'h') {
      const text = readOdtInlineText(child).trim();
      const levelNum = Number.parseInt(child.getAttribute('text:outline-level') ?? '2', 10);
      const level: 1 | 2 | 3 = levelNum <= 1 ? 1 : levelNum === 2 ? 2 : 3;
      if (text) blocks.push({ type: 'heading', level, text });
    } else if (child.localName === 'p') {
      const text = readOdtInlineText(child).trim();
      if (text) blocks.push({ type: 'paragraph', text });
    } else if (child.localName === 'list') {
      for (const p of getElementsByLocalName(child, 'p')) {
        const text = readOdtInlineText(p).trim();
        if (text) blocks.push({ type: 'list-item', text });
      }
    } else if (child.localName === 'table') {
      const rows: string[][] = [];
      for (const tr of getDirectChildrenByLocalName(child, 'table-row')) {
        const cells = getDirectChildrenByLocalName(tr, 'table-cell').map((tc) =>
          getElementsByLocalName(tc, 'p')
            .map((p) => readOdtInlineText(p).trim())
            .filter(Boolean)
            .join('\n')
        );
        if (cells.some(Boolean)) rows.push(cells);
      }
      if (rows.length > 0) blocks.push({ type: 'table', rows });
    }
  }
  return blocks;
}

function extractXlsxSharedStrings(xmlText: string): string[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const items = getElementsByLocalName(doc, 'si');
  return items.map((si) =>
    getElementsByLocalName(si, 't')
      .map((t) => t.textContent ?? '')
      .join('')
  );
}

function columnRefToIndex(ref: string | null): number | null {
  if (!ref) return null;
  const match = /^([A-Z]+)\d+$/i.exec(ref);
  if (!match) return null;
  let col = 0;
  const letters = match[1].toUpperCase();
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function extractXlsxSheetRows(xmlText: string, sharedStrings: string[]): string[][] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const rowNodes = getElementsByLocalName(doc, 'row');
  const parsedRows: string[][] = [];
  let maxCols = 0;

  for (const row of rowNodes) {
    const cells = getElementsByLocalName(row, 'c');
    const rowValues: string[] = [];
    for (const cell of cells) {
      const colIdx = columnRefToIndex(cell.getAttribute('r'));
      const cellType = cell.getAttribute('t');
      let value = '';
      if (cellType === 'inlineStr') {
        value = getElementsByLocalName(cell, 't')
          .map((t) => t.textContent ?? '')
          .join('');
      } else {
        const vNode = getElementsByLocalName(cell, 'v')[0];
        const raw = vNode?.textContent ?? '';
        if (cellType === 's' && raw !== '') {
          const idx = Number.parseInt(raw, 10);
          value = Number.isFinite(idx) ? (sharedStrings[idx] ?? raw) : raw;
        } else if (cellType === 'b') {
          value = raw === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = raw;
        }
      }
      const targetIdx = colIdx !== null && colIdx >= 0 ? colIdx : rowValues.length;
      while (rowValues.length < targetIdx) {
        rowValues.push('');
      }
      rowValues[targetIdx] = value;
    }
    if (rowValues.some((v) => v !== '')) {
      maxCols = Math.max(maxCols, rowValues.length);
      parsedRows.push(rowValues);
    }
  }

  return parsedRows.map((r) => {
    const copy = [...r];
    while (copy.length < maxCols) copy.push('');
    return copy;
  });
}

function extractPptxSlideBlocks(xmlText: string): DocumentBlock[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const blocks: DocumentBlock[] = [];

  for (const sp of getElementsByLocalName(doc, 'sp')) {
    const paragraphs = getElementsByLocalName(sp, 'p');
    for (let idx = 0; idx < paragraphs.length; idx++) {
      const p = paragraphs[idx];
      const text = readWordParagraphText(p);
      if (!text) continue;
      if (blocks.length === 0 && idx === 0) {
        blocks.push({ type: 'heading', level: 2, text });
      } else {
        blocks.push({ type: 'list-item', text });
      }
    }
  }

  for (const tbl of getElementsByLocalName(doc, 'tbl')) {
    const rows: string[][] = [];
    for (const tr of getDirectChildrenByLocalName(tbl, 'tr')) {
      const cells = getDirectChildrenByLocalName(tr, 'tc').map((tc) =>
        getElementsByLocalName(tc, 'p')
          .map((p) => readWordParagraphText(p))
          .filter(Boolean)
          .join('\n')
      );
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (rows.length > 0) blocks.push({ type: 'table', rows });
  }

  return blocks;
}

function blocksToPlainText(blocks: DocumentBlock[]): string {
  return blocks
    .map((b) => {
      if (b.type === 'heading') return b.text;
      if (b.type === 'list-item') return `• ${b.text}`;
      if (b.type === 'table') return b.rows.map((r) => r.join('  |  ')).join('\n');
      return b.text;
    })
    .join('\n\n');
}

function isPreviewableTextPath(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return [
    'txt',
    'md',
    'csv',
    'tsv',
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
  mimeType?: string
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
  let blocks: DocumentBlock[] | undefined;
  let sheets: StructuredSheet[] | undefined;
  let slides: StructuredSlide[] | undefined;
  let zipTextFiles: Array<{ name: string; content: string }> | undefined;

  if (format === 'docx') {
    const docEntry = byName.get('word/document.xml');
    if (docEntry) {
      const raw = await decompressEntry(bytes, docEntry);
      if (raw) {
        blocks = extractDocxBlocks(decodeUtf8(raw));
        extractedText = blocksToPlainText(blocks);
      } else {
        warnings.push('Could not decompress Word document body in this browser.');
      }
    }
  } else if (format === 'odt') {
    const contentEntry = byName.get('content.xml');
    if (contentEntry) {
      const raw = await decompressEntry(bytes, contentEntry);
      if (raw) {
        blocks = extractOdtBlocks(decodeUtf8(raw));
        extractedText = blocksToPlainText(blocks);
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
    const sheetEntries = entries
      .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    sheets = [];
    const sections: string[] = [];
    for (const sheet of sheetEntries.slice(0, 8)) {
      const raw = await decompressEntry(bytes, sheet);
      if (raw) {
        const sheetName = sheet.name.replace(/^xl\/worksheets\//, '').replace(/\.xml$/, '');
        const rows = extractXlsxSheetRows(decodeUtf8(raw), sharedStrings);
        sheets.push({ name: sheetName, rows });
        const body = rows.map((r) => r.join('  |  ')).join('\n');
        sections.push(`[${sheetName}]\n${body || '(empty sheet)'}`);
      }
    }
    extractedText = sections.join('\n\n');
  } else if (format === 'pptx') {
    const slideEntries = entries
      .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    slides = [];
    const sections: string[] = [];
    for (let i = 0; i < slideEntries.slice(0, 30).length; i++) {
      const slide = slideEntries[i];
      const raw = await decompressEntry(bytes, slide);
      if (raw) {
        const slideBlocks = extractPptxSlideBlocks(decodeUtf8(raw));
        slides.push({ title: `Slide ${i + 1}`, blocks: slideBlocks });
        sections.push(`[Slide ${i + 1}]\n${blocksToPlainText(slideBlocks) || '(no text on slide)'}`);
      }
    }
    extractedText = sections.join('\n\n');
  } else {
    const textFiles = entries
      .filter((e) => !e.isDir && isPreviewableTextPath(e.name) && e.uncompressedSize <= MAX_INLINE_ZIP_TEXT_BYTES)
      .slice(0, MAX_INLINE_ZIP_TEXT_FILES);
    zipTextFiles = [];
    const sections: string[] = [];
    for (const item of textFiles) {
      const raw = await decompressEntry(bytes, item);
      if (raw) {
        const content = decodeUtf8(raw);
        zipTextFiles.push({ name: item.name, content });
        sections.push(`=== ${item.name} ===\n${content}`);
      }
    }
    extractedText = sections.join('\n\n');
  }

  return { format, entries, extractedText, blocks, sheets, slides, zipTextFiles, warnings };
}
