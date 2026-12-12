// Writes a synthetic .bsri replay with known scenarios, mirroring ReplayRecorder's format exactly.
// Usage: node tools/make-test-replay.mjs <output.bsri>
import { gzipSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const out = process.argv[2] || 'test-output/synthetic.bsri';
const FPS = 120, T_START = 1.0, T_END = 60.0, NJS = 18, HALF_JD_TIME = 0.5;
const LANE = (x) => (x - 1.5) * 0.6;
const LAYER = (y) => 0.85 + y * 0.55;
const DIRS = { up: 0, down: 1, left: 2, right: 3, dot: 8 };
const DIR_VEC = { 0: [0, 1], 1: [0, -1], 2: [-1, 0], 3: [1, 0], 4: [-0.7, 0.7], 5: [0.7, 0.7], 6: [-0.7, -0.7], 7: [0.7, -0.7], 8: [0, -1] };
const DIR_ANGLE = [-180, 0, -90, 90, -135, 135, -45, 45, 0];

// ---------------------------------------------------------------- scenario
const SPECIAL = [
  { t: 12.0, hand: 'L', x: 1, y: 1, d: DIRS.down, kind: 'miss-player', swingOffset: [-0.70, 0] },
  { t: 20.0, hand: 'R', x: 2, y: 1, d: DIRS.down, kind: 'bad-direction' },
  { t: 30.0, hand: 'L', x: 1, y: 1, d: DIRS.down, kind: 'miss-tracking' },
  { t: 40.0, hand: 'R', x: 2, y: 1, d: DIRS.down, kind: 'miss-lag', swingOffset: [0.22, 0] },
  { t: 45.0, hand: 'L', x: 1, y: 0, d: 0, kind: 'bomb-hit', bomb: true },
];
const FREEZE = { hand: 'L', t0: 29.78, t1: 29.98 };
const SPIKE = { hand: 'R', t: 35.0, size: 0.3 };
const RUNTIME_LOST = { hand: 'R', t0: 55.0, t1: 55.2 };
const HITCH = { from: 39.85, to: 39.94 };
const WALL = { t: 50.0, dur: 2.0, x: 1, w: 2, headHit: 50.5 };

const notes = [];
for (let t = 3.0, k = 0; t < 58.0; t += 0.5, k++) {
  if (SPECIAL.some((s) => Math.abs(s.t - t) < 0.45)) continue;
  if (t > 49.0 && t < 53.0) continue;
  const hand = k % 2 === 0 ? 'L' : 'R';
  notes.push({ t, hand, x: hand === 'L' ? 1 : 2, y: k % 3 === 0 ? 0 : 1, d: k % 4 === 0 ? DIRS.up : DIRS.down, kind: 'good' });
}
for (const s of SPECIAL) notes.push({ ...s });
notes.sort((a, b) => a.t - b.t);
notes.forEach((n, i) => { n.i = i; n.c = n.bomb ? -1 : n.hand === 'L' ? 0 : 1; n.g = n.bomb ? 1 : 0; });

// ---------------------------------------------------------------- math
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const quatFromTo = (a, b) => {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const q = [c[0], c[1], c[2], 1 + d];
  return norm(q);
};
const quatZ = (deg) => { const r = (deg * Math.PI) / 360; return [0, 0, Math.sin(r), Math.cos(r)]; };
const lerp = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k);
const smooth = (k) => k * k * (3 - 2 * k);

function notePos(n, t) {
  const z = (NJS * (n.t - t));
  return [LANE(n.x), LAYER(n.y), z];
}

function swingPose(n, t, cutDir) {
  const c = DIR_VEC[cutDir];
  const off = n.swingOffset || [0, 0];
  const phase = Math.max(-1.2, Math.min(1.2, 7 * (t - n.t)));
  const s = Math.tan(phase);
  const dir = norm([c[0] * s, c[1] * s, 1]);
  const slide = Math.max(-1, Math.min(1, (t - n.t) / 0.2)) * 0.25;
  const bottom = [LANE(n.x) + off[0] + c[0] * slide, LAYER(n.y) + off[1] + c[1] * slide, -0.6];
  return { bottom, dir };
}

function restPose(hand) {
  return { bottom: [hand === 'L' ? -0.3 : 0.3, 1.0, -0.4], dir: norm([0, 0.6, 0.8]) };
}

function handPose(hand, t) {
  const mine = notes.filter((n) => n.hand === hand);
  let best = null;
  for (const n of mine) {
    const dt = t - n.t;
    // Window is exactly 0.5 s so back-to-back notes on one hand hand over at k = 0 (no teleport).
    if (dt >= -0.30 && dt < 0.20 && (!best || Math.abs(dt) < Math.abs(t - best.t))) best = n;
  }
  const rest = restPose(hand);
  rest.bottom[1] += 0.02 * Math.sin(t * 3 + (hand === 'L' ? 0 : 1));
  rest.bottom[0] += 0.01 * Math.sin(t * 5.3 + (hand === 'L' ? 2 : 0));
  if (!best) return rest;
  const cutDir = best.kind === 'bad-direction' ? DIRS.up : best.d;
  const sw = swingPose(best, t, cutDir);
  const dt = t - best.t;
  let k = 1;
  if (dt < -0.22) k = smooth((dt + 0.30) / 0.08);
  else if (dt > 0.12) k = smooth(1 - (dt - 0.12) / 0.08);
  return { bottom: lerp(rest.bottom, sw.bottom, k), dir: norm(lerp(rest.dir, sw.dir, k)) };
}

