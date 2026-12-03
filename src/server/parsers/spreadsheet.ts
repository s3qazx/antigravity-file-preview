import fs from 'node:fs/promises';
import * as XLSX from 'xlsx';
import type {
  FileMeta,
  LoadFileOptions,
  SheetMerge,
  SheetSummary,
  SpreadsheetCell,
  SpreadsheetPayload,
} from '../../shared/types.js';

interface CachedWorkbook {
  key: string;
  wb: XLSX.WorkBook;
  sheets: SheetSummary[];
  accessedAt: number;
}

const MAX_CACHE_ENTRIES = 3;
const workbookCache = new Map<string, CachedWorkbook>();
const zhCollator = new Intl.Collator('zh-CN', { numeric: true });

function colIndexToLetter(index: number): string {
  let n = index;
  let s = '';
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

async function getWorkbook(meta: FileMeta): Promise<CachedWorkbook> {
  const cacheKey = `${meta.path}::${meta.mtimeMs}::${meta.size}`;
  const cached = workbookCache.get(cacheKey);
  if (cached) {
    cached.accessedAt = Date.now();
    return cached;
  }

  const buf = await fs.readFile(meta.path);
  let wb: XLSX.WorkBook;

  if (meta.ext === '.csv' || meta.ext === '.tsv') {
    const text = buf.toString('utf-8').replace(/^\uFEFF/, '');
    wb = XLSX.read(text, {
      type: 'string',
      FS: meta.ext === '.tsv' ? '\t' : undefined,
      raw: false,
      cellFormula: true,
      cellDates: true,
    });
  } else {
    wb = XLSX.read(buf, {
      type: 'buffer',
      codepage: 65001,
      cellFormula: true,
      cellDates: true,
      cellNF: true,
    });
  }

  const sheets: SheetSummary[] = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const ref = ws?.['!ref'];
    if (!ref) return { name, rowCount: 0, colCount: 0 };
    const range = XLSX.utils.decode_range(ref);
    return {
      name,
      rowCount: Math.max(0, range.e.r - range.s.r + 1),
      colCount: Math.max(0, range.e.c - range.s.c + 1),
    };
  });

  if (workbookCache.size >= MAX_CACHE_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [k, v] of workbookCache.entries()) {
      if (v.accessedAt < oldestTime) {
        oldestTime = v.accessedAt;
        oldestKey = k;
      }
    }
    if (oldestKey) workbookCache.delete(oldestKey);
  }

  const entry: CachedWorkbook = {
    key: cacheKey,
    wb,
    sheets,
    accessedAt: Date.now(),
  };
  workbookCache.set(cacheKey, entry);
  return entry;
}

function formatCellValue(cell: XLSX.CellObject | undefined): SpreadsheetCell {
  if (!cell) return { v: '' };
  let v = '';
  if (typeof cell.w === 'string') {
    v = cell.w;
  } else if (cell.v instanceof Date) {
    v = cell.v.toISOString().slice(0, 19).replace('T', ' ');
  } else if (cell.v !== undefined && cell.v !== null) {
    v = String(cell.v);
  }
  const result: SpreadsheetCell = { v };
  if (cell.f) result.f = `=${cell.f}`;
  if (cell.t) result.t = cell.t;
  return result;
}

