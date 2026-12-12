// Tracking-quality detection and miss/bad-cut classification.
// Pure functions over a Replay (Unity coordinates), testable in Node.

import { FRAME, HAND, DEVICE_BITS, HEAD_IN_WALL_BIT, GAMEPLAY, CUT_DIR_NAMES, CUT_DIR_ARROWS, quatAngleDeg, rotateVec } from './model.js';

export const KIND = {
  LOST: 'lost',       // runtime says the device is not tracked / position invalid / device missing
  FROZEN: 'frozen',   // pose did not change at all for several frames (no new tracking data)
  JUMP: 'jump',       // position jumped further than a hand can physically move in one frame
  ROT: 'rotjump',     // orientation snapped
  HITCH: 'hitch',     // frame took much longer than normal (lag / dropped frames)
};

export const KIND_LABEL = {
  lost: 'Tracking lost', frozen: 'Frozen pose', jump: 'Position jump', rotjump: 'Rotation snap', hitch: 'Frame hitch',
};

export const VERDICT_LABEL = { tracking: 'Tracking', lag: 'Lag', player: 'Player', unclear: 'Unclear' };

const BIT = { lost: 1, frozen: 2, jump: 4, rotjump: 8 };

export const DEFAULTS = {
  frozenEps: 1e-6,        // m: live tracking never repeats a pose bit-for-bit; a held pose does
  frozenMinFrames: 4,     // identical consecutive poses needed to call it frozen
  jumpAccel: 1500,        // m/s²: implied acceleration of the constant-velocity prediction error
  jumpMinErr: 0.04,       // m: and at least this far off the predicted position
  jumpStrongErr: 0.15,    // m: smaller jumps happen during fast swings with inside-out tracking (prediction
                          //    overshoot) and only count as weak evidence for a miss
  headJumpAccel: 600,
  headJumpMinErr: 0.03,
  rotMinDeg: 20,          // deg in one frame
  rotRate: 4000,          // deg/s
  hitchFactor: 1.8,       // dt > factor * median frame time ...
  hitchMinExtra: 0.008,   // ... and at least 8 ms longer than the median
  lagMinDt: 0.035,        // a hitch this long near a note can cause a miss
  windowBefore: 0.3,      // s before the note time where a tracking problem can ruin the swing
  windowAfter: 0.1,
  weakBefore: 0.6,        // earlier problems are mentioned as weak evidence
  insideMargin: 0.04,     // m: blade must be this deep inside the hitbox to say it went through
  runtimeUnreliable: 0.6, // ignore runtime flags for a device if they say "lost" this often
};

