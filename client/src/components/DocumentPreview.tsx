import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  decodeTextBuffer,
  parseArchivePreview,
  parseCsvRows,
  parseRtfToBlocks,
  type ArchivePreviewResult,
  type DocumentBlock,
  type StyledRun,
  type StyledTableCell,
} from '../utils/archivePreview';

interface DocumentPreviewProps {
  viewUrl: string;
  mimeType: string;
  filename?: string;
  title: string;
  onAccessError?: (status: number, message: string) => void;
}

interface PreviewPayload {
  kind: 'text' | 'image' | 'pdf' | 'video' | 'audio' | 'archive' | 'sandboxed' | 'binary';
  text?: string;
  textSubkind?: 'prose' | 'markdown' | 'csv' | 'tsv' | 'rtf' | 'code';
  blocks?: DocumentBlock[];
  tableRows?: string[][];
  objectUrl?: string;
  archive?: ArchivePreviewResult;
  sizeBytes: number;
}

// Deduplicates rapid double-mount fetches (e.g. React StrictMode) so a single page open
// records exactly one VIEW audit entry.
const inFlightViews = new Map<
  string,
  Promise<{ status: number; buffer?: ArrayBuffer; contentType?: string; error?: string }>
>();

async function fetchViewOnce(
  url: string
): Promise<{ status: number; buffer?: ArrayBuffer; contentType?: string; error?: string }> {
  const existing = inFlightViews.get(url);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { status: res.status, error: body.error ?? 'Access denied' };
    }
    const buffer = await res.arrayBuffer();
    const contentType = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    return { status: res.status, buffer, contentType };
  })();

  inFlightViews.set(url, promise);
  setTimeout(() => inFlightViews.delete(url), 400);
  return promise;
}

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'csv',
  'tsv',
  'rtf',
  'json',
  'xml',
  'log',
  'yaml',
  'yml',
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'java',
  'c',
  'cpp',
  'h',
  'go',
  'rs',
  'css',
  'scss',
  'sql',
  'sh',
  'ini',
  'env',
  'toml',
]);

const CODE_EXTENSIONS = new Set([
  'json',
  'xml',
  'yaml',
  'yml',
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'java',
  'c',
  'cpp',
  'h',
  'go',
  'rs',
  'css',
  'scss',
  'sql',
  'sh',
  'ini',
  'env',
  'toml',
  'log',
]);

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'ico']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'ogv', 'mov', 'm4v']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac']);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'docx', 'xlsx', 'pptx', 'odt']);

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function classifyMime(mimeType: string, filename?: string): PreviewPayload['kind'] {
  const lower = mimeType.toLowerCase();
  const ext = filename?.split('.').pop()?.toLowerCase() ?? '';

  if (lower === 'image/svg+xml' || lower === 'text/html' || ext === 'svg' || ext === 'html' || ext === 'htm') {
    return 'sandboxed';
  }
  if (
    lower === 'application/pdf' ||
    ((lower === 'application/octet-stream' || !lower) && ext === 'pdf')
  ) {
    return 'pdf';
  }
  if (
    (lower.startsWith('text/') && lower !== 'text/html') ||
    lower === 'application/json' ||
    lower === 'application/xml' ||
    lower === 'application/rtf' ||
    lower === 'application/javascript' ||
    lower === 'application/typescript' ||
    TEXT_EXTENSIONS.has(ext)
  ) {
    return 'text';
  }
  if (
    (lower.startsWith('image/') && lower !== 'image/svg+xml') ||
    IMAGE_EXTENSIONS.has(ext)
  ) {
    return 'image';
  }
  if (lower.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) {
    return 'video';
  }
  if (lower.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)) {
    return 'audio';
  }
  if (
    lower === 'application/zip' ||
    lower === 'application/x-zip-compressed' ||
    lower.includes('openxmlformats-officedocument') ||
    lower.includes('opendocument.text') ||
    ARCHIVE_EXTENSIONS.has(ext)
  ) {
    return 'archive';
  }
  return 'binary';
}

