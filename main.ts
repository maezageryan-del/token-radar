// Launch Ledger entrypoint.
// Reads one snapshot, fits both models at runtime, and writes the board,
// an offline dashboard and the dossier. Stdlib only, no network, and fully
// deterministic: same snapshot in, byte-identical board out.
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input') out.input = argv[++i];
    else if (argv[i] === '--output') out.output = argv[++i];
  }
  return out;
}

function resolveInput(raw) {
  let p = raw || '/input/snapshot.json';
  try {
    if (statSync(p).isDirectory()) p = join(p, 'snapshot.json');
  } catch { /* let readFileSync report the real error */ }
  return p;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const input = resolveInput(args.input || process.env.MAKEFUN_INPUT_DIR);
  const output = args.output || process.env.MAKEFUN_OUTPUT_DIR || '/output';

  const snap = JSON.parse(readFileSync(input, 'utf8'));
  if (!Array.isArray(snap.protocols) || !Array.isArray(snap.watchlist) || !snap.as_of) {
    throw new Error('snapshot must carry as_of, protocols[] and watchlist[]');
  }
  const data = build(snap);

  // Fail loudly rather than ship a board that breaks its own contract:
  // ranks are 1..N, implied value never rises, every watchlist slug ranks,
  // and every farm plan carries 3-12 steps of readable length.
  const rankedSlugs = new Set(data.rows.map((r) => r.slug));
  const problems = [];
  if (data.rows.length < 100) problems.push(`only ${data.rows.length} ranked rows`);
  data.rows.forEach((r, i) => {
    if (r.rank !== i + 1) problems.push(`rank gap at ${r.slug}`);
    if (i > 0 && data.rows[i - 1].implied_value_usd < r.implied_value_usd) {
      problems.push(`implied value rises at rank ${r.rank}`);
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) problems.push(`farm steps at ${r.slug}`);
    for (const step of r.farm_steps) {
      if (step.length < 20 || step.length > 600) problems.push(`farm step length at ${r.slug}`);
    }
  });
  for (const slug of snap.watchlist) {
    if (!rankedSlugs.has(slug)) problems.push(`watchlist slug not ranked: ${slug}`);
  }
  if (problems.length) throw new Error('board contract broken: ' + problems.slice(0, 5).join('; '));

  mkdirSync(output, { recursive: true });
  const board = { as_of: data.as_of, model: data.model, count: data.rows.length, rows: data.rows };
  writeFileSync(join(output, 'board.json'), JSON.stringify(board, null, 2) + '\n');

  const dashOut = join(output, 'dashboard');
  mkdirSync(dashOut, { recursive: true });
  cpSync(join(here, 'dashboard'), dashOut, { recursive: true });
  writeFileSync(join(dashOut, 'data.js'), 'window.__RADAR__ = ' + JSON.stringify(data) + ';\n');

  const shotsSrc = join(here, 'screenshots');
  if (existsSync(shotsSrc)) cpSync(shotsSrc, join(output, 'screenshots'), { recursive: true });

  // buildDossier returns the dossier JSON as bytes; write them verbatim.
  // (Stringifying the byte array would explode it into a numeric-key object.)
  const dossier = buildDossier(output, { text_max_bytes: 65536 });
  writeFileSync(join(output, 'dossier.json'), dossier);

  console.log(`Launch Ledger: ${data.rows.length} ranked, total implied $${data.stats.total_implied_usd.toLocaleString('en-US')}, verdicts ${JSON.stringify(data.stats.verdict_counts)}`);
}

main();