export function analyze(replay, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const n = replay.frameCount;
  const f = replay.f, S = replay.stride;

  // ---- frame timing
  const dts = new Float32Array(n);
  for (let i = 0; i < n; i++) dts[i] = f[i * S + FRAME.DT];
  const medianDt = median(Array.from(dts.subarray(1)).filter((x) => x > 0)) || 1 / 90;
  const hitch = new Uint8Array(n);
  const hitchLimit = Math.max(medianDt * o.hitchFactor, medianDt + o.hitchMinExtra);
  for (let i = 1; i < n; i++) if (dts[i] > hitchLimit) hitch[i] = 1;

  // ---- runtime tracking flags
  const deviceSeen = [false, false, false];
  for (let i = 0; i < n; i++) {
    const fl = f[i * S + FRAME.FLAGS] | 0;
    for (let d = 0; d < 3; d++) if ((fl >> (d * DEVICE_BITS)) & 1) deviceSeen[d] = true;
  }
  const runtimeInfo = {};
  const codes = { L: new Uint8Array(n), R: new Uint8Array(n), H: new Uint8Array(n) };
  for (const slot of ['L', 'R', 'H']) {
    const d = HAND[slot].device;
    const lost = new Uint8Array(n);
    let lostCount = 0;
    if (deviceSeen[d]) {
      for (let i = 0; i < n; i++) {
        const bits = ((f[i * S + FRAME.FLAGS] | 0) >> (d * DEVICE_BITS)) & 127;
        let isLost = false;
        if ((bits & 1) === 0) isLost = true;              // device disappeared
        else if ((bits & 2) && !(bits & 4)) isLost = true; // isTracked == false
        else if ((bits & 8) && !(bits & 16)) isLost = true; // position not valid
        if (isLost) { lost[i] = 1; lostCount++; }
      }
    }
    const unreliable = n > 0 && lostCount / n > o.runtimeUnreliable;
    runtimeInfo[slot] = { available: deviceSeen[d], unreliable, lostFrames: unreliable ? 0 : lostCount };
    if (!unreliable) for (let i = 0; i < n; i++) if (lost[i]) codes[slot][i] |= BIT.lost;
  }

  // ---- pose heuristics
  // Jumps are measured at the point the controller is actually tracked at. The blade bottom sits ~15 cm
  // from it, so a fast wrist flick alone would swing the blade bottom hard enough to look like a jump.
  const tracked = {};
  for (const slot of ['L', 'R', 'H']) tracked[slot] = trackedPoint(replay, slot, dts);
  for (const slot of ['L', 'R', 'H']) {
    const off = HAND[slot].bottom, rotOff = HAND[slot].rot;
    const tp = tracked[slot].pos;
    const isHead = slot === 'H';
    const code = codes[slot];
    const jumpAccel = isHead ? o.headJumpAccel : o.jumpAccel;
    const jumpMinErr = isHead ? o.headJumpMinErr : o.jumpMinErr;
    const jumpErr = new Float32Array(n);

    // frozen runs
    let runStart = -1;
    const closeRun = (end) => {
      if (runStart >= 0 && end - runStart + 1 >= o.frozenMinFrames) for (let k = runStart; k <= end; k++) code[k] |= BIT.frozen;
      runStart = -1;
    };
    for (let i = 1; i < n; i++) {
      const a = (i - 1) * S + off, b = i * S + off;
      const d = Math.hypot(f[b] - f[a], f[b + 1] - f[a + 1], f[b + 2] - f[a + 2]);
      if (d < o.frozenEps && Number.isFinite(d)) { if (runStart < 0) runStart = i - 1; }
      else closeRun(i - 1);
    }
    closeRun(n - 1);

    // position jumps (constant-velocity prediction error)
    for (let i = 2; i < n; i++) {
      const dt1 = dts[i], dt0 = dts[i - 1];
      if (!(dt1 > 0) || !(dt0 > 0)) continue;
      const a = (i - 2) * 3, b = (i - 1) * 3, c = i * 3;
      const r = dt1 / dt0;
      const px = tp[b] + (tp[b] - tp[a]) * r, py = tp[b + 1] + (tp[b + 1] - tp[a + 1]) * r, pz = tp[b + 2] + (tp[b + 2] - tp[a + 2]) * r;
      const err = Math.hypot(tp[c] - px, tp[c + 1] - py, tp[c + 2] - pz);
      const accel = err / (dt1 * (dt1 + dt0) * 0.5);
      if (err > jumpMinErr && accel > jumpAccel) { code[i] |= BIT.jump; jumpErr[i] = err; }
    }

    // rotation snaps
    for (let i = 1; i < n; i++) {
      const dt = dts[i];
      if (!(dt > 0)) continue;
      const deg = quatAngleDeg(f, (i - 1) * S + rotOff, f, i * S + rotOff);
      if (deg > o.rotMinDeg && deg / dt > o.rotRate) code[i] |= BIT.rot;
    }
    codes[slot].jumpErr = jumpErr;
  }

  // ---- segments
  const segments = [];
  for (const slot of ['L', 'R', 'H']) {
    for (const kind of [KIND.LOST, KIND.FROZEN, KIND.JUMP, KIND.ROT]) {
      for (const [i0, i1] of runs(codes[slot], BIT[kind], 2)) {
        const seg = makeSegment(replay, slot, kind, i0, i1);
        if (kind === KIND.JUMP) {
          let maxErr = 0;
          for (let i = i0; i <= i1; i++) maxErr = Math.max(maxErr, codes[slot].jumpErr[i]);
          seg.size = maxErr;
        }
        if (kind === KIND.FROZEN) {
          seg.rotChange = quatAngleDeg(f, i0 * S + HAND[slot].rot, f, i1 * S + HAND[slot].rot);
        }
        segments.push(seg);
      }
    }
  }
  for (const [i0, i1] of runs(hitch, 1, 0)) {
    const seg = makeSegment(replay, 'G', KIND.HITCH, i0, i1);
    let maxDt = 0;
    for (let i = i0; i <= i1; i++) maxDt = Math.max(maxDt, dts[i]);
    seg.maxDt = maxDt;
    // A hitch frame's dt covers the time *before* that frame.
    seg.t0 = Math.max(replay.t0, replay.times[i0] - dts[i0]);
    segments.push(seg);
  }
  segments.sort((a, b) => a.t0 - b.t0);
  segments.forEach((s, k) => { s.id = k; s.text = describeSegment(s); });

  const ctx = { replay, o, segments, codes, dts, medianDt };
  const issues = collectIssues(ctx);

  const stats = {
    frames: n,
    medianDt,
    fps: 1 / medianDt,
    hitches: segments.filter((s) => s.kind === KIND.HITCH).length,
    bigHitches: segments.filter((s) => s.kind === KIND.HITCH && s.maxDt >= o.lagMinDt).length,
    runtime: runtimeInfo,
    trackedPoint: { L: tracked.L.info, R: tracked.R.info },
    perHand: Object.fromEntries(['L', 'R', 'H'].map((slot) => [slot, {
      lost: segments.filter((s) => s.hand === slot && s.kind === KIND.LOST).length,
      frozen: segments.filter((s) => s.hand === slot && s.kind === KIND.FROZEN).length,
      jumps: segments.filter((s) => s.hand === slot && s.kind === KIND.JUMP).length,
      rot: segments.filter((s) => s.hand === slot && s.kind === KIND.ROT).length,
    }])),
    verdicts: countBy(issues, (x) => x.verdict),
    types: countBy(issues, (x) => x.type),
    cuts: cutStats(replay),
  };

  return { segments, issues, stats, codes, hitch, dts, medianDt, options: o };
}

