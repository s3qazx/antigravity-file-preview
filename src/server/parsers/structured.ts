import fs from 'node:fs/promises';
import type {
  FileMeta,
  IpynbPayload,
  JsonlPayload,
  JsonPayload,
  LoadFileOptions,
  NotebookCell,
  NotebookOutput,
} from '../../shared/types.js';
import { SIZE_LIMITS } from '../security.js';

export async function parseJson(meta: FileMeta): Promise<JsonPayload> {
  if (meta.size > SIZE_LIMITS.TEXT) {
    throw new Error('JSON 文件超过 5 MB 预览上限');
  }
  const raw = await fs.readFile(meta.path, 'utf-8');
  try {
    const parsed = JSON.parse(raw);
    return {
      kind: 'json',
      meta,
      raw,
      parsed,
    };
  } catch (err) {
    return {
      kind: 'json',
      meta,
      raw,
      parsed: null,
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function parseJsonl(
  meta: FileMeta,
  options: LoadFileOptions,
): Promise<JsonlPayload> {
  if (meta.size > SIZE_LIMITS.TEXT * 4) {
    throw new Error('JSONL 文件超过 20 MB 预览上限');
  }
  const raw = await fs.readFile(meta.path, 'utf-8');
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const pageSize = Math.min(Math.max(options.pageSize ?? 100, 20), 300);
  const totalPages = Math.max(1, Math.ceil(lines.length / pageSize));
  const page = Math.min(Math.max(options.page ?? 1, 1), totalPages);
  const start = (page - 1) * pageSize;
  const slice = lines.slice(start, start + pageSize);

  const colSet = new Set<string>();
  const rows: Record<string, string>[] = slice.map((line, idx) => {
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const record: Record<string, string> = {};
        for (const [k, v] of Object.entries(obj)) {
          colSet.add(k);
          record[k] = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '');
        }
        return record;
      }
      colSet.add('value');
      return { value: JSON.stringify(obj) };
    } catch {
      colSet.add('_raw');
      return { _raw: `[Line ${start + idx + 1} invalid JSON] ${line}` };
    }
  });

  return {
    kind: 'jsonl',
    meta,
    columns: Array.from(colSet).slice(0, 80),
    rows,
    totalLines: lines.length,
    page,
    pageSize,
    rawExcerpt: slice.slice(0, 50).join('\n'),
  };
}

function joinSource(src: unknown): string {
  if (Array.isArray(src)) return src.map(String).join('');
  if (typeof src === 'string') return src;
  return '';
}

export async function parseIpynb(meta: FileMeta): Promise<IpynbPayload> {
  const raw = await fs.readFile(meta.path, 'utf-8');
  const nb = JSON.parse(raw) as {
    metadata?: { kernelspec?: { display_name?: string; name?: string } };
    cells?: Array<{
      cell_type?: string;
      source?: unknown;
      execution_count?: number | null;
      outputs?: Array<Record<string, unknown>>;
    }>;
  };

  const kernelName =
    nb.metadata?.kernelspec?.display_name ||
    nb.metadata?.kernelspec?.name ||
    'Unknown Kernel';

  const cells: NotebookCell[] = (nb.cells ?? []).map((cell, index) => {
    const cellType =
      cell.cell_type === 'markdown' || cell.cell_type === 'code' ? cell.cell_type : 'raw';
    const outputs: NotebookOutput[] = [];

    for (const out of cell.outputs ?? []) {
      const outType = String(out.output_type ?? '');
      if (outType === 'stream') {
        outputs.push({ type: 'stream', text: joinSource(out.text) });
      } else if (outType === 'error') {
        const tb = Array.isArray(out.traceback)
          ? out.traceback.map(String).join('\n').replace(/\u001b\[[0-9;]*m/g, '')
          : '';
        outputs.push({
          type: 'error',
          ename: String(out.ename ?? 'Error'),
          evalue: String(out.evalue ?? ''),
          text: tb,
        });
      } else if (outType === 'display_data' || outType === 'execute_result') {
        const data = (out.data ?? {}) as Record<string, unknown>;
        if (data['image/png']) {
          const b64 = joinSource(data['image/png']).replace(/\s+/g, '');
          outputs.push({ type: 'image', dataUri: `data:image/png;base64,${b64}` });
        } else if (data['image/jpeg']) {
          const b64 = joinSource(data['image/jpeg']).replace(/\s+/g, '');
          outputs.push({ type: 'image', dataUri: `data:image/jpeg;base64,${b64}` });
        } else if (data['text/html']) {
          outputs.push({ type: 'html', html: joinSource(data['text/html']) });
        } else if (data['text/plain']) {
          outputs.push({ type: 'text', text: joinSource(data['text/plain']) });
        }
      }
    }

    return {
      index,
      cellType,
      source: joinSource(cell.source),
      executionCount: cell.execution_count ?? null,
      outputs,
    };
  });

  return {
    kind: 'ipynb',
    meta,
    kernelName,
    cells,
  };
}