// ---------------------------------------------------------------- frames
const frameTimes = [];
for (let t = T_START; t <= T_END; t += 1 / FPS) {
  if (t > HITCH.from && t < HITCH.to) continue;
  frameTimes.push(t);
}

const STRIDE = 31;
const frames = new Float32Array(frameTimes.length * STRIDE);
const ALL_OK = 63;
const LOST = 1 | 2 | 8 | 32;
let frozenBottom = null;

frameTimes.forEach((t, i) => {
  const o = i * STRIDE;
  frames[o] = t;
  frames[o + 1] = i === 0 ? 1 / FPS : t - frameTimes[i - 1];
  let headX = 0.02 * Math.sin(t * 0.7);
  // Smooth lean into the wall and back out (0.9 s bump).
  const lean = (t - (WALL.headHit - 0.3)) / 0.9;
  if (lean > 0 && lean < 1) headX += -0.45 * Math.sin(lean * Math.PI);
  frames.set([headX, 1.7 + 0.01 * Math.sin(t * 2), 0], o + 2);
  frames.set(quatFromTo([0, 0, 1], norm([0.05 * Math.sin(t * 0.5), -0.15, 1])), o + 5);

  let flagsL = ALL_OK, flagsR = ALL_OK;
  for (const hand of ['L', 'R']) {
    let { bottom, dir } = handPose(hand, t);
    if (hand === FREEZE.hand && t >= FREEZE.t0 && t < FREEZE.t1) {
      frozenBottom ??= bottom;
      bottom = frozenBottom;
      flagsL = LOST;
    }
    if (hand === SPIKE.hand && Math.abs(t - SPIKE.t) < 0.5 / FPS) bottom = [bottom[0] + SPIKE.size, bottom[1], bottom[2]];
    if (hand === RUNTIME_LOST.hand && t >= RUNTIME_LOST.t0 && t < RUNTIME_LOST.t1) flagsR = LOST;
    const top = bottom.map((x, k) => x + dir[k]);
    const base = hand === 'L' ? 9 : 19;
    frames.set(bottom, o + base);
    frames.set(top, o + base + 3);
    frames.set(quatFromTo([0, 0, 1], dir), o + base + 6);
  }
  const headIn = t >= WALL.headHit && t < WALL.headHit + 0.3 ? 1 << 21 : 0;
  frames[o + 29] = ALL_OK | (flagsL << 7) | (flagsR << 14) | headIn;
  frames[o + 30] = t - T_START;
});

// ---------------------------------------------------------------- notes, cuts, misses
const noteSamples = [];
const cuts = [], misses = [], energy = [], score = [], combo = [];
let e = 0.5, sc = 0, cb = 0;
const noteJson = [];

for (const n of notes) {
  const cutT = n.t;
  const missed = n.kind.startsWith('miss');
  const lastT = missed ? n.t + 0.5 : cutT;
  for (const t of frameTimes) {
    if (t < n.t - HALF_JD_TIME || t > lastT) continue;
    if (!missed && t >= cutT) continue;
    noteSamples.push(n.i, t, ...notePos(n, t), ...quatZ(DIR_ANGLE[n.d]));
  }
  let r;
  if (missed) {
    r = 'miss';
    misses.push({ t: n.t + 0.15, n: n.i, pos: notePos(n, n.t + 0.15), rot: quatZ(DIR_ANGLE[n.d]) });
    e = Math.max(0, e - 0.15); cb = 0;
    energy.push([n.t + 0.15, e]); combo.push([n.t + 0.15, cb]);
  } else {
    const bad = n.kind === 'bad-direction';
    const bomb = n.kind === 'bomb-hit';
    r = bomb ? 'bomb' : bad ? 'bad' : 'good';
    noteSamples.push(n.i, cutT, ...notePos(n, cutT), ...quatZ(DIR_ANGLE[n.d]));
    const cut = {
      t: cutT, n: n.i, saber: n.hand === 'L' ? 0 : 1, speedOK: true, dirOK: !bad, saberOK: true, tooSoon: false,
      speed: 6.4, dir: [0, bad ? 1 : -1, 0], point: notePos(n, cutT), normal: [1, 0, 0], angle: 3, dist: 0.04,
      dirDev: bad ? 172 : 6, timeDev: 0.01, notePos: notePos(n, cutT), noteRot: quatZ(DIR_ANGLE[n.d]), mult: 8,
    };
    if (!bad && !bomb) Object.assign(cut, { before: 70, after: 30, acc: 11 + (n.i % 5), total: 111 + (n.i % 5), max: 115, beforeRating: 1, afterRating: 1 });
    cuts.push(cut);
    if (bad || bomb) { e = Math.max(0, e - 0.1); cb = 0; } else { e = Math.min(1, e + 0.01); cb++; sc += 8 * cut.total; }
    energy.push([cutT, e]); combo.push([cutT, cb]); score.push([cutT + 0.4, sc]);
  }
  noteJson.push({ i: n.i, t: n.t, b: n.t * 2, x: n.x, y: n.y, c: n.c, d: n.d, g: n.g, s: n.bomb ? 0 : 1, a: 0, sp: n.t - 1.0, j: n.t - HALF_JD_TIME, de: lastT, r });
}