// ------------------------------------------------------------------ issues

function collectIssues(ctx) {
  const { replay } = ctx;
  const issues = [];
  for (const note of replay.notes) {
    if (note.r === 'miss' || note.r === 'bad' || note.r === 'bomb') issues.push(classifyNote(ctx, note));
  }
  for (const hit of replay.header.wallHits || []) issues.push(classifyWall(ctx, hit));
  issues.sort((a, b) => a.t - b.t);
  issues.forEach((x, k) => { x.id = k; });
  return issues;
}

function classifyNote(ctx, note) {
  const { replay, o } = ctx;
  const cut = replay.cutByNote.get(note.i);
  const miss = replay.missByNote.get(note.i);
  const type = note.r === 'miss' ? 'miss' : note.r === 'bad' ? 'bad' : 'bomb';
  const expectedHand = note.g === GAMEPLAY.BOMB ? null : replay.handForColor(note.c);
  const cutHand = cut ? replay.handForSaber(cut.saber) : null;
  const tRef = type === 'miss' ? note.t : (cut ? cut.t : note.t);
  const tEvent = type === 'miss' ? (miss ? miss.t : note.t) : tRef;

  const issue = {
    type, t: tEvent, tRef, noteTime: note.t, note: note.i, hand: cutHand || expectedHand,
    expectedHand, cutHand, reasons: [], evidence: [], weakEvidence: [], metrics: {},
  };
  const colorName = note.c === 0 ? 'Red' : note.c === 1 ? 'Blue' : '';
  const dir = note.g === GAMEPLAY.BOMB ? '' : (CUT_DIR_ARROWS[note.d] ?? '');
  const what = note.g === GAMEPLAY.BOMB ? 'Bomb' : note.g === GAMEPLAY.CHAIN_LINK ? `${colorName} chain link` : `${colorName} ${dir}`;
  issue.title = type === 'miss' ? `Miss · ${what}` : type === 'bad' ? `Bad cut · ${what}` : 'Bomb hit';
  issue.subject = what;

  // Hands whose tracking matters: the hand that should have cut it, plus the hand that actually hit it.
  const hands = [...new Set([expectedHand, cutHand].filter(Boolean))];
  for (const h of hands) {
    for (const s of segmentsNear(ctx, h, tRef - o.windowBefore, tRef + o.windowAfter)) {
      (s.kind === KIND.JUMP && !(s.size >= o.jumpStrongErr) ? issue.weakEvidence : issue.evidence).push(s);
    }
    for (const s of segmentsNear(ctx, h, tRef - o.weakBefore, tRef - o.windowBefore)) issue.weakEvidence.push(s);
  }
  const lag = ctx.segments.filter((s) => s.kind === KIND.HITCH && s.maxDt >= o.lagMinDt && s.t1 >= tRef - 0.25 && s.t0 <= tRef + 0.05);

  // ---- geometry: where did each blade go relative to the note's hitbox?
  const geom = {};
  if (note.g !== GAMEPLAY.BOMB) {
    const mods = replay.header.modifiers || {};
    const opts = {
      scale: mods.notesUniformScale || 1,
      tolerance: mods.cutAngleTolerance || 60,
      anyDir: note.d === CUT_DIR_ANY || note.g === GAMEPLAY.CHAIN_LINK,
      margin: o.insideMargin,
    };
    // Cuts land between ~70 ms early and ~35 ms late; the miss event fires ~150 ms after the note time.
    const end = Math.min(miss ? miss.t : note.t + 0.15, note.t + 0.15);
    for (const h of ['L', 'R']) geom[h] = bladeVsHitbox(replay, note.i, h, note.t - 0.15, end, opts);
  }
  issue.metrics.closest = geom;
  if (expectedHand) issue.metrics.swingSpeed = maxTipSpeed(replay, expectedHand, note.t - 0.25, note.t + 0.05);

  // ---- player-side explanation
  if (type === 'bad' && cut) {
    issue.metrics.cut = cut;
    const limit = replay.header.modifiers?.cutAngleTolerance || 60;
    if (!cut.saberOK) issue.reasons.push(`Hit with the ${handName(cutHand)} saber (wrong color)`);
    if (!cut.dirOK) issue.reasons.push(`Wrong direction: swing was ${Math.round(cut.dirDev)}° off the arrow (limit ${Math.round(limit)}°)`);
    if (cut.tooSoon) issue.reasons.push('Cut too soon');
    if (!cut.speedOK) issue.reasons.push(`Swing too slow (${cut.speed.toFixed(1)} m/s)`);
  } else if (type === 'bomb') {
    issue.reasons.push(`Bomb hit with the ${handName(cutHand)} saber`);
  } else if (type === 'miss' && expectedHand) {
    const g = geom[expectedHand];
    const other = expectedHand === 'L' ? 'R' : 'L';
    const go = geom[other];
    const who = `${handName(expectedHand, true)} blade`;
    if (!g) {
      issue.reasons.push('Block position near the hit time was not recorded');
    } else if (g.pass) {
      const p = g.pass;
      if (p.valid) {
        issue.reasons.push(`${who} went through the hitbox at a valid angle (${Math.round(p.dirDev)}° off) and speed, but no cut registered`);
      } else {
        const why = [];
        if (!p.dirOK) why.push(`the swing was ${Math.round(Math.abs(p.dirDev))}° off the arrow (needs within ${Math.round(p.tolerance)}°)`);
        if (!p.speedOK) why.push(`the swing was too slow (${p.maxSpeed.toFixed(1)} m/s, needs 2)`);
        issue.reasons.push(`${who} went through the hitbox, but ${why.join(' and ')}, so it didn't count`);
      }
    } else {
      issue.reasons.push(`${who} ${describeGap(g)}`);
    }
    if (issue.metrics.swingSpeed != null && issue.metrics.swingSpeed < 2) {
      issue.reasons.push(`Barely swung (tip speed ${issue.metrics.swingSpeed.toFixed(1)} m/s)`);
    }
    if (g && go && !g.pass && (go.pass || (go.gap + 0.05 < g.gap && go.gap < 0.15))) {
      issue.reasons.push(`The ${handName(other)} saber ${go.pass ? 'went through the hitbox instead' : go.gap < 0.01 ? 'reached the hitbox instead' : `came closer (${cm(go.gap)} cm)`} — swung with the wrong hand?`);
    }
  }

  // ---- verdict
  if (issue.evidence.length > 0) {
    issue.verdict = 'tracking';
    issue.headline = `Tracking problem: ${issue.evidence.map((s) => s.text).join('; ')}`;
  } else if (lag.length > 0) {
    issue.verdict = 'lag';
    issue.evidence.push(...lag);
    issue.headline = `Frame hitch of ${Math.round(Math.max(...lag.map((s) => s.maxDt)) * 1000)} ms right before the hit`;
  } else if (issue.weakEvidence.length > 0 || (type === 'miss' && geom[expectedHand]?.pass?.valid)) {
    issue.verdict = 'unclear';
    issue.headline = issue.weakEvidence.length
      ? `${issue.reasons[0] || 'No clear cause'} — though tracking was a bit unstable: ${summarizeSegments(issue.weakEvidence, o)}`
      : 'Blade went through the hitbox at a valid angle, but no cut registered';
  } else {
    issue.verdict = 'player';
    issue.headline = issue.reasons[0] || 'No tracking or frame-time problems found around this note';
  }
  return issue;
}

