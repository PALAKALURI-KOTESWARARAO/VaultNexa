export interface ArchiveEntryInfo {
  name: string;
  isDir: boolean;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  localHeaderOffset: number;
}

export type TextAlignment = 'left' | 'center' | 'right' | 'justify';

export interface StyledRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export interface TableParagraph {
  text: string;
  align?: TextAlignment;
  runs?: StyledRun[];
}

export interface StyledTableCell {
  paragraphs: TableParagraph[];
  colSpan?: number;
  rowSpan?: number;
  isHeader?: boolean;
  vAlign?: 'top' | 'middle' | 'bottom';
  shaded?: boolean;
}

export type DocumentBlock =
  | {
      type: 'heading';
      level: 1 | 2 | 3;
      text: string;
      align?: TextAlignment;
      runs?: StyledRun[];
    }
  | {
      type: 'paragraph';
      text: string;
      align?: TextAlignment;
      indentPx?: number;
      runs?: StyledRun[];
    }
  | { type: 'list-item'; text: string; runs?: StyledRun[] }
  | { type: 'image'; src: string; alt: string; align?: TextAlignment }
  | { type: 'page-break' }
  | {
      type: 'table';
      rows: string[][];
      styledRows?: StyledTableCell[][];
      colWidthsPct?: number[];
      borderless?: boolean;
      hasHeaderRow?: boolean;
    };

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
  mediaObjectUrls?: string[];
  warnings: string[];
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_INLINE_ZIP_TEXT_FILES = 8;
const MAX_INLINE_ZIP_TEXT_BYTES = 64 * 1024;
const MAX_EMBEDDED_DOCX_IMAGES = 30;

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
  return decodeTextBuffer(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  );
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

function getAttr(el: Element | undefined | null, name: string): string | null {
  if (!el) return null;
  return (
    el.getAttribute(`w:${name}`) ??
    el.getAttribute(`r:${name}`) ??
    el.getAttribute(name)
  );
}

function inferImageMime(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'bmp') return 'image/bmp';
  return 'image/png';
}

