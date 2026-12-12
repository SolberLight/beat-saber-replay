// Decodes a replay with the viewer's own modules and checks the analysis against expectations.
// Usage: node tools/test-analysis.mjs <synthetic.bsri> [--verbose]
import { readFileSync } from 'node:fs';
import { decodeReplay, Replay } from '../src/ReplayViewer/wwwroot/js/model.js';
import { analyze, KIND } from '../src/ReplayViewer/wwwroot/js/analysis.js';

const file = process.argv[2] || 'test-output/synthetic.bsri';
const verbose = process.argv.includes('--verbose');
const replay = new Replay(await decodeReplay(new Uint8Array(readFileSync(file))));
const result = analyze(replay);

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

if (verbose) {
  for (const s of result.segments) console.log(`  seg  ${s.hand} ${s.kind.padEnd(8)} ${s.t0.toFixed(3)}-${s.t1.toFixed(3)}  ${s.text}`);
  for (const x of result.issues) console.log(`  issue ${x.t.toFixed(2)} ${x.type.padEnd(5)} ${x.verdict.padEnd(8)} ${x.title} | ${x.headline}\n        reasons: ${x.reasons.join(' / ')}`);
}

const issueAt = (t, type) => result.issues.find((x) => x.type === type && Math.abs(x.tRef - t) < 0.3);
const expect = [
  [12.0, 'miss', 'player'],
  [20.0, 'bad', 'player'],
  [30.0, 'miss', 'tracking'],
  [40.0, 'miss', 'lag'],
  [45.0, 'bomb', 'player'],
  [50.5, 'wall', 'player'],
];
for (const [t, type, verdict] of expect) {
  const x = issueAt(t, type);
  check(x && x.verdict === verdict, `${type} @ ${t}s -> ${verdict} (got ${x ? x.verdict : 'nothing'}${x ? `: ${x.headline}` : ''})`);
}
check(result.issues.length === expect.length, `exactly ${expect.length} issues (got ${result.issues.length})`);

const miss12 = issueAt(12.0, 'miss');
check(miss12 && /missed the hitbox by [23]\d cm \([23]\d cm too far left/.test(miss12.reasons[0]), `player miss explains the blade missed the hitbox ~30 cm to the left: "${miss12?.reasons[0]}"`);
const bad20 = issueAt(20.0, 'bad');
check(bad20 && bad20.reasons.some((r) => /Wrong direction/.test(r)), 'bad cut says wrong direction');
const miss30 = issueAt(30.0, 'miss');
check(miss30 && miss30.evidence.some((s) => s.kind === KIND.FROZEN && s.hand === 'L'), 'tracking miss cites a frozen left hand');
check(miss30 && miss30.evidence.some((s) => s.kind === KIND.LOST && s.hand === 'L'), 'tracking miss cites runtime tracking loss');

const seg = (hand, kind, a, b) => result.segments.filter((s) => s.hand === hand && s.kind === kind && s.t1 >= a && s.t0 <= b);
check(seg('R', KIND.JUMP, 34.9, 35.1).length > 0, 'right-hand spike at 35 s detected as a jump');
check(seg('R', KIND.LOST, 54.9, 55.3).length > 0, 'right-hand runtime loss at 55 s detected');
check(seg('G', KIND.HITCH, 39.8, 40.0).some((s) => s.maxDt > 0.08), 'hitch at 39.9 s detected');
check(seg('L', KIND.FROZEN, 29.7, 30.0).some((s) => s.rotChange > 1), 'freeze recognised as position-only (rotation kept moving)');

// No false positives outside the injected glitches.
const allowed = [[29.7, 30.1], [34.9, 35.1], [54.9, 55.3], [39.8, 40.0]];
const stray = result.segments.filter((s) => !allowed.some(([a, b]) => s.t1 >= a && s.t0 <= b));
check(stray.length === 0, `no tracking/lag segments outside injected glitches (stray: ${stray.map((s) => `${s.hand}:${s.kind}@${s.t0.toFixed(2)}`).join(', ') || 'none'})`);

// Interpolation sanity: a good note is on screen before its time and gone after the cut.
const good = replay.notes.find((n) => n.r === 'good');
const p = [0, 0, 0];
check(replay.notePose(good.i, good.t - 0.2, p, null) && Math.abs(p[2] - 18 * 0.2) < 0.05, 'note position interpolates along its path');
check(!replay.notePose(good.i, good.t + 0.05, p, null), 'cut note disappears after the cut');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