function classifyWall(ctx, hit) {
  const { replay, o } = ctx;
  const issue = {
    type: 'wall', t: hit.t, tRef: hit.t, noteTime: hit.t, wall: hit.w, hand: 'H', title: 'Wall hit', subject: 'Wall',
    reasons: ['Head entered a wall'], evidence: segmentsNear(ctx, 'H', hit.t - o.windowBefore, hit.t + 0.05), weakEvidence: [], metrics: {},
  };
  if (issue.evidence.length) {
    issue.verdict = 'tracking';
    issue.headline = `Head tracking problem: ${issue.evidence.map((s) => s.text).join('; ')}`;
  } else {
    issue.verdict = 'player';
    issue.headline = 'Head entered a wall';
  }
  return issue;
}

// ------------------------------------------------------------------ tracked point

// Where Beat Saber's saber sits relative to the tracked controller pose: ~15 cm behind the blade start along the
// blade axis (measured on a real 1.40.8 replay: L 14.0 cm, R 15.5 cm). Used when it can't be estimated.
const DEFAULT_PIVOT = [0, 0, -0.15];

/**
 * World positions (n*3) of the point each device is really tracked at. For sabers that point is fixed in saber-local
 * space; it is estimated per replay as the offset that makes the motion smoothest (least squares on the
 * constant-velocity prediction error, ignoring the worst 2% of frames so glitches don't steer it).
 */
