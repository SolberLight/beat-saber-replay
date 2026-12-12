// Replay data model. Everything here is in Unity (game) coordinates: x right, y up, z forward.
// No DOM / three.js dependencies so it can be unit-tested in Node.

export const FRAME = {
  T: 0, DT: 1, HEAD_POS: 2, HEAD_ROT: 5,
  L_BOTTOM: 9, L_TOP: 12, L_ROT: 15,
  R_BOTTOM: 19, R_TOP: 22, R_ROT: 25,
  FLAGS: 29, REAL: 30,
};

export const HAND = {
  L: { bottom: FRAME.L_BOTTOM, top: FRAME.L_TOP, rot: FRAME.L_ROT, device: 1, name: 'Left hand' },
  R: { bottom: FRAME.R_BOTTOM, top: FRAME.R_TOP, rot: FRAME.R_ROT, device: 2, name: 'Right hand' },
  H: { bottom: FRAME.HEAD_POS, top: FRAME.HEAD_POS, rot: FRAME.HEAD_ROT, device: 0, name: 'Head' },
};

export const HEAD_IN_WALL_BIT = 1 << 21;
export const DEVICE_BITS = 7;

export const GAMEPLAY = { NORMAL: 0, BOMB: 1, CHAIN_HEAD: 2, CHAIN_LINK: 3 };
export const CUT_DIR_NAMES = ['Up', 'Down', 'Left', 'Right', 'Up-left', 'Up-right', 'Down-left', 'Down-right', 'Dot'];
export const CUT_DIR_ARROWS = ['↑', '↓', '←', '→', '↖', '↗', '↙', '↘', '•'];
// Degrees around the note's z axis (Unity), matches NoteCutDirectionExtensions.RotationAngle.
export const CUT_DIR_ANGLE = [-180, 0, -90, 90, -135, 135, -45, 45, 0];

/** Decodes a .bsri file (gzip or already-decompressed bytes). */
export async function decodeReplay(input) {
  let buffer = input instanceof ArrayBuffer ? input : input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  let bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    buffer = await new Response(stream).arrayBuffer();
    bytes = new Uint8Array(buffer);
  }
  if (bytes.length < 12) throw new Error('File is too small to be a replay');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'BSRI') throw new Error('Not a Replay Inspector replay (.bsri)');
  const dv = new DataView(buffer);
  const version = dv.getUint32(4, true);
  const headerLen = dv.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + headerLen)));
  let offset = (12 + headerLen + 3) & ~3;
  const sections = {};
  for (const s of header.sections || []) {
    const n = s.count * s.stride;
    if (offset + n * 4 > buffer.byteLength) throw new Error(`Replay is truncated (section ${s.name})`);
    sections[s.name] = { data: new Float32Array(buffer, offset, n), stride: s.stride, count: s.count };
    offset += n * 4;
  }
  return { version, header, sections };
}

/** Per-object sample track: sorted times + positions (3) + rotations (4) + optional extra value. */
function buildTracks(section, itemCount, extra = false) {
  const tracks = new Array(itemCount).fill(null);
  if (!section || section.count === 0) return tracks;
  const { data, stride, count } = section;
  const counts = new Int32Array(itemCount);
  for (let k = 0; k < count; k++) {
    const idx = data[k * stride];
    if (idx >= 0 && idx < itemCount) counts[idx]++;
  }
  for (let i = 0; i < itemCount; i++) {
    if (counts[i] === 0) continue;
    tracks[i] = { n: 0, t: new Float64Array(counts[i]), p: new Float32Array(counts[i] * 3), q: new Float32Array(counts[i] * 4), x: extra ? new Float32Array(counts[i]) : null };
  }
  for (let k = 0; k < count; k++) {
    const o = k * stride;
    const idx = data[o];
    const tr = idx >= 0 && idx < itemCount ? tracks[idx] : null;
    if (!tr) continue;
    const j = tr.n++;
    tr.t[j] = data[o + 1];
    tr.p[j * 3] = data[o + 2]; tr.p[j * 3 + 1] = data[o + 3]; tr.p[j * 3 + 2] = data[o + 4];
    tr.q[j * 4] = data[o + 5]; tr.q[j * 4 + 1] = data[o + 6]; tr.q[j * 4 + 2] = data[o + 7]; tr.q[j * 4 + 3] = data[o + 8];
    if (tr.x) tr.x[j] = data[o + 9];
  }
  for (const tr of tracks) if (tr) sortTrack(tr);
  return tracks;
}

