// Dossier builder for the token-radar dashboard (Node 22, standard library
// only). Writes the makefun/dossier/v1 document the judge reads: the
// screenshots (first by name is the cover) plus a text of the dashboard's
// source, capped at caps.text_max_bytes UTF-8 bytes.
//
// Text shape: a "## Dashboard" block (file count, total bytes, every file's
// path with its size), then "## Source", each text file (.html .css .js
// .json .mjs .svg .md .txt) by path with its size, line count and contents
// in a fenced block. Files that fit go in whole, in path order; the first
// that does not is cut at its last complete line that fits, with a line
// naming how many lines are not shown, and a last line naming how many
// whole files and bytes were left out. This entry's dashboard source fits
// whole, so the cut path is a guard, not the normal route.
//
// The JSON is canonical: object keys in code-unit order, no whitespace, so
// one value has exactly one spelling and byte comparison is meaningful.

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DOSSIER_SCHEMA = 'makefun/dossier/v1';
export const DOSSIER_MAX_BYTES = 4 * 1024 * 1024;
export const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const TEXT_FILE = /\.(?:html|css|js|json|mjs|svg|md|txt)$/;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

export interface DossierCaps {
  text_max_bytes: number;
  screenshots?: { max: number; max_bytes: number };
  dashboard?: { max_files: number; max_bytes: number };
}