function trackedPoint(replay, slot, dts) {
  const n = replay.frameCount, f = replay.f, S = replay.stride, h = HAND[slot];
  const pos = new Float64Array(n * 3);
  let pivot = [0, 0, 0], source = 'head';
  if (slot !== 'H') {
    const est = estimatePivot(replay, slot, dts);
    pivot = est || DEFAULT_PIVOT;
    source = est ? 'estimated' : 'default';
  }
  const tmp = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (slot === 'H') tmp[0] = tmp[1] = tmp[2] = 0;
    else rotateVec(f, i * S + h.rot, pivot[0], pivot[1], pivot[2], tmp);
    for (let k = 0; k < 3; k++) pos[i * 3 + k] = f[i * S + h.bottom + k] + tmp[k];
  }
  return { pos, info: { offset: pivot, source } };
}

function estimatePivot(replay, slot, dts) {
  const n = replay.frameCount, f = replay.f, S = replay.stride, h = HAND[slot];
  if (n < 200) return null;
  // Rotation matrix columns per frame.
  const cols = new Float64Array(n * 9), tmp = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      rotateVec(f, i * S + h.rot, c === 0 ? 1 : 0, c === 1 ? 1 : 0, c === 2 ? 1 : 0, tmp);
      cols[i * 9 + c * 3] = tmp[0]; cols[i * 9 + c * 3 + 1] = tmp[1]; cols[i * 9 + c * 3 + 2] = tmp[2];
    }
  }
  // err_i(o) = e0_i + M_i o  (prediction error of the point bottom + R o)
  const e0 = new Float64Array(n * 3), M = new Float64Array(n * 9), ok = new Uint8Array(n), mag = [];
  for (let i = 2; i < n; i++) {
    if (!(dts[i] > 0) || !(dts[i - 1] > 0)) continue;
    const r = dts[i] / dts[i - 1];
    let finite = true;
    for (let k = 0; k < 3; k++) {
      const a = f[(i - 2) * S + h.bottom + k], b = f[(i - 1) * S + h.bottom + k], c = f[i * S + h.bottom + k];
      e0[i * 3 + k] = c - (b + (b - a) * r);
      if (!Number.isFinite(e0[i * 3 + k])) finite = false;
    }
    for (let j = 0; j < 9; j++) {
      const a = cols[(i - 2) * 9 + j], b = cols[(i - 1) * 9 + j], c = cols[i * 9 + j];
      M[i * 9 + j] = c - (b + (b - a) * r);
      if (!Number.isFinite(M[i * 9 + j])) finite = false;
    }
    if (!finite) continue;
    ok[i] = 1;
    mag.push(Math.hypot(e0[i * 3], e0[i * 3 + 1], e0[i * 3 + 2]));
  }
  if (mag.length < 200) return null;
  mag.sort((x, y) => x - y);
  const limit = mag[Math.floor(mag.length * 0.98)];
  const AtA = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], Atb = [0, 0, 0];
  for (let i = 2; i < n; i++) {
    if (!ok[i] || Math.hypot(e0[i * 3], e0[i * 3 + 1], e0[i * 3 + 2]) > limit) continue;
    for (let k = 0; k < 3; k++) {          // row k of M_i: M[i*9 + c*3 + k] for column c
      for (let a = 0; a < 3; a++) {
        const mka = M[i * 9 + a * 3 + k];
        Atb[a] -= mka * e0[i * 3 + k];
        for (let b = 0; b < 3; b++) AtA[a][b] += mka * M[i * 9 + b * 3 + k];
      }
    }
  }
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(AtA);
  if (!(Math.abs(D) > 1e-12)) return null;
  const o = [0, 1, 2].map((c) => det(AtA.map((row, i) => row.map((v, j) => (j === c ? Atb[i] : v)))) / D);
  // Anything outside the controller is not a plausible tracking origin.
  if (!o.every(Number.isFinite) || Math.hypot(...o) > 0.35) return null;
  return o;
}