function classifyTextSubkind(
  effectiveMime: string,
  filename?: string
): NonNullable<PreviewPayload['textSubkind']> {
  const lower = effectiveMime.toLowerCase();
  const ext = filename?.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'md' || lower === 'text/markdown') return 'markdown';
  if (ext === 'csv' || lower === 'text/csv') return 'csv';
  if (ext === 'tsv' || lower === 'text/tab-separated-values') return 'tsv';
  if (ext === 'rtf' || lower === 'application/rtf' || lower === 'text/rtf') return 'rtf';
  if (
    lower === 'application/json' ||
    lower === 'application/xml' ||
    lower === 'text/xml' ||
    lower === 'application/javascript' ||
    lower === 'application/typescript' ||
    CODE_EXTENSIONS.has(ext)
  ) {
    return 'code';
  }
  return 'prose';
}

function markdownToBlocks(md: string): DocumentBlock[] {
  const lines = md.split('\n');
  const blocks: DocumentBlock[] = [];
  let paraLines: string[] = [];

  function flushPara() {
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n').trim() });
      paraLines = [];
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    const listMatch = /^[-*+]\s+(.+)$/.exec(line) || /^\d+\.\s+(.+)$/.exec(line);

    if (!line.trim()) {
      flushPara();
    } else if (hMatch) {
      flushPara();
      const level = Math.min(3, hMatch[1].length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: hMatch[2].trim() });
    } else if (listMatch) {
      flushPara();
      blocks.push({ type: 'list-item', text: listMatch[1].trim() });
    } else {
      paraLines.push(line);
    }
  }
  flushPara();
  return blocks;
}