export class DossierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DossierError';
  }
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byteLength = (s: string): number => Buffer.byteLength(s, 'utf8');
const opensWith = (bytes: Uint8Array, magic: number[]): boolean =>
  bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: ${value} is not finite`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('canonicalJson: only plain objects and arrays');
    }
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort(byCodeUnit)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  throw new TypeError(`canonicalJson: a ${typeof value} has no JSON form`);
}

interface DashFile { path: string; size: number }

function dashboardFiles(root: string, caps: { max_files: number; max_bytes: number } | null): DashFile[] {
  let st;
  try {
    st = lstatSync(root);
  } catch {
    throw new DossierError('buildDossier: no dashboard/ directory');
  }
  if (!st.isDirectory()) throw new DossierError('buildDossier: dashboard is not a directory');
  const out: DashFile[] = [];
  let bytes = 0;
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop()!;
    for (const e of readdirSync(rel === '' ? root : join(root, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name.startsWith('.')) throw new DossierError(`buildDossier: dashboard/${p} is a dot-directory`);
        stack.push(p);
      } else if (e.isFile()) {
        if (!PLAIN_NAME.test(e.name)) throw new DossierError(`buildDossier: dashboard/${p}: bad file name`);
        const size = lstatSync(join(root, p)).size;
        out.push({ path: p, size });
        bytes += size;
        if (caps !== null && out.length > caps.max_files) {
          throw new DossierError(`buildDossier: dashboard/ holds more than ${caps.max_files} files`);
        }
        if (caps !== null && bytes > caps.max_bytes) {
          throw new DossierError(`buildDossier: dashboard/ files exceed ${caps.max_bytes} bytes`);
        }
      } else {
        throw new DossierError(`buildDossier: dashboard/${p} is neither a file nor a directory`);
      }
    }
  }
  return out.sort((a, b) => byCodeUnit(a.path, b.path));
}

function lineCount(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  let n = 0;
  for (const b of bytes) if (b === 0x0a) n++;
  return bytes[bytes.length - 1] === 0x0a ? n : n + 1;
}

function fenceFor(body: string): string {
  let longest = 0;
  for (const run of body.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

export function buildDossier(dir: string, caps: DossierCaps): Uint8Array {
  const max = caps.text_max_bytes;
  if (!Number.isSafeInteger(max) || max <= 0) {
    throw new DossierError(`buildDossier: caps.text_max_bytes must be a positive integer, not ${String(max)}`);
  }
  const maxImages = caps.screenshots?.max ?? 8;
  const maxImageBytes = caps.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES;
  const files = dashboardFiles(join(dir, 'dashboard'), caps.dashboard ?? null);

  let shotNames: string[];
  try {
    shotNames = readdirSync(join(dir, 'screenshots'), { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort(byCodeUnit);
  } catch {
    throw new DossierError('buildDossier: no screenshots/ directory: the first screenshot is the cover');
  }
  if (shotNames.length === 0) throw new DossierError('buildDossier: screenshots/ holds no image');
  if (shotNames.length > maxImages) {
    throw new DossierError(`buildDossier: screenshots/ holds ${shotNames.length} files, over ${maxImages}`);
  }
  const images = shotNames.map((name) => {
    if (!PLAIN_NAME.test(name)) throw new DossierError(`buildDossier: screenshots/${name}: bad file name`);
    const bytes = readFileSync(join(dir, 'screenshots', name));
    if (bytes.length > maxImageBytes) {
      throw new DossierError(`buildDossier: screenshots/${name} is ${bytes.length} bytes, over ${maxImageBytes}`);
    }
    const media_type = opensWith(bytes, PNG_MAGIC) ? 'image/png'
      : opensWith(bytes, JPEG_MAGIC) ? 'image/jpeg' : null;
    if (media_type === null) throw new DossierError(`buildDossier: screenshots/${name} is neither a PNG nor a JPEG`);
    return {
      name,
      media_type,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      base64: Buffer.from(bytes).toString('base64'),
    };
  });

  const head = [
    '## Dashboard',
    '',
    `Files: ${files.length} (${files.reduce((n, f) => n + f.size, 0)} bytes)`,
    ...files.map((f) => `- ${f.path} (${f.size} bytes)`),
    '',
    '## Source',
    '',
    '',
  ].join('\n');

  interface Section { heading: string; block: string; text: string; bytes: number; lines: number; size: number }
  const sections: Section[] = files
    .filter((f) => TEXT_FILE.test(f.path))
    .map((f) => {
      const bytes = readFileSync(join(dir, 'dashboard', f.path));
      const text = new TextDecoder('utf-8').decode(bytes);
      const lines = lineCount(bytes);
      const heading = `### ${f.path}\n\n${bytes.length} bytes, ${lines} line${lines === 1 ? '' : 's'}\n\n`;
      if (bytes.length === 0) return { heading, block: '', text, bytes: 0, lines, size: byteLength(heading) };
      const fence = fenceFor(text);
      const ext = f.path.slice(f.path.lastIndexOf('.') + 1);
      const lang = ext === 'mjs' ? 'js' : ext;
      const block = `${fence}${lang}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n\n`;
      return { heading, block, text, bytes: bytes.length, lines, size: byteLength(heading) + byteLength(block) };
    });

  const restBytes = new Array<number>(sections.length + 1).fill(0);
  for (let k = sections.length - 1; k >= 0; k--) {
    restBytes[k] = restBytes[k + 1]! + (k + 1 < sections.length ? sections[k + 1]!.bytes : 0);
  }
  const cutLine = (count: number, bytes: number): string =>
    `[Cut at ${max} bytes: ${count} file${count === 1 ? '' : 's'} and ${bytes} bytes left out.]\n`;

  let out = head;
  let used = byteLength(head);
  if (used + byteLength(cutLine(0, 0)) > max) {
    throw new DossierError(`buildDossier: caps.text_max_bytes ${max} cannot hold the Dashboard block`);
  }
  let kept = 0;
  for (; kept < sections.length; kept++) {
    const section = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const tail = restCount === 0 ? 0 : byteLength(cutLine(restCount, restBytes[kept]!));
    if (used + section.size + tail > max) break;
    out += section.heading + section.block;
    used += section.size;
  }
  if (kept < sections.length) {
    // Cut the first file that does not fit at its last complete line that does.
    const first = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const after = restBytes[kept]!;
    const room = max - used;
    const fence = fenceFor(first.text);
    const ext = files.filter((f) => TEXT_FILE.test(f.path))[kept]!.path;
    const lang = ext.slice(ext.lastIndexOf('.') + 1) === 'mjs' ? 'js' : ext.slice(ext.lastIndexOf('.') + 1);
    const open = `${fence}${lang}\n`;
    const close = `${fence}\n\n`;
    const note = (k: number): string => `[${first.lines - k} of this file's ${first.lines} lines not shown.]\n`;
    const srcLines = first.text.split('\n');
    let best = 0;
    let shown = 0;
    let raw = 0;
    const rawBytes = Buffer.from(first.text, 'utf8');
    for (let k = 1; k < first.lines; k++) {
      shown += byteLength(srcLines[k - 1]!) + 1;
      raw = rawBytes.indexOf(0x0a, raw) + 1;
      const fixed = byteLength(first.heading) + byteLength(open) + byteLength(close);
      if (fixed + shown + byteLength(note(k)) + byteLength(cutLine(restCount, after + (first.bytes - raw))) <= room) {
        best = k;
      }
    }
    if (best === 0 || first.bytes === 0) {
      out += cutLine(restCount + 1, after + first.bytes);
    } else {
      let rawEnd = 0;
      for (let k = 0; k < best; k++) rawEnd = rawBytes.indexOf(0x0a, rawEnd) + 1;
      const headText = srcLines.slice(0, best).map((l) => `${l}\n`).join('');
      out += `${first.heading}${open}${headText}${close}${note(best)}${cutLine(restCount, after + (first.bytes - rawEnd))}`;
    }
  }
  if (byteLength(out) > max) throw new DossierError(`buildDossier: text exceeds ${max} bytes`);

  const doc = { schema: DOSSIER_SCHEMA, cover: 0, text: out.replace(/\n+$/, '\n'), images };
  const bytes = Buffer.from(canonicalJson(doc), 'utf8');
  if (bytes.length > DOSSIER_MAX_BYTES) {
    throw new DossierError(`buildDossier: the dossier is ${bytes.length} bytes, over ${DOSSIER_MAX_BYTES}`);
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}
