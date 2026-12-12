// Prints a text summary of a real replay: header facts, tracking flags, detected segments and issue verdicts.
// usage: node tools/inspect-replay.mjs <file.bsri>
import { readFileSync } from 'node:fs';
import { decodeReplay, Replay, FRAME } from '../src/ReplayViewer/wwwroot/js/model.js';
import { analyze } from '../src/ReplayViewer/wwwroot/js/analysis.js';

const file = process.argv[2];
const replay = new Replay(await decodeReplay(new Uint8Array(readFileSync(file))));
const H = replay.header;
const A = analyze(replay);
const f = (x, d = 3) => (x == null ? '-' : Number(x).toFixed(d));

console.log('level     ', H.level?.name, '|', H.difficulty?.characteristic, H.difficulty?.difficulty, '| end', H.end?.state);
console.log('device    ', JSON.stringify(H.device));
console.log('frames    ', replay.frameCount, 'median dt', f(A.medianDt * 1000, 2), 'ms');
console.log('notes     ', H.notes?.length, 'cuts', H.cuts?.length, 'misses', H.misses?.length, 'walls', H.walls?.length, 'wallHits', H.wallHits?.length);

// Raw flag summary per device
const flagsAt = (i) => replay.f[i * replay.stride + FRAME.FLAGS];
for (const [name, shift] of [['head', 0], ['left', 7], ['right', 14]]) {
  const hist = new Map();
  for (let i = 0; i < replay.frameCount; i++) { const v = (flagsAt(i) >> shift) & 127; hist.set(v, (hist.get(v) || 0) + 1); }
  console.log(`flags ${name.padEnd(5)}`, [...hist].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v.toString(2).padStart(7, '0')}:${n}`).join('  '));
}
console.log('stats     ', JSON.stringify(A.stats));
console.log('\nsegments (', A.segments.length, ')');
for (const s of A.segments.slice(0, 60)) console.log(' ', f(s.t0), '-', f(s.t1), `${s.frames}f`, s.text);
console.log('\nissues (', A.issues.length, ')');
for (const i of A.issues) console.log(' ', f(i.tRef ?? i.t, 2), i.title, i.hand ?? '', '->', i.verdict, '|', [...(i.evidence || []).map((e) => e.text || e), ...(i.reasons || [])].join(' / ').slice(0, 170));