function sortTrack(tr) {
  let sorted = true;
  for (let j = 1; j < tr.n; j++) if (tr.t[j] < tr.t[j - 1]) { sorted = false; break; }
  if (!sorted) {
    const order = Array.from({ length: tr.n }, (_, j) => j).sort((a, b) => tr.t[a] - tr.t[b]);
    const t = new Float64Array(tr.n), p = new Float32Array(tr.n * 3), q = new Float32Array(tr.n * 4), x = tr.x ? new Float32Array(tr.n) : null;
    order.forEach((src, dst) => {
      t[dst] = tr.t[src];
      p.set(tr.p.subarray(src * 3, src * 3 + 3), dst * 3);
      q.set(tr.q.subarray(src * 4, src * 4 + 4), dst * 4);
      if (x) x[dst] = tr.x[src];
    });
    Object.assign(tr, { t, p, q, x });
  }
  // Collapse duplicate timestamps (keep the last sample, e.g. the exact pose at the cut).
  let w = 0;
  for (let r = 0; r < tr.n; r++) {
    if (w > 0 && tr.t[r] === tr.t[w - 1]) w--;
    if (w !== r) {
      tr.t[w] = tr.t[r];
      tr.p.copyWithin(w * 3, r * 3, r * 3 + 3);
      tr.q.copyWithin(w * 4, r * 4, r * 4 + 4);
      if (tr.x) tr.x[w] = tr.x[r];
    }
    w++;
  }
  tr.n = w;
  tr.t0 = tr.n ? tr.t[0] : Infinity;
  tr.t1 = tr.n ? tr.t[tr.n - 1] : -Infinity;
}

