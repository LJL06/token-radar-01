// Token launch radar (Node 22, standard library only, no network).
//
// Reads the sealed DefiLlama snapshot, ranks every protocol that records no
// token and is not a wrapped/staked/bridged product of one that trades, and
// writes the board, the dashboard data, a copy of dashboard/ and
// screenshots/, and dossier.json for the judge. The model, the farm plans
// and the leave-one-out validation all live in lib/model.ts; every figure
// on the page is recomputed from the snapshot on each run, and two runs on
// the same snapshot write the same bytes.
//
// In the grader: /input/snapshot.json in, /output out. Locally:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: board refused by local gate check: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dash = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));

// Screenshots ship as base64 text (screenshots/<name>.png.b64) because the
// repository was populated through a text-only push route; decode them back
// to the exact PNG bytes here. A plain .png in screenshots/ is copied as-is.
function copyScreenshots(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const written: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    if (name.endsWith('.b64')) {
      const target = name.slice(0, -'.b64'.length);
      const bytes = Buffer.from(readFileSync(path, 'utf8').replace(/\s+/g, ''), 'base64');
      writeFileSync(join(to, target), bytes);
      written.push(target);
    } else {
      copyFileSync(path, join(to, name));
      written.push(name);
    }
  }
  return written;
}

const shots = copyScreenshots(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images: hand in 3 (board, detail, filtered)\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: bad image name\n`);
    process.exit(1);
  }
}

// Dossier last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols reconciled, `
  + `${radar.watchlist_covered}/${snapshot.watchlist.length} watchlist covered, `
  + `${board.length} board rows (${radar.early_size} early below floor, `
  + `${radar.above_floor_unlisted} above floor unlisted, ${radar.live_size} token-recorded set aside)\n`
  + `token radar: leave-one-out on ${radar.validation.n} calibration peers: `
  + `median fold error ${radar.validation.median_fold_error.toFixed(2)}x, `
  + `80% interval hit ${(radar.validation.interval80_hit_rate * 100).toFixed(1)}%\n`
  + `token radar: wrote board.json, data.js, dashboard (${dash.length} files), `
  + `screenshots (${shots.length}) and dossier.json to ${out}\n`,
);