/** "3 small left-hand jumps (up to 13 cm)" style summary of a list of segments. */
function summarizeSegments(list, o) {
  const groups = new Map();
  for (const s of list) {
    const key = `${s.hand}|${s.kind}`;
    const g = groups.get(key) || { s, n: 0, max: 0 };
    g.n++;
    g.max = Math.max(g.max, s.size || 0);
    groups.set(key, g);
  }
  return [...groups.values()].map(({ s, n, max }) => {
    if (s.kind !== KIND.JUMP) return n > 1 ? `${n}× ${s.text}` : s.text;
    const small = max < o.jumpStrongErr ? 'small ' : '';
    return `${n} ${small}${handName(s.hand)}-hand jump${n > 1 ? 's' : ''}, up to ${cm(max)} cm`;
  }).join('; ');
}

function segmentsNear(ctx, hand, a, b) {
  return ctx.segments.filter((s) => s.hand === hand && s.kind !== KIND.HITCH && s.t1 >= a && s.t0 <= b);
}

// ------------------------------------------------------------------ geometry helpers

const _fw = [0, 0, 0];
const CUT_DIR_ANY = 8;

/**
 * Beat Saber's hitbox for *good* cuts (the note's "big" collider), in note-local metres before notesUniformScale.
 * It is much larger than the visible cube and reaches toward the player. Fitted to 876 clean cuts from a real
 * 1.40.8 replay: 98% touch this box (max gap 8 cm). Bad cuts only register on a small box around the cube, so a
 * wrong-direction or too-slow swing can pass through this box without any cut.
 */
export const HITBOX = { center: [0, 0, -0.3], half: [0.4, 0.25, 0.55] };
const SUBSTEPS = 4, BLADE_SAMPLES = 24;

/**
 * Where one blade went relative to a note's good-cut hitbox during [a, b] (blade swept between frames).
 * Returns null if the note was not recorded then, else:
 *   gap        closest distance from the blade to the hitbox (0 = touched it)
 *   t, frame   when (frame = index of the frame ending that sweep step)
 *   bladePoint, boxPoint, notePos   world positions for drawing (Unity coordinates)
 *   right, up  gap direction relative to where the player faced; early/lateMs for depth (timing) gaps
 *   pass       if the blade went clearly inside: { dirDev, dirOK, speedOK, maxSpeed, valid, tolerance }
 */