const wallSamples = [];
for (const t of frameTimes) {
  const z = NJS * (WALL.t - t);
  if (t < WALL.t - HALF_JD_TIME - 0.1 || z + NJS * WALL.dur < -10) continue;
  wallSamples.push(0, t, LANE(WALL.x) + 0.3 * (WALL.w - 1) - 0.0, 0, z, 0, 0, 0, 1, NJS * WALL.dur);
}

const header = {
  format: 'BSRI', version: 1, modVersion: '1.0.0', gameVersion: '1.40.8_7379', recordedAt: new Date().toISOString(),
  level: { id: 'custom_level_SYNTHETIC', hash: 'SYNTHETIC', name: 'Synthetic Test Song', subName: 'scenarios', author: 'Replay Inspector', mappers: ['test generator'], bpm: 120, duration: 61, songTimeOffset: 0, folder: null },
  difficulty: { characteristic: 'Standard', difficulty: 'Expert', njs: NJS, noteJumpStartBeatOffset: 0, effectiveNjs: NJS, jumpDistance: NJS * HALF_JD_TIME * 2, jumpDuration: HALF_JD_TIME * 2, notesCount: notes.length, bombsCount: 1, obstaclesCount: 1 },
  modifiers: { songSpeed: 'Normal', songSpeedMul: 1, energyType: 'Bar', noFail: false, instaFail: false, failOnSaberClash: false, obstacles: 'All', noBombs: false, fastNotes: false, strictAngles: false, disappearingArrows: false, ghostNotes: false, noArrows: false, proMode: false, zenMode: false, smallCubes: false, cutAngleTolerance: 60, notesUniformScale: 1 },
  player: { leftHanded: false, playerHeight: 1.8, automaticPlayerHeight: true, noteJumpDurationType: 'Dynamic', noteJumpFixedDuration: 0.5, noteJumpStartBeatOffset: 0 },
  practice: null, environment: 'DefaultEnvironment',
  colors: { saberA: '#c81414', saberB: '#288ed2', obstacles: '#ff3030' },
  device: { xrLoader: 'Open XR Loader', hmd: 'Synthetic HMD', left: 'Synthetic Left', right: 'Synthetic Right' },
  sabers: { left: 'SaberA', right: 'SaberB' },
  timeScale: 1, firstSongTime: frameTimes[0], lastSongTime: frameTimes[frameTimes.length - 1],
  end: { state: 'cleared', songTime: frameTimes[frameTimes.length - 1], score: sc, maxCombo: 40, combo: cb, energy: e, energyZeroTime: null },
  notes: noteJson,
  walls: [{ i: 0, t: WALL.t, dur: WALL.dur, x: WALL.x, y: 0, w: WALL.w, h: 5, width: 0.6 * WALL.w, height: 3.5, sp: WALL.t - 1, de: WALL.t + WALL.dur + 0.5, hit: true }],
  cuts, misses,
  wallHits: [{ t: WALL.headHit, w: 0 }],
  energy, score, combo, pauses: [],
  sections: [
    { name: 'frames', stride: STRIDE, count: frameTimes.length },
    { name: 'noteSamples', stride: 9, count: noteSamples.length / 9 },
    { name: 'wallSamples', stride: 10, count: wallSamples.length / 10 },
  ],
};

const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
const pad = (4 - ((12 + headerBytes.length) % 4)) % 4;
const pre = Buffer.alloc(12);
pre.write('BSRI', 0, 'ascii');
pre.writeUInt32LE(1, 4);
pre.writeUInt32LE(headerBytes.length, 8);
const body = Buffer.concat([
  pre, headerBytes, Buffer.alloc(pad),
  Buffer.from(frames.buffer),
  Buffer.from(new Float32Array(noteSamples).buffer),
  Buffer.from(new Float32Array(wallSamples).buffer),
]);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, gzipSync(body));
console.log(`wrote ${out}: ${frameTimes.length} frames, ${notes.length} notes, ${noteSamples.length / 9} note samples, ${(body.length / 1e6).toFixed(1)} MB raw`);