export async function parseSpreadsheet(
  meta: FileMeta,
  options: LoadFileOptions,
): Promise<SpreadsheetPayload> {
  const { wb, sheets } = await getWorkbook(meta);
  const activeSheet =
    options.sheet && wb.SheetNames.includes(options.sheet)
      ? options.sheet
      : wb.SheetNames[0] || '';

  const pageSize = Math.min(Math.max(options.pageSize ?? 200, 20), 500);
  const requestedPage = Math.max(options.page ?? 1, 1);
  const search = (options.search ?? '').trim();
  const sortCol = typeof options.sortCol === 'number' ? options.sortCol : null;
  const sortDir = options.sortDir === 'asc' || options.sortDir === 'desc' ? options.sortDir : null;

  if (!activeSheet || !wb.Sheets[activeSheet]) {
    return {
      kind: 'spreadsheet',
      meta,
      sheets,
      activeSheet,
      headers: [],
      rows: [],
      merges: [],
      page: 1,
      pageSize,
      totalRows: 0,
      filteredRows: 0,
      totalCols: 0,
      search,
      sortCol: null,
      sortDir: null,
    };
  }

  const ws = wb.Sheets[activeSheet];
  const ref = ws['!ref'];
  if (!ref) {
    return {
      kind: 'spreadsheet',
      meta,
      sheets,
      activeSheet,
      headers: [],
      rows: [],
      merges: [],
      page: 1,
      pageSize,
      totalRows: 0,
      filteredRows: 0,
      totalCols: 0,
      search,
      sortCol: null,
      sortDir: null,
    };
  }

  const range = XLSX.utils.decode_range(ref);
  const maxCols = Math.min(range.e.c - range.s.c + 1, 200);
  const totalRawRows = range.e.r - range.s.r + 1;

  // 提取第一行作为列头
  const headers: string[] = [];
  for (let c = 0; c < maxCols; c++) {
    const addr = XLSX.utils.encode_cell({ r: range.s.r, c: range.s.c + c });
    const val = formatCellValue(ws[addr]).v.trim();
    headers.push(val || colIndexToLetter(c));
  }

  // 构建数据行（跳过表头第 0 行）：无搜索且无排序时仅格式化当前页，避免大表全量遍历
  const dataRowCount = Math.max(0, totalRawRows - 1);
  let filteredRows = dataRowCount;
  let page = requestedPage;
  let startIdx = 0;
  let pageRows: SpreadsheetCell[][] = [];

  if (!search && (sortCol === null || !sortDir || sortCol < 0 || sortCol >= maxCols)) {
    const totalPages = Math.max(1, Math.ceil(dataRowCount / pageSize));
    page = Math.min(requestedPage, totalPages);
    startIdx = (page - 1) * pageSize;
    const endIdx = Math.min(dataRowCount, startIdx + pageSize);
    for (let r = 1 + startIdx; r < 1 + endIdx; r++) {
      const row: SpreadsheetCell[] = [];
      for (let c = 0; c < maxCols; c++) {
        const addr = XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
        row.push(formatCellValue(ws[addr]));
      }
      pageRows.push(row);
    }
  } else {
    const allRows: SpreadsheetCell[][] = [];
    for (let r = 1; r < totalRawRows; r++) {
      const row: SpreadsheetCell[] = [];
      for (let c = 0; c < maxCols; c++) {
        const addr = XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
        row.push(formatCellValue(ws[addr]));
      }
      allRows.push(row);
    }

    let workingRows = allRows;
    if (search) {
      const lower = search.toLowerCase();
      workingRows = workingRows.filter((row) =>
        row.some(
          (cell) =>
            cell.v.toLowerCase().includes(lower) ||
            (cell.f && cell.f.toLowerCase().includes(lower)),
        ),
      );
    }

    if (sortCol !== null && sortDir && sortCol >= 0 && sortCol < maxCols) {
      const dirFactor = sortDir === 'asc' ? 1 : -1;
      workingRows = [...workingRows].sort((a, b) => {
        const av = a[sortCol]?.v ?? '';
        const bv = b[sortCol]?.v ?? '';
        const an = Number(av.replace(/,/g, ''));
        const bn = Number(bv.replace(/,/g, ''));
        if (av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)) {
          return (an - bn) * dirFactor;
        }
        return zhCollator.compare(av, bv) * dirFactor;
      });
    }

    filteredRows = workingRows.length;
    const totalPages = Math.max(1, Math.ceil(filteredRows / pageSize));
    page = Math.min(requestedPage, totalPages);
    startIdx = (page - 1) * pageSize;
    pageRows = workingRows.slice(startIdx, startIdx + pageSize);
  }

  // 仅在未过滤且未排序时映射当前页的合并单元格
  const merges: SheetMerge[] = [];
  if (!search && sortCol === null && Array.isArray(ws['!merges'])) {
    const pageStartOrigRow = range.s.r + 1 + startIdx;
    const pageEndOrigRow = pageStartOrigRow + pageRows.length - 1;
    for (const m of ws['!merges']) {
      if (m.s.r >= pageStartOrigRow && m.e.r <= pageEndOrigRow && m.e.c < range.s.c + maxCols) {
        merges.push({
          s: { r: m.s.r - pageStartOrigRow, c: m.s.c - range.s.c },
          e: { r: m.e.r - pageStartOrigRow, c: m.e.c - range.s.c },
        });
      }
    }
  }

  return {
    kind: 'spreadsheet',
    meta,
    sheets,
    activeSheet,
    headers,
    rows: pageRows,
    merges,
    page,
    pageSize,
    totalRows: dataRowCount,
    filteredRows,
    totalCols: maxCols,
    search,
    sortCol,
    sortDir,
  };
}