export function bladeVsHitbox(replay, noteIndex, hand, a, b, opts = {}) {
  const { scale = 1, tolerance = 60, anyDir = false, margin = 0.04 } = opts;
  const S = replay.stride, f = replay.f, off = HAND[hand];
  const hx = HITBOX.half[0] * scale, hy = HITBOX.half[1] * scale, hz = HITBOX.half[2] * scale, cz = HITBOX.center[2] * scale;
  const p = [0, 0, 0], q = [0, 0, 0, 1], qi = [0, 0, 0, 1], lb = [0, 0, 0], lt = [0, 0, 0], d = [0, 0, 0];
  const ts = replay.timeScale || 1;
  let best = null;
  let pass = null;
  const i0 = Math.max(1, replay.frameIndexAt(a)), i1 = Math.min(replay.frameCount - 1, replay.frameIndexAt(b) + 1);
  for (let i = i0; i <= i1; i++) {
    const ta = replay.times[i - 1], tb = replay.times[i];
    let frameDepth = Infinity;
    for (let s = 1; s <= SUBSTEPS; s++) {
      const w = s / SUBSTEPS, t = ta + (tb - ta) * w;
      if (t < a || t > b) continue;
      if (!replay.notePose(noteIndex, t, p, q)) continue;
      qi[0] = -q[0]; qi[1] = -q[1]; qi[2] = -q[2]; qi[3] = q[3];
      for (let k = 0; k < 3; k++) d[k] = f[(i - 1) * S + off.bottom + k] + (f[i * S + off.bottom + k] - f[(i - 1) * S + off.bottom + k]) * w - p[k];
      rotateVec(qi, 0, d[0], d[1], d[2], lb);
      for (let k = 0; k < 3; k++) d[k] = f[(i - 1) * S + off.top + k] + (f[i * S + off.top + k] - f[(i - 1) * S + off.top + k]) * w - p[k];
      rotateVec(qi, 0, d[0], d[1], d[2], lt);
      for (let k = 0; k <= BLADE_SAMPLES; k++) {
        const u = k / BLADE_SAMPLES;
        const x = lb[0] + (lt[0] - lb[0]) * u, y = lb[1] + (lt[1] - lb[1]) * u, z = lb[2] + (lt[2] - lb[2]) * u;
        const dx = Math.abs(x) - hx, dy = Math.abs(y) - hy, dz = Math.abs(z - cz) - hz;
        const gap = Math.hypot(Math.max(0, dx), Math.max(0, dy), Math.max(0, dz));
        const depth = Math.max(dx, dy, dz); // negative when inside; -depth = distance to the nearest face
        frameDepth = Math.min(frameDepth, depth);
        if (!best || gap < best.gap || (gap === 0 && depth < best.depth)) {
          best = { gap, depth, t, frame: i, local: [x, y, z], q: [...q], p: [...p] };
        }
      }
    }
    if (frameDepth < -margin) {
      // The game judges the swing by the tip's motion over the frame, in the note's own frame.
      for (let k = 0; k < 3; k++) d[k] = f[i * S + off.top + k] - f[(i - 1) * S + off.top + k];
      const speed = Math.hypot(d[0], d[1], d[2]) / ((tb - ta) / ts || 1);
      if (!replay.notePose(noteIndex, tb, p, q)) continue;
      qi[0] = -q[0]; qi[1] = -q[1]; qi[2] = -q[2]; qi[3] = q[3];
      rotateVec(qi, 0, d[0], d[1], d[2], lb);
      const alongZ = Math.abs(lb[2]) > Math.abs(lb[0]) * 10 && Math.abs(lb[2]) > Math.abs(lb[1]) * 10;
      let dev = alongZ ? 90 : Math.atan2(lb[1], lb[0]) * 180 / Math.PI + 90;
      if (dev > 180) dev -= 360;
      const dirOK = anyDir || (!alongZ && Math.abs(dev) < tolerance);
      const speedOK = speed > 2;
      if (!pass) pass = { dirDev: dev, dirOK: false, speedOK: false, maxSpeed: 0, valid: false, tolerance, frames: 0 };
      pass.frames++;
      pass.maxSpeed = Math.max(pass.maxSpeed, speed);
      pass.speedOK ||= speedOK;
      if (dirOK && !pass.dirOK) pass.dirDev = dev;
      else if (!pass.dirOK && Math.abs(dev) < Math.abs(pass.dirDev)) pass.dirDev = dev;
      pass.dirOK ||= dirOK;
      pass.valid ||= dirOK && speedOK;
    }
  }
  if (!best) return null;

  // World positions of the closest blade point and the nearest point on the hitbox.
  const [x, y, z] = best.local;
  const bx = Math.max(-hx, Math.min(hx, x)), by = Math.max(-hy, Math.min(hy, y)), bz = cz + Math.max(-hz, Math.min(hz, z - cz));
  const bladePoint = [0, 0, 0], boxPoint = [0, 0, 0];
  rotateVec(best.q, 0, x, y, z, bladePoint);
  rotateVec(best.q, 0, bx, by, bz, boxPoint);
  for (let k = 0; k < 3; k++) { bladePoint[k] += best.p[k]; boxPoint[k] += best.p[k]; }
  const gw = [bladePoint[0] - boxPoint[0], bladePoint[1] - boxPoint[1], bladePoint[2] - boxPoint[2]];

  // Express the gap relative to where the player was facing.
  rotateVec(f, best.frame * S + FRAME.HEAD_ROT, 0, 0, 1, _fw);
  const yaw = Math.atan2(_fw[0], _fw[2]);
  const right = gw[0] * Math.cos(yaw) - gw[2] * Math.sin(yaw);

  // Depth gaps are timing: blade nearer than the box -> the block had not arrived yet (early).
  const res = {
    gap: best.gap, t: best.t, frame: best.frame, bladePoint, boxPoint, notePos: best.p, noteRot: best.q,
    right, up: gw[1], earlyMs: 0, lateMs: 0, pass,
  };
  const depthOut = z - bz;
  if (Math.abs(depthOut) >= 0.03) {
    const p2 = [0, 0, 0];
    const speed = replay.notePose(noteIndex, best.t + 0.02, p2, null)
      ? Math.hypot(p2[0] - best.p[0], p2[1] - best.p[1], p2[2] - best.p[2]) / 0.02 : 0;
    const ms = speed > 1 ? Math.abs(depthOut) / speed * 1000 : 0;
    if (depthOut < 0) res.earlyMs = ms; else res.lateMs = ms;
  }
  return res;
}