function mergeStyledRuns(runs: StyledRun[]): StyledRun[] {
  const merged: StyledRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Boolean(prev.bold) === Boolean(r.bold) &&
      Boolean(prev.italic) === Boolean(r.italic) &&
      Boolean(prev.underline) === Boolean(r.underline)
    ) {
      prev.text += r.text;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

function readWordRunStyle(r: Element): { bold: boolean; italic: boolean; underline: boolean } {
  const rPr = getDirectChildrenByLocalName(r, 'rPr')[0];
  if (!rPr) return { bold: false, italic: false, underline: false };

  const bEl = getDirectChildrenByLocalName(rPr, 'b')[0];
  const bVal = getAttr(bEl, 'val');
  const bold = Boolean(bEl && bVal !== '0' && bVal !== 'false');

  const iEl = getDirectChildrenByLocalName(rPr, 'i')[0];
  const iVal = getAttr(iEl, 'val');
  const italic = Boolean(iEl && iVal !== '0' && iVal !== 'false');

  const uEl = getDirectChildrenByLocalName(rPr, 'u')[0];
  const uVal = getAttr(uEl, 'val');
  const underline = Boolean(uEl && uVal !== 'none');

  return { bold, italic, underline };
}

function readParagraphAlignment(pPr: Element | undefined): TextAlignment | undefined {
  if (!pPr) return undefined;
  const jc = getDirectChildrenByLocalName(pPr, 'jc')[0];
  const val = getAttr(jc, 'val')?.toLowerCase();
  if (val === 'center') return 'center';
  if (val === 'right' || val === 'end') return 'right';
  if (val === 'both' || val === 'distribute') return 'justify';
  if (val === 'left' || val === 'start') return 'left';
  return undefined;
}

function readParagraphIndentPx(pPr: Element | undefined): number | undefined {
  if (!pPr) return undefined;
  const ind = getDirectChildrenByLocalName(pPr, 'ind')[0];
  const leftStr = getAttr(ind, 'left') ?? getAttr(ind, 'start');
  if (!leftStr) return undefined;
  const twips = Number.parseInt(leftStr, 10);
  if (!Number.isFinite(twips) || twips <= 120) return undefined;
  // Convert twips (1440/in) to capped UI indent px so deep Word margins don't crush narrow readers
  return Math.min(48, Math.round(twips / 30));
}

function readWordParagraphContent(
  p: Element,
  options?: { skipDrawings?: boolean }
): {
  text: string;
  runs: StyledRun[];
  hasPageBreak: boolean;
  embedIds: string[];
  txbxTexts: string[];
} {
  const runs: StyledRun[] = [];
  const embedIds: string[] = [];
  const txbxTexts: string[] = [];
  let hasPageBreak = false;

  function collectDrawingContent(drawingNode: Element) {
    // Only inspect Choice inside nested AlternateContent, skip Fallback duplicates
    const blips = getElementsByLocalName(drawingNode, 'blip');
    for (const blip of blips) {
      const rId = getAttr(blip, 'embed') ?? blip.getAttribute('r:embed');
      if (rId && !embedIds.includes(rId)) {
        embedIds.push(rId);
      }
    }

    const txbxContents = getElementsByLocalName(drawingNode, 'txbxContent');
    if (txbxContents.length > 0) {
      const parts: string[] = [];
      for (const txbx of txbxContents) {
        const innerParas = getDirectChildrenByLocalName(txbx, 'p');
        for (const innerP of innerParas) {
          const inner = readWordParagraphContent(innerP, { skipDrawings: true });
          const clean = inner.text.replace(/\s+/g, ' ').trim();
          if (clean) {
            parts.push(clean);
          }
        }
      }
      if (parts.length > 0) {
        // Group adjacent shape runs cleanly without smashing words together
        txbxTexts.push(parts.join(' ').replace(/\s+([,.;:!?])/g, '$1'));
      }
    }
  }

  function walk(node: Element, style: { bold: boolean; italic: boolean; underline: boolean }) {
    const name = node.localName;
    if (name === 'instrText' || name === 'delText' || name === 'pPr' || name === 'rPr') {
      return;
    }
    if (name === 'AlternateContent') {
      const choice = getDirectChildrenByLocalName(node, 'Choice')[0];
      const fallback = getDirectChildrenByLocalName(node, 'Fallback')[0];
      const target = choice ?? fallback;
      if (target) walk(target, style);
      return;
    }
    if (name === 'drawing' || name === 'pict') {
      if (!options?.skipDrawings) {
        collectDrawingContent(node);
      }
      return;
    }
    if (name === 'r') {
      const nextStyle = readWordRunStyle(node);
      for (let i = 0; i < node.children.length; i++) {
        walk(node.children[i], nextStyle);
      }
      return;
    }
    if (name === 't') {
      const val = node.textContent ?? '';
      if (val) {
        runs.push({
          text: val,
          ...(style.bold ? { bold: true } : {}),
          ...(style.italic ? { italic: true } : {}),
          ...(style.underline ? { underline: true } : {}),
        });
      }
      return;
    }
    if (name === 'br' || name === 'cr') {
      if (getAttr(node, 'type') === 'page') {
        hasPageBreak = true;
      } else {
        runs.push({ text: '\n' });
      }
      return;
    }
    if (name === 'tab') {
      runs.push({ text: '  ' });
      return;
    }
    for (let i = 0; i < node.children.length; i++) {
      walk(node.children[i], style);
    }
  }

  walk(p, { bold: false, italic: false, underline: false });
  const merged = mergeStyledRuns(runs);
  const text = merged.map((r) => r.text).join('').replace(/\n{3,}/g, '\n\n').trim();
  return { text, runs: merged, hasPageBreak, embedIds, txbxTexts };
}

function buildWordParagraphBlock(
  p: Element,
  content: ReturnType<typeof readWordParagraphContent>
): DocumentBlock | null {
  const { text, runs } = content;
  if (!text) return null;

  const pPr = getDirectChildrenByLocalName(p, 'pPr')[0];
  const pStyle = pPr ? getDirectChildrenByLocalName(pPr, 'pStyle')[0] : undefined;
  const styleVal = (getAttr(pStyle, 'val') ?? '').toLowerCase();
  const hasNumPr = Boolean(pPr && getDirectChildrenByLocalName(pPr, 'numPr').length > 0);
  const align = readParagraphAlignment(pPr);
  const indentPx = readParagraphIndentPx(pPr);

  if (styleVal.includes('title') || styleVal === 'heading1' || styleVal === 'heading 1') {
    return { type: 'heading', level: 1, text, align, runs };
  }
  if (styleVal === 'heading2' || styleVal === 'heading 2' || styleVal.includes('subtitle')) {
    return { type: 'heading', level: 2, text, align, runs };
  }
  if (styleVal.startsWith('heading') || /^h[1-6]$/.test(styleVal)) {
    return { type: 'heading', level: 3, text, align, runs };
  }
  if (hasNumPr) {
    return { type: 'list-item', text, runs };
  }
  return { type: 'paragraph', text, align, indentPx, runs };
}

function readWordParagraphText(p: Element): string {
  return readWordParagraphContent(p).text;
}

function isBorderNone(borderEl: Element | undefined): boolean {
  const val = getAttr(borderEl, 'val')?.toLowerCase();
  return val === 'nil' || val === 'none';
}

function readWordTableBlock(tbl: Element): DocumentBlock | null {
  const tblPr = getDirectChildrenByLocalName(tbl, 'tblPr')[0];
  const tblBorders = tblPr ? getDirectChildrenByLocalName(tblPr, 'tblBorders')[0] : undefined;

  const gridCols = getDirectChildrenByLocalName(tbl, 'tblGrid')[0];
  const gridColWidths = gridCols
    ? getDirectChildrenByLocalName(gridCols, 'gridCol')
        .map((c) => Number.parseInt(getAttr(c, 'w') ?? '0', 10))
        .filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const totalGridW = gridColWidths.reduce((s, n) => s + n, 0);
  const colWidthsPct =
    totalGridW > 0 && gridColWidths.length > 0
      ? gridColWidths.map((w) => Math.max(8, Math.round((w / totalGridW) * 1000) / 10))
      : undefined;

  const trs = getDirectChildrenByLocalName(tbl, 'tr');
  const styledRows: StyledTableCell[][] = [];
  const plainRows: string[][] = [];
  let nilBorderCells = 0;
  let totalCells = 0;

  // Track active vMerge cells by logical grid column index
  const activeVMerge = new Map<number, StyledTableCell>();

  for (let rIdx = 0; rIdx < trs.length; rIdx++) {
    const tr = trs[rIdx];
    const rowStyled: StyledTableCell[] = [];
    const rowPlain: string[] = [];
    const tcs = getDirectChildrenByLocalName(tr, 'tc');
    let colCursor = 0;

    for (const tc of tcs) {
      totalCells++;
      const tcPr = getDirectChildrenByLocalName(tc, 'tcPr')[0];
      const gridSpanEl = tcPr ? getDirectChildrenByLocalName(tcPr, 'gridSpan')[0] : undefined;
      const colSpanVal = Number.parseInt(getAttr(gridSpanEl, 'val') ?? '1', 10);
      const colSpan = Number.isFinite(colSpanVal) && colSpanVal > 1 ? colSpanVal : 1;

      const vMergeEl = tcPr ? getDirectChildrenByLocalName(tcPr, 'vMerge')[0] : undefined;
      const vMergeVal = getAttr(vMergeEl, 'val')?.toLowerCase();
      const isVMergeContinue = Boolean(vMergeEl && vMergeVal !== 'restart');

      if (isVMergeContinue) {
        const master = activeVMerge.get(colCursor);
        if (master) {
          master.rowSpan = (master.rowSpan ?? 1) + 1;
          rowPlain.push('');
          colCursor += colSpan;
          continue;
        }
      }

      const tcBorders = tcPr ? getDirectChildrenByLocalName(tcPr, 'tcBorders')[0] : undefined;
      if (tcBorders) {
        const topNil = isBorderNone(getDirectChildrenByLocalName(tcBorders, 'top')[0]);
        const botNil = isBorderNone(getDirectChildrenByLocalName(tcBorders, 'bottom')[0]);
        const leftNil = isBorderNone(getDirectChildrenByLocalName(tcBorders, 'left')[0]);
        const rightNil = isBorderNone(getDirectChildrenByLocalName(tcBorders, 'right')[0]);
        if (topNil && botNil && leftNil && rightNil) {
          nilBorderCells++;
        }
      } else if (tblBorders) {
        const insideH = getDirectChildrenByLocalName(tblBorders, 'insideH')[0];
        const top = getDirectChildrenByLocalName(tblBorders, 'top')[0];
        if (isBorderNone(insideH) && isBorderNone(top)) {
          nilBorderCells++;
        }
      }

      const shdEl = tcPr ? getDirectChildrenByLocalName(tcPr, 'shd')[0] : undefined;
      const fill = getAttr(shdEl, 'fill')?.toLowerCase();
      const shaded = Boolean(fill && fill !== 'auto' && fill !== 'ffffff');

      const vAlignEl = tcPr ? getDirectChildrenByLocalName(tcPr, 'vAlign')[0] : undefined;
      const vAlignRaw = getAttr(vAlignEl, 'val')?.toLowerCase();
      const vAlign: 'top' | 'middle' | 'bottom' | undefined =
        vAlignRaw === 'center' ? 'middle' : vAlignRaw === 'bottom' ? 'bottom' : undefined;

      const paragraphs: TableParagraph[] = [];
      for (const p of getDirectChildrenByLocalName(tc, 'p')) {
        const pContent = readWordParagraphContent(p);
        if (!pContent.text) continue;
        const pPr = getDirectChildrenByLocalName(p, 'pPr')[0];
        paragraphs.push({
          text: pContent.text,
          align: readParagraphAlignment(pPr),
          runs: pContent.runs,
        });
      }

      const cellObj: StyledTableCell = {
        paragraphs,
        ...(colSpan > 1 ? { colSpan } : {}),
        ...(vAlign ? { vAlign } : {}),
        ...(shaded ? { shaded: true } : {}),
      };

      if (vMergeEl && vMergeVal === 'restart') {
        cellObj.rowSpan = 1;
        activeVMerge.set(colCursor, cellObj);
      } else {
        activeVMerge.delete(colCursor);
      }

      rowStyled.push(cellObj);
      rowPlain.push(paragraphs.map((cp) => cp.text).join('\n'));
      colCursor += colSpan;
    }

    if (rowPlain.some((c) => c.trim() !== '')) {
      styledRows.push(rowStyled);
      plainRows.push(rowPlain);
    }
  }

  // Skip completely empty spacer/layout tables
  if (plainRows.length === 0) {
    return null;
  }

  const borderless = totalCells > 0 && nilBorderCells >= totalCells * 0.75;
  const firstRowShaded = styledRows[0]?.some((c) => c.shaded) ?? false;
  const firstRowAllBold =
    (styledRows[0]?.length ?? 0) > 0 &&
    styledRows[0].every(
      (c) =>
        c.paragraphs.length > 0 &&
        c.paragraphs.every((p) => p.runs?.every((r) => !r.text.trim() || r.bold))
    );
  const hasHeaderRow = !borderless && (firstRowShaded || firstRowAllBold || styledRows.length > 1);

  if (hasHeaderRow && styledRows[0]) {
    styledRows[0].forEach((c) => {
      c.isHeader = true;
    });
  }

  return {
    type: 'table',
    rows: plainRows,
    styledRows,
    colWidthsPct,
    borderless,
    hasHeaderRow,
  };
}

function parseDocumentRels(xmlText: string): Map<string, string> {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const map = new Map<string, string>();
  for (const rel of getElementsByLocalName(doc, 'Relationship')) {
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (id && target) {
      const normalized = target.startsWith('word/') ? target : `word/${target.replace(/^\/+/, '')}`;
      map.set(id, normalized);
    }
  }
  return map;
}

async function extractDocxBlocks(
  xmlText: string,
  relsMap: Map<string, string>,
  bytes: Uint8Array,
  entriesByName: Map<string, ArchiveEntryInfo>
): Promise<{ blocks: DocumentBlock[]; mediaObjectUrls: string[] }> {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const body = getElementsByLocalName(doc, 'body')[0] ?? doc.documentElement;
  if (!body) return { blocks: [], mediaObjectUrls: [] };

  const mediaUrlByRId = new Map<string, string>();
  const mediaObjectUrls: string[] = [];

  async function resolveMediaUrl(rId: string): Promise<string | null> {
    if (mediaUrlByRId.has(rId)) {
      return mediaUrlByRId.get(rId)!;
    }
    if (mediaObjectUrls.length >= MAX_EMBEDDED_DOCX_IMAGES) {
      return null;
    }
    const target = relsMap.get(rId);
    if (!target) return null;
    const entry = entriesByName.get(target);
    if (!entry) return null;
    const raw = await decompressEntry(bytes, entry);
    if (!raw) return null;
    const slice = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    const url = URL.createObjectURL(new Blob([slice], { type: inferImageMime(target) }));
    mediaUrlByRId.set(rId, url);
    mediaObjectUrls.push(url);
    return url;
  }

  const blocks: DocumentBlock[] = [];
  for (let i = 0; i < body.children.length; i++) {
    const child = body.children[i];
    if (child.localName === 'p') {
      const pContent = readWordParagraphContent(child);
      const pPr = getDirectChildrenByLocalName(child, 'pPr')[0];
      const align = readParagraphAlignment(pPr);

      for (const rId of pContent.embedIds) {
        const src = await resolveMediaUrl(rId);
        if (src) {
          blocks.push({
            type: 'image',
            src,
            alt: relsMap.get(rId)?.split('/').pop() ?? 'Embedded document image',
            align: align ?? 'center',
          });
        }
      }

      if (pContent.txbxTexts.length > 0) {
        for (const tText of pContent.txbxTexts) {
          blocks.push({
            type: 'paragraph',
            text: tText,
            align: align ?? 'center',
            runs: [{ text: tText, bold: true }],
          });
        }
      }

      const block = buildWordParagraphBlock(child, pContent);
      if (block) blocks.push(block);

      if (pContent.hasPageBreak && blocks.length > 0 && blocks[blocks.length - 1].type !== 'page-break') {
        blocks.push({ type: 'page-break' });
      }
    } else if (child.localName === 'tbl') {
      const tblBlock = readWordTableBlock(child);
      if (tblBlock) blocks.push(tblBlock);
    } else if (child.localName === 'sdt') {
      for (const p of getElementsByLocalName(child, 'p')) {
        const pContent = readWordParagraphContent(p);
        const block = buildWordParagraphBlock(p, pContent);
        if (block) blocks.push(block);
      }
    }
  }

  // Trim trailing page break if present
  while (blocks.length > 0 && blocks[blocks.length - 1].type === 'page-break') {
    blocks.pop();
  }

  return { blocks, mediaObjectUrls };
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
        const count = Number.parseInt(
          child.getAttribute('text:c') ?? child.getAttribute('c') ?? '1',
          10
        );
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
      if (b.type === 'image') return `[Embedded image: ${b.alt}]`;
      if (b.type === 'page-break') return '---';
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
  let mediaObjectUrls: string[] | undefined;

  if (format === 'docx') {
    const docEntry = byName.get('word/document.xml');
    if (docEntry) {
      let relsMap = new Map<string, string>();
      const relsEntry = byName.get('word/_rels/document.xml.rels');
      if (relsEntry) {
        const relsRaw = await decompressEntry(bytes, relsEntry);
        if (relsRaw) {
          relsMap = parseDocumentRels(decodeUtf8(relsRaw));
        }
      }
      const raw = await decompressEntry(bytes, docEntry);
      if (raw) {
        const parsed = await extractDocxBlocks(decodeUtf8(raw), relsMap, bytes, byName);
        blocks = parsed.blocks;
        mediaObjectUrls = parsed.mediaObjectUrls;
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

  return { format, entries, extractedText, blocks, sheets, slides, zipTextFiles, mediaObjectUrls, warnings };
}