/** Largest index with arr[i] <= t (or -1). */
export function searchTime(arr, n, t) {
  let lo = 0, hi = n - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export function nlerpQuat(a, ao, b, bo, k, out, oo = 0) {
  let bx = b[bo], by = b[bo + 1], bz = b[bo + 2], bw = b[bo + 3];
  if (a[ao] * bx + a[ao + 1] * by + a[ao + 2] * bz + a[ao + 3] * bw < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let x = a[ao] + (bx - a[ao]) * k, y = a[ao + 1] + (by - a[ao + 1]) * k, z = a[ao + 2] + (bz - a[ao + 2]) * k, w = a[ao + 3] + (bw - a[ao + 3]) * k;
  const len = Math.hypot(x, y, z, w) || 1;
  out[oo] = x / len; out[oo + 1] = y / len; out[oo + 2] = z / len; out[oo + 3] = w / len;
  return out;
}

/** Rotates vector v by quaternion q (Unity convention, same math in any handedness). */
export function rotateVec(q, qo, vx, vy, vz, out, oo = 0) {
  const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  out[oo] = vx + w * tx + (y * tz - z * ty);
  out[oo + 1] = vy + w * ty + (z * tx - x * tz);
  out[oo + 2] = vz + w * tz + (x * ty - y * tx);
  return out;
}

export function quatAngleDeg(a, ao, b, bo) {
  const d = Math.abs(a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2] + a[ao + 3] * b[bo + 3]);
  return (2 * Math.acos(Math.min(1, d)) * 180) / Math.PI;
}

export class Replay {
  constructor({ header, sections }) {
    this.header = header;
    const fr = sections.frames || { data: new Float32Array(0), stride: 31, count: 0 };
    this.f = fr.data;
    this.stride = fr.stride;
    this.frameCount = fr.count;
    this.times = new Float64Array(this.frameCount);
    for (let i = 0; i < this.frameCount; i++) this.times[i] = this.f[i * this.stride];
    this.t0 = this.frameCount ? this.times[0] : 0;
    this.t1 = this.frameCount ? this.times[this.frameCount - 1] : 0;

    this.notes = header.notes || [];
    this.walls = header.walls || [];
    this.noteTracks = buildTracks(sections.noteSamples, this.notes.length, false);
    this.wallTracks = buildTracks(sections.wallSamples, this.walls.length, true);
    this.cutByNote = new Map((header.cuts || []).map((c) => [c.n, c]));
    this.missByNote = new Map((header.misses || []).map((m) => [m.n, m]));

    const leftType = header.sabers?.left || 'SaberA';
    this.saberTypeSlot = { SaberA: leftType === 'SaberA' ? 'L' : 'R', SaberB: leftType === 'SaberA' ? 'R' : 'L' };
    this.timeScale = header.timeScale || 1;
    this.audioOffset = header.level?.songTimeOffset || 0;
    this.colors = {
      L: header.colors?.saberA || '#c81414', R: header.colors?.saberB || '#288ed2',
      A: header.colors?.saberA || '#c81414', B: header.colors?.saberB || '#288ed2',
      wall: header.colors?.obstacles || '#ff3030',
    };
    // Saber colors follow saber type, not hand.
    this.handColor = { [this.saberTypeSlot.SaberA]: this.colors.A, [this.saberTypeSlot.SaberB]: this.colors.B, H: '#d8dde6' };

    this.scoreEvents = header.score || [];
    this.comboEvents = header.combo || [];
    this.energyEvents = header.energy || [];
  }

  /** Hand slot ('L'/'R') expected to cut a note of this color (0 = A, 1 = B). */
  handForColor(c) {
    if (c === 0) return this.saberTypeSlot.SaberA;
    if (c === 1) return this.saberTypeSlot.SaberB;
    return null;
  }

  /** Hand slot of a SaberType integer from a cut record (0 = SaberA). */
  handForSaber(s) { return s === 1 ? this.saberTypeSlot.SaberB : this.saberTypeSlot.SaberA; }

  frameIndexAt(t) { return Math.max(0, searchTime(this.times, this.frameCount, t)); }

  /** Interpolation parameters between frame i and i+1 for time t. */
  frameLerp(t) {
    const i = this.frameIndexAt(t);
    if (i >= this.frameCount - 1) return { i: this.frameCount - 1, j: this.frameCount - 1, k: 0 };
    const ta = this.times[i], tb = this.times[i + 1];
    const k = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 0;
    return { i, j: i + 1, k };
  }

  vec(i, off, out, oo = 0) {
    const b = i * this.stride + off;
    out[oo] = this.f[b]; out[oo + 1] = this.f[b + 1]; out[oo + 2] = this.f[b + 2];
    return out;
  }

  lerpVec(fl, off, out, oo = 0) {
    const a = fl.i * this.stride + off, b = fl.j * this.stride + off, k = fl.k, f = this.f;
    out[oo] = f[a] + (f[b] - f[a]) * k;
    out[oo + 1] = f[a + 1] + (f[b + 1] - f[a + 1]) * k;
    out[oo + 2] = f[a + 2] + (f[b + 2] - f[a + 2]) * k;
    return out;
  }

  lerpQuat(fl, off, out, oo = 0) {
    return nlerpQuat(this.f, fl.i * this.stride + off, this.f, fl.j * this.stride + off, fl.k, out, oo);
  }

  flags(i) { return this.f[i * this.stride + FRAME.FLAGS] | 0; }
  dt(i) { return this.f[i * this.stride + FRAME.DT]; }

  /** Note pose at time t (pos[3], rot[4]) or false when the note is not on screen at t. */
  notePose(noteIndex, t, pos, rot) {
    const tr = this.noteTracks[noteIndex];
    return trackPose(tr, t, pos, rot);
  }

  wallPose(wallIndex, t, pos, rot) {
    const tr = this.wallTracks[wallIndex];
    const j = trackPose(tr, t, pos, rot, true);
    return j;
  }

  wallLength(wallIndex, t) {
    const tr = this.wallTracks[wallIndex];
    if (!tr || !tr.n) return 0;
    const j = Math.max(0, searchTime(tr.t, tr.n, t));
    return tr.x[j];
  }

  /** Value of an event list [[t, v], ...] at time t. */
  static valueAt(events, t, fallback = 0) {
    let lo = 0, hi = events.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid][0] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans >= 0 ? events[ans][1] : fallback;
  }
}

function trackPose(tr, t, pos, rot) {
  if (!tr || tr.n === 0 || t < tr.t0 || t > tr.t1) return false;
  const j = searchTime(tr.t, tr.n, t);
  if (j < 0) return false;
  if (j >= tr.n - 1 || tr.t[j] === t) {
    pos[0] = tr.p[j * 3]; pos[1] = tr.p[j * 3 + 1]; pos[2] = tr.p[j * 3 + 2];
    if (rot) { rot[0] = tr.q[j * 4]; rot[1] = tr.q[j * 4 + 1]; rot[2] = tr.q[j * 4 + 2]; rot[3] = tr.q[j * 4 + 3]; }
    return true;
  }
  const k = (t - tr.t[j]) / (tr.t[j + 1] - tr.t[j]);
  for (let c = 0; c < 3; c++) pos[c] = tr.p[j * 3 + c] + (tr.p[(j + 1) * 3 + c] - tr.p[j * 3 + c]) * k;
  if (rot) nlerpQuat(tr.q, j * 4, tr.q, (j + 1) * 4, k, rot, 0);
  return true;
}

export function formatTime(t, decimals = 2) {
  if (!Number.isFinite(t)) return '--:--';
  const sign = t < 0 ? '-' : '';
  t = Math.abs(t);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${sign}${m}:${s.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0')}`;
}