function renderDataTable(rows: string[][], keyPrefix: string) {
  if (rows.length === 0) return null;
  const header = rows[0];
  const body = rows.slice(1);
  return (
    <div key={keyPrefix} className="reader-table-wrap">
      <table className="reader-table">
        <thead>
          <tr>
            {header.map((cell, idx) => (
              <th key={`${keyPrefix}-h-${idx}`}>{cell || `Col ${idx + 1}`}</th>
            ))}
          </tr>
        </thead>
        {body.length > 0 && (
          <tbody>
            {body.map((row, rIdx) => (
              <tr key={`${keyPrefix}-r-${rIdx}`}>
                {header.map((_, cIdx) => (
                  <td key={`${keyPrefix}-c-${rIdx}-${cIdx}`}>{row[cIdx] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
    </div>
  );
}

function renderStyledRuns(
  runs: StyledRun[] | undefined,
  fallbackText: string,
  keyPrefix: string
): ReactNode {
  if (!runs || runs.length === 0) {
    return fallbackText;
  }
  return runs.map((r, idx) => {
    let node: ReactNode = r.text;
    if (r.bold) node = <strong>{node}</strong>;
    if (r.italic) node = <em>{node}</em>;
    if (r.underline) node = <u>{node}</u>;
    return <span key={`${keyPrefix}-r-${idx}`}>{node}</span>;
  });
}

function renderStyledWordTable(
  styledRows: StyledTableCell[][],
  keyPrefix: string,
  opts?: {
    colWidthsPct?: number[];
    borderless?: boolean;
    hasHeaderRow?: boolean;
  }
) {
  if (styledRows.length === 0) return null;
  const headerRows = opts?.hasHeaderRow ? styledRows.slice(0, 1) : [];
  const bodyRows = opts?.hasHeaderRow ? styledRows.slice(1) : styledRows;

  function renderCellContent(cell: StyledTableCell, cellKey: string) {
    return cell.paragraphs.map((p, pIdx) => (
      <div
        key={`${cellKey}-p-${pIdx}`}
        style={{
          textAlign: p.align,
          marginBottom: pIdx < cell.paragraphs.length - 1 ? '0.35em' : 0,
        }}
      >
        {renderStyledRuns(p.runs, p.text, `${cellKey}-p-${pIdx}`)}
      </div>
    ));
  }

  return (
    <div
      key={keyPrefix}
      className={`reader-table-wrap${opts?.borderless ? ' is-borderless' : ''}`}
    >
      <table className={`reader-table${opts?.borderless ? ' is-borderless' : ''}`}>
        {opts?.colWidthsPct && opts.colWidthsPct.length > 0 && (
          <colgroup>
            {opts.colWidthsPct.map((pct, cIdx) => (
              <col key={`${keyPrefix}-col-${cIdx}`} style={{ width: `${pct}%` }} />
            ))}
          </colgroup>
        )}
        {headerRows.length > 0 && (
          <thead>
            {headerRows.map((row, rIdx) => (
              <tr key={`${keyPrefix}-hr-${rIdx}`}>
                {row.map((cell, cIdx) => (
                  <th
                    key={`${keyPrefix}-hc-${rIdx}-${cIdx}`}
                    colSpan={cell.colSpan}
                    rowSpan={cell.rowSpan}
                    style={{ verticalAlign: cell.vAlign }}
                  >
                    {renderCellContent(cell, `${keyPrefix}-hc-${rIdx}-${cIdx}`)}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
        )}
        {bodyRows.length > 0 && (
          <tbody>
            {bodyRows.map((row, rIdx) => (
              <tr key={`${keyPrefix}-br-${rIdx}`}>
                {row.map((cell, cIdx) => (
                  <td
                    key={`${keyPrefix}-bc-${rIdx}-${cIdx}`}
                    colSpan={cell.colSpan}
                    rowSpan={cell.rowSpan}
                    className={cell.shaded ? 'is-shaded' : undefined}
                    style={{ verticalAlign: cell.vAlign }}
                  >
                    {renderCellContent(cell, `${keyPrefix}-bc-${rIdx}-${cIdx}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
    </div>
  );
}

function renderDocumentBlocks(blocks: DocumentBlock[], keyPrefix: string) {
  const elements: ReactNode[] = [];
  let listBuffer: Array<{ text: string; runs?: StyledRun[] }> = [];

  function flushList(idx: number) {
    if (listBuffer.length === 0) return;
    elements.push(
      <ul key={`${keyPrefix}-ul-${idx}`}>
        {listBuffer.map((item, liIdx) => (
          <li key={`${keyPrefix}-li-${idx}-${liIdx}`}>
            {renderStyledRuns(item.runs, item.text, `${keyPrefix}-li-${idx}-${liIdx}`)}
          </li>
        ))}
      </ul>
    );
    listBuffer = [];
  }

  blocks.forEach((block, idx) => {
    if (block.type === 'list-item') {
      listBuffer.push({ text: block.text, runs: block.runs });
      return;
    }
    flushList(idx);
    if (block.type === 'heading') {
      const style = block.align ? { textAlign: block.align } : undefined;
      const children = renderStyledRuns(block.runs, block.text, `${keyPrefix}-h-${idx}`);
      if (block.level === 1) {
        elements.push(
          <h2 key={`${keyPrefix}-b-${idx}`} style={style}>
            {children}
          </h2>
        );
      } else if (block.level === 2) {
        elements.push(
          <h3 key={`${keyPrefix}-b-${idx}`} style={style}>
            {children}
          </h3>
        );
      } else {
        elements.push(
          <h4 key={`${keyPrefix}-b-${idx}`} style={style}>
            {children}
          </h4>
        );
      }
    } else if (block.type === 'image') {
      elements.push(
        <div
          key={`${keyPrefix}-img-${idx}`}
          style={{ textAlign: block.align ?? 'center', margin: '0.9rem 0' }}
        >
          <img src={block.src} alt={block.alt} className="doc-embedded-img" />
        </div>
      );
    } else if (block.type === 'page-break') {
      elements.push(<hr key={`${keyPrefix}-pb-${idx}`} className="doc-page-break" />);
    } else if (block.type === 'table') {
      const tableEl =
        block.styledRows && block.styledRows.length > 0
          ? renderStyledWordTable(block.styledRows, `${keyPrefix}-tbl-${idx}`, {
              colWidthsPct: block.colWidthsPct,
              borderless: block.borderless,
              hasHeaderRow: block.hasHeaderRow,
            })
          : renderDataTable(block.rows, `${keyPrefix}-tbl-${idx}`);
      if (tableEl) elements.push(tableEl);
    } else {
      const style =
        block.align || block.indentPx
          ? {
              ...(block.align ? { textAlign: block.align } : {}),
              ...(block.indentPx ? { paddingLeft: `${block.indentPx}px` } : {}),
            }
          : undefined;
      elements.push(
        <p key={`${keyPrefix}-b-${idx}`} style={style}>
          {renderStyledRuns(block.runs, block.text, `${keyPrefix}-p-${idx}`)}
        </p>
      );
    }
  });

  flushList(blocks.length);
  return elements;
}

function resolveBlobMime(effectiveMime: string, filename: string | undefined, kind: PreviewPayload['kind']): string {
  const lower = effectiveMime.toLowerCase();
  if (lower && lower !== 'application/octet-stream') {
    return lower;
  }
  const ext = filename?.split('.').pop()?.toLowerCase() ?? '';
  if (kind === 'pdf') return 'application/pdf';
  if (kind === 'image') {
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext) return `image/${ext}`;
    return 'image/png';
  }
  if (kind === 'video') {
    if (ext === 'webm') return 'video/webm';
    if (ext === 'ogv') return 'video/ogg';
    return 'video/mp4';
  }
  if (kind === 'audio') {
    if (ext === 'wav') return 'audio/wav';
    if (ext === 'ogg' || ext === 'oga') return 'audio/ogg';
    return 'audio/mpeg';
  }
  return lower || 'application/octet-stream';
}

export function DocumentPreview({
  viewUrl,
  mimeType,
  filename,
  title,
  onAccessError,
}: DocumentPreviewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imgDecodeFailed, setImgDecodeFailed] = useState(false);
  const [payload, setPayload] = useState<PreviewPayload | null>(null);

  const [fontSizePx, setFontSizePx] = useState(16);
  const [expanded, setExpanded] = useState(false);
  const [lightPaper, setLightPaper] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const [rawMode, setRawMode] = useState(false);
  const [imgFitWidth, setImgFitWidth] = useState(false);
  const [imgZoomPct, setImgZoomPct] = useState(100);

  const onAccessErrorRef = useRef(onAccessError);
  onAccessErrorRef.current = onAccessError;

  useEffect(() => {
    let active = true;
    let createdUrl: string | undefined;
    let extraObjectUrls: string[] = [];

    async function load() {
      setLoading(true);
      setError(null);
      setImgDecodeFailed(false);
      setRawMode(false);
      setImgZoomPct(100);
      setImgFitWidth(false);
      try {
        const res = await fetchViewOnce(viewUrl);
        if (!active) return;
        if (res.status !== 200 || !res.buffer) {
          const msg = res.error ?? 'Unable to view document';
          setError(msg);
          onAccessErrorRef.current?.(res.status, msg);
          return;
        }

        const effectiveMime =
          mimeType === 'auto' ? (res.contentType ?? 'application/octet-stream') : mimeType;
        const kind = classifyMime(effectiveMime, filename);
        if (kind === 'text') {
          const text = decodeTextBuffer(res.buffer);
          const textSubkind = classifyTextSubkind(effectiveMime, filename);
          let blocks: DocumentBlock[] | undefined;
          let tableRows: string[][] | undefined;

          if (textSubkind === 'markdown') {
            blocks = markdownToBlocks(text);
          } else if (textSubkind === 'csv') {
            tableRows = parseCsvRows(text, ',');
          } else if (textSubkind === 'tsv') {
            tableRows = parseCsvRows(text, '\t');
          } else if (textSubkind === 'rtf') {
            blocks = parseRtfToBlocks(text);
          }

          setPayload({
            kind,
            text,
            textSubkind,
            blocks,
            tableRows,
            sizeBytes: res.buffer.byteLength,
          });
        } else if (kind === 'archive') {
          try {
            const archive = await parseArchivePreview(res.buffer, filename, effectiveMime);
            if (!active) {
              archive.mediaObjectUrls?.forEach((u) => URL.revokeObjectURL(u));
              return;
            }
            extraObjectUrls = archive.mediaObjectUrls ?? [];
            setPayload({ kind: 'archive', archive, sizeBytes: res.buffer.byteLength });
          } catch {
            if (!active) return;
            setPayload({ kind: 'binary', sizeBytes: res.buffer.byteLength });
          }
        } else if (
          kind === 'image' ||
          kind === 'pdf' ||
          kind === 'video' ||
          kind === 'audio' ||
          kind === 'sandboxed'
        ) {
          const blobType = resolveBlobMime(effectiveMime, filename, kind);
          const blob = new Blob([res.buffer], { type: blobType });
          createdUrl = URL.createObjectURL(blob);
          setPayload({ kind, objectUrl: createdUrl, sizeBytes: res.buffer.byteLength });
        } else {
          setPayload({ kind: 'binary', sizeBytes: res.buffer.byteLength });
        }
      } catch {
        if (active) {
          setError('Network error while loading document preview');
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void load();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
      for (const url of extraObjectUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [viewUrl, mimeType, filename]);

  if (loading) {
    return <div className="preview-box muted">Loading secure preview…</div>;
  }

  if (error) {
    return <div className="alert alert-error">{error}</div>;
  }

  if (!payload) {
    return null;
  }

  const renderTextToolbar = (opts: { canToggleRaw?: boolean; canToggleWrap?: boolean }) => (
    <div className="reader-toolbar">
      <div className="reader-toolbar-group">
        <span className="reader-toolbar-label">Text Size</span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setFontSizePx((s) => Math.max(13, s - 1))}
          aria-label="Decrease text size"
        >
          A-
        </button>
        <span className="mono small">{fontSizePx}px</span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setFontSizePx((s) => Math.min(24, s + 1))}
          aria-label="Increase text size"
        >
          A+
        </button>
      </div>
      <div className="reader-toolbar-group">
        {opts.canToggleWrap && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setWrapLines((w) => !w)}
          >
            {wrapLines ? 'Wrap: On' : 'Wrap: Off'}
          </button>
        )}
        {opts.canToggleRaw && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setRawMode((r) => !r)}
          >
            {rawMode ? 'Formatted View' : 'Raw Text'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setLightPaper((p) => !p)}
        >
          {lightPaper ? 'Theme Paper' : 'Light Paper'}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setExpanded((ex) => !ex)}
        >
          {expanded ? 'Standard Height' : 'Expand Reader'}
        </button>
      </div>
    </div>
  );

  if (payload.kind === 'text') {
    const subkind = payload.textSubkind ?? 'prose';
    const hasFormattedView =
      (subkind === 'markdown' || subkind === 'rtf') &&
      Boolean(payload.blocks && payload.blocks.length > 0);
    const hasTableView =
      (subkind === 'csv' || subkind === 'tsv') &&
      Boolean(payload.tableRows && payload.tableRows.length > 0);
    const showFormatted = !rawMode && (hasFormattedView || hasTableView);
    const showProsePaper = !rawMode && subkind === 'prose';

    return (
      <div>
        {renderTextToolbar({
          canToggleRaw: hasFormattedView || hasTableView || subkind === 'prose',
          canToggleWrap: !showFormatted && !showProsePaper,
        })}

        {showFormatted && hasTableView && payload.tableRows && (
          <div
            className={`doc-paper${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px` }}
          >
            {renderDataTable(payload.tableRows, 'csv')}
          </div>
        )}

        {showFormatted && hasFormattedView && payload.blocks && (
          <div
            className={`doc-paper${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px` }}
          >
            <div className="doc-paper-inner">{renderDocumentBlocks(payload.blocks, 'doc')}</div>
          </div>
        )}

        {showProsePaper && (
          <div
            className={`doc-paper${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px` }}
          >
            <div className="doc-paper-inner">
              {(payload.text ?? '')
                .split(/\n{2,}/)
                .filter((p) => p.trim().length > 0)
                .map((para, idx) => (
                  <p key={`p-${idx}`}>{para}</p>
                ))}
              {!(payload.text ?? '').trim() && <p className="muted">(Empty text document)</p>}
            </div>
          </div>
        )}

        {!showFormatted && !showProsePaper && (
          <pre
            className={`preview-text${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}${!wrapLines ? ' is-nowrap' : ''}`}
            style={{ fontSize: `${fontSizePx}px`, lineHeight: 1.65 }}
          >
            {payload.text}
          </pre>
        )}
      </div>
    );
  }

  if (payload.kind === 'image' && payload.objectUrl) {
    if (imgDecodeFailed) {
      return (
        <div className="preview-box">
          <p>
            Image received ({formatBytesShort(payload.sizeBytes)}, <code>{mimeType}</code>), but your browser cannot decode this image codec inline.
          </p>
          <p className="muted small">
            Try uploading as JPEG, PNG, or WebP (or enable the Vault image optimizer on upload) for universal inline viewing.
          </p>
        </div>
      );
    }
    return (
      <div>
        <div className="reader-toolbar">
          <div className="reader-toolbar-group">
            <span className="reader-toolbar-label">Image Zoom</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setImgFitWidth(true);
                setImgZoomPct((z) => Math.max(50, z - 25));
              }}
            >
              Zoom -
            </button>
            <span className="mono small">{imgFitWidth ? `${imgZoomPct}%` : 'Fit'}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setImgFitWidth(true);
                setImgZoomPct((z) => Math.min(250, z + 25));
              }}
            >
              Zoom +
            </button>
          </div>
          <div className="reader-toolbar-group">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setImgFitWidth((f) => !f);
                setImgZoomPct(100);
              }}
            >
              {imgFitWidth ? 'Fit Screen' : 'Fit Full Width'}
            </button>
          </div>
        </div>
        <div className="preview-media">
          <img
            src={payload.objectUrl}
            alt={title}
            className={`preview-img${imgFitWidth ? ' is-fit-width' : ''}`}
            style={
              imgFitWidth
                ? { width: `${imgZoomPct}%`, maxWidth: 'none', maxHeight: 'none' }
                : undefined
            }
            onError={() => setImgDecodeFailed(true)}
          />
        </div>
      </div>
    );
  }

  if (payload.kind === 'video' && payload.objectUrl) {
    return (
      <div className="preview-media">
        <video
          src={payload.objectUrl}
          controls
          controlsList="nodownload"
          disablePictureInPicture
          onContextMenu={(e) => e.preventDefault()}
          className="preview-img"
          style={{ width: '100%', maxHeight: '72vh', background: '#000' }}
        />
      </div>
    );
  }

  if (payload.kind === 'audio' && payload.objectUrl) {
    return (
      <div className="preview-box">
        <p className="small muted" style={{ marginBottom: '0.65rem' }}>
          Streaming protected audio ({formatBytesShort(payload.sizeBytes)})
        </p>
        <audio
          src={payload.objectUrl}
          controls
          controlsList="nodownload"
          onContextMenu={(e) => e.preventDefault()}
          style={{ width: '100%' }}
        />
      </div>
    );
  }

  if (payload.kind === 'archive' && payload.archive) {
    const { format, entries, extractedText, blocks, sheets, slides, zipTextFiles, warnings } =
      payload.archive;
    const formatLabels: Record<typeof format, string> = {
      docx: 'Word Document (.docx)',
      xlsx: 'Excel Workbook (.xlsx)',
      pptx: 'PowerPoint Deck (.pptx)',
      odt: 'OpenDocument Text (.odt)',
      zip: 'Folder / ZIP Archive',
    };
    const fileEntries = entries.filter((e) => !e.isDir);
    const hasRichOfficeView =
      !rawMode &&
      ((blocks && blocks.length > 0) ||
        (sheets && sheets.length > 0) ||
        (slides && slides.length > 0));

    return (
      <div className="preview-archive">
        <div className="preview-box" style={{ marginBottom: '0.75rem', padding: '0.9rem 1.15rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong>{formatLabels[format]}</strong>
            <span className="muted small">
              {fileEntries.length} {fileEntries.length === 1 ? 'file' : 'files'} · {formatBytesShort(payload.sizeBytes)}
            </span>
          </div>
          {warnings.map((w) => (
            <p key={w} className="muted small" style={{ marginTop: '0.4rem' }}>
              {w}
            </p>
          ))}
        </div>

        {renderTextToolbar({
          canToggleRaw: Boolean(extractedText && (blocks || sheets || slides)),
          canToggleWrap: rawMode,
        })}

        {hasRichOfficeView && blocks && blocks.length > 0 && (
          <div
            className={`doc-paper${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px` }}
          >
            <div className="doc-paper-inner">{renderDocumentBlocks(blocks, 'office')}</div>
          </div>
        )}

        {hasRichOfficeView && sheets && sheets.length > 0 && (
          <div
            className={`doc-paper${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px` }}
          >
            {sheets.map((sheet, sIdx) => (
              <div key={`sheet-${sheet.name}-${sIdx}`} style={{ marginBottom: '1.25rem' }}>
                <h3 style={{ marginTop: 0 }}>{sheet.name}</h3>
                {sheet.rows.length > 0 ? (
                  renderDataTable(sheet.rows, `xlsx-${sIdx}`)
                ) : (
                  <p className="muted small">(Empty worksheet)</p>
                )}
              </div>
            ))}
          </div>
        )}

        {hasRichOfficeView && slides && slides.length > 0 && (
          <div
            className={`doc-paper${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px` }}
          >
            <div className="doc-paper-inner">
              {slides.map((slide, idx) => (
                <div key={`slide-${idx}`} className="doc-slide-card">
                  <span className="doc-slide-badge">{slide.title}</span>
                  {slide.blocks.length > 0 ? (
                    renderDocumentBlocks(slide.blocks, `slide-${idx}`)
                  ) : (
                    <p className="muted small">(No text content on slide)</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {!hasRichOfficeView && format !== 'zip' && extractedText && (
          <pre
            className={`preview-text${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px`, lineHeight: 1.65 }}
          >
            {extractedText}
          </pre>
        )}

        {format === 'zip' && zipTextFiles && zipTextFiles.length > 0 && (
          <div
            className={`doc-paper${expanded ? ' is-expanded' : ''}${lightPaper ? ' is-light-paper' : ''}`}
            style={{ fontSize: `${fontSizePx}px`, marginBottom: '0.85rem' }}
          >
            {zipTextFiles.map((zf) => (
              <div key={zf.name} className="doc-slide-card">
                <span className="doc-slide-badge">{zf.name}</span>
                <pre
                  className="preview-text"
                  style={{
                    fontSize: `${Math.max(13, fontSizePx - 1)}px`,
                    lineHeight: 1.6,
                    marginBottom: 0,
                  }}
                >
                  {zf.content}
                </pre>
              </div>
            ))}
          </div>
        )}

        {format === 'zip' && entries.length > 0 && (
          <div className="preview-box">
            <p className="small muted" style={{ marginBottom: '0.5rem', fontWeight: 600 }}>
              Files inside {filename || title}:
            </p>
            <div className="reader-table-wrap" style={{ maxHeight: '300px', overflowY: 'auto', marginBottom: 0 }}>
              <table className="reader-table">
                <thead>
                  <tr>
                    <th>Path</th>
                    <th>Size</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.slice(0, 200).map((entry) => (
                    <tr key={entry.name}>
                      <td className="mono small">{entry.name}</td>
                      <td className="small muted">
                        {entry.isDir ? 'Folder' : formatBytesShort(entry.uncompressedSize)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  if ((payload.kind === 'pdf' || payload.kind === 'sandboxed') && payload.objectUrl) {
    return (
      <div>
        <div className="reader-toolbar">
          <span className="reader-toolbar-label">
            {payload.kind === 'pdf' ? 'PDF Document Viewer' : 'Sandboxed Document Viewer'}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setExpanded((ex) => !ex)}
          >
            {expanded ? 'Standard Height' : 'Expand Reader'}
          </button>
        </div>
        <iframe
          src={payload.objectUrl}
          title={title}
          sandbox={payload.kind === 'sandboxed' ? '' : undefined}
          className={`preview-frame${expanded ? ' is-expanded' : ''}`}
        />
      </div>
    );
  }

  return (
    <div className="preview-box">
      <p>
        Binary document verified ({payload.sizeBytes.toLocaleString()} bytes, <code>{mimeType}</code>).
      </p>
      <p className="muted small">
        Inline rendering is not available for this binary format. Download is available only if your permission includes Download.
      </p>
    </div>
  );
}