function describeGap(g) {
  if (g.gap < 0.01) return 'only touched the edge of the hitbox';
  const parts = [];
  const h = Math.abs(g.right), v = Math.abs(g.up);
  if (h >= 0.03) parts.push(`${cm(h)} cm too far ${g.right < 0 ? 'left' : 'right'}`);
  if (v >= 0.03) parts.push(`${cm(v)} cm too ${g.up < 0 ? 'low' : 'high'}`);
  let text = g.gap < 0.03 ? `came within ${cm(g.gap)} cm of the hitbox` : `missed the hitbox by ${cm(g.gap)} cm`;
  if (parts.length && g.gap >= 0.03) text += ` (${parts.join(', ')})`;
  if (g.earlyMs >= 10) text += `; swung about ${Math.round(g.earlyMs / 5) * 5} ms too early`;
  else if (g.lateMs >= 10) text += `; swung about ${Math.round(g.lateMs / 5) * 5} ms too late`;
  return text;
}

export function maxTipSpeed(replay, hand, a, b) {
  const S = replay.stride, f = replay.f, off = HAND[hand].top;
  let max = 0;
  const i0 = Math.max(1, replay.frameIndexAt(a)), i1 = replay.frameIndexAt(b);
  for (let i = i0; i <= i1 && i < replay.frameCount; i++) {
    const dt = replay.times[i] - replay.times[i - 1];
    if (!(dt > 0)) continue;
    const p = i * S + off, q = (i - 1) * S + off;
    const v = Math.hypot(f[p] - f[q], f[p + 1] - f[q + 1], f[p + 2] - f[q + 2]) / (dt / (replay.timeScale || 1));
    if (v > max) max = v;
  }
  return max;
}


// ------------------------------------------------------------------ misc helpers

function makeSegment(replay, hand, kind, i0, i1) {
  return { hand, kind, i0, i1, t0: replay.times[i0], t1: replay.times[i1], frames: i1 - i0 + 1 };
}

function describeSegment(s) {
  const who = s.hand === 'G' ? '' : handName(s.hand, true) + ': ';
  const ms = Math.max(1, Math.round((s.t1 - s.t0) * 1000));
  switch (s.kind) {
    case KIND.LOST: return `${who}runtime reported tracking lost for ${ms} ms`;
    case KIND.FROZEN: return s.rotChange > 1
      ? `${who}position frozen for ${ms} ms while rotation kept moving (optical tracking lost)`
      : `${who}pose frozen for ${ms} ms (no tracking updates)`;
    case KIND.JUMP: return `${who}position jumped ${cm(s.size || 0)} cm in one frame`;
    case KIND.ROT: return `${who}rotation snapped`;
    case KIND.HITCH: return `Frame hitch: ${Math.round((s.maxDt || 0) * 1000)} ms frame`;
    default: return s.kind;
  }
}

export function handName(slot, capital = false) {
  const n = slot === 'L' ? 'left' : slot === 'R' ? 'right' : slot === 'H' ? 'head' : '?';
  return capital ? n[0].toUpperCase() + n.slice(1) : n;
}

function* runs(arr, bit, mergeGap) {
  let start = -1, last = -1;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] & bit) {
      if (start < 0) start = i;
      else if (i - last - 1 > mergeGap) { yield [start, last]; start = i; }
      last = i;
    }
  }
  if (start >= 0) yield [start, last];
}

function median(values) {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
}

function countBy(list, key) {
  const r = {};
  for (const x of list) { const k = key(x); r[k] = (r[k] || 0) + 1; }
  return r;
}

function cm(m) { return Math.round(m * 100); }

function cutStats(replay) {
  const good = (replay.header.cuts || []).filter((c) => c.total != null && c.speedOK && c.dirOK && c.saberOK && !c.tooSoon);
  const normal = good.filter((c) => c.max === 115);
  const avg = (sel) => (normal.length ? normal.reduce((s, c) => s + sel(c), 0) / normal.length : 0);
  return {
    count: good.length,
    avgTotal: avg((c) => c.total),
    avgBefore: avg((c) => c.before),
    avgAfter: avg((c) => c.after),
    avgAcc: avg((c) => c.acc),
  };
}

export { CUT_DIR_NAMES, HEAD_IN_WALL_BIT };
