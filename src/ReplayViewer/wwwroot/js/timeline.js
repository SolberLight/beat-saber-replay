// Canvas timeline: issues (colored by verdict), cut scores, energy, per-hand tracking lanes, frame time.

import { VERDICT_COLOR, KIND_COLOR, scoreColor } from './scene.js';
import { formatTime } from './model.js';
import { KIND_LABEL, VERDICT_LABEL } from './analysis.js';

const GUTTER = 78;
const LANES = [
  { id: 'ruler', h: 18 },
  { id: 'issues', h: 36, label: 'Notes' },
  { id: 'score', h: 26, label: 'Cut score' },
  { id: 'energy', h: 16, label: 'Energy' },
  { id: 'L', h: 14, label: 'Left hand' },
  { id: 'R', h: 14, label: 'Right hand' },
  { id: 'H', h: 14, label: 'Head' },
  { id: 'frame', h: 24, label: 'Frame time' },
];
const CODE_PRIORITY = [[4, KIND_COLOR.jump], [1, KIND_COLOR.lost], [2, KIND_COLOR.frozen], [8, KIND_COLOR.rotjump]];

export class Timeline {
  constructor(canvas, replay, analysis, { onSeek, onHover, onPick }) {
    this.canvas = canvas;
    this.replay = replay;
    this.analysis = analysis;
    this.onSeek = onSeek; this.onHover = onHover; this.onPick = onPick;
    this.view = [replay.t0, replay.t1];
    this.cache = document.createElement('canvas');
    this.dirty = true;
    this.lastT = NaN;
    this.hoverX = -1;
    let y = 0;
    this.lanes = LANES.map((l) => { const lane = { ...l, y }; y += l.h; return lane; });
    this.height = y + 4;
    canvas.style.height = `${this.height}px`;
    this.bind();
    this.resizeObserver = new ResizeObserver(() => { this.dirty = true; });
    this.resizeObserver.observe(canvas);
  }

  dispose() { this.resizeObserver.disconnect(); this.abort.abort(); }

  lane(id) { return this.lanes.find((l) => l.id === id); }
  xOf(t) { const [a, b] = this.view; return GUTTER + ((t - a) / (b - a)) * (this.w - GUTTER - 8); }
  tOf(x) { const [a, b] = this.view; return a + ((x - GUTTER) / (this.w - GUTTER - 8)) * (b - a); }

  setView(a, b) {
    const span = this.replay.t1 - this.replay.t0;
    const minSpan = 1.0;
    let len = Math.max(minSpan, Math.min(span, b - a));
    a = Math.max(this.replay.t0, Math.min(a, this.replay.t1 - len));
    this.view = [a, a + len];
    this.dirty = true;
  }

  resetView() { this.setView(this.replay.t0, this.replay.t1); }

  /** Keeps the playhead inside a zoomed view while playing. */
  follow(t) {
    const [a, b] = this.view;
    if (b - a >= this.replay.t1 - this.replay.t0 - 1e-6) return;
    if (t > b - (b - a) * 0.1 || t < a) this.setView(t - (b - a) * 0.25, t + (b - a) * 0.75);
  }

  bind() {
    this.abort = new AbortController();
    const opt = { signal: this.abort.signal };
    let dragging = false;
    const seekAt = (e) => {
      const x = e.offsetX;
      if (x < GUTTER) return;
      this.onSeek(Math.max(this.replay.t0, Math.min(this.replay.t1, this.tOf(x))));
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      const hit = this.hitTest(e.offsetX, e.offsetY);
      if (hit?.issue) { this.onPick?.(hit.issue); return; }
      dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      seekAt(e);
    }, opt);
    this.canvas.addEventListener('pointermove', (e) => {
      if (dragging) seekAt(e);
      this.hoverX = e.offsetX;
      const hit = this.hitTest(e.offsetX, e.offsetY);
      this.onHover?.(hit ? { ...hit, x: e.clientX, y: e.clientY } : null);
      this.canvas.style.cursor = hit?.issue ? 'pointer' : 'crosshair';
    }, opt);
    this.canvas.addEventListener('pointerup', () => { dragging = false; }, opt);
    this.canvas.addEventListener('pointerleave', () => { this.hoverX = -1; this.onHover?.(null); }, opt);
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [a, b] = this.view;
      const t = this.tOf(Math.max(GUTTER, e.offsetX));
      const k = Math.exp(e.deltaY * 0.0015);
      this.setView(t - (t - a) * k, t + (b - t) * k);
    }, { ...opt, passive: false });
    this.canvas.addEventListener('dblclick', () => this.resetView(), opt);
  }

  hitTest(x, y) {
    if (x < GUTTER) return null;
    const lane = this.lanes.find((l) => y >= l.y && y < l.y + l.h);
    if (!lane) return null;
    if (lane.id === 'issues') {
      let best = null, bestD = 8;
      for (const issue of this.analysis.issues) {
        const d = Math.abs(this.xOf(issue.tRef) - x);
        if (d < bestD) { bestD = d; best = issue; }
      }
      if (best) return { issue: best, text: `${formatTime(best.tRef)}  ${best.title} — ${VERDICT_LABEL[best.verdict]}\n${best.headline}` };
    }
    if (lane.id === 'L' || lane.id === 'R' || lane.id === 'H' || lane.id === 'frame') {
      const t = this.tOf(x), tol = (this.view[1] - this.view[0]) / (this.w - GUTTER) * 4;
      const hand = lane.id === 'frame' ? 'G' : lane.id;
      const seg = this.analysis.segments.find((s) => s.hand === hand && s.t1 >= t - tol && s.t0 <= t + tol);
      if (seg) return { segment: seg, text: `${formatTime(seg.t0)}  ${KIND_LABEL[seg.kind]}\n${seg.text}` };
    }
    return null;
  }

  draw(t) {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    if (w === 0) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(this.height * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(this.height * dpr);
      this.dirty = true;
    }
    this.w = w;
    if (this.dirty) { this.renderStatic(dpr); this.dirty = false; }
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // The cached layer is mostly transparent: without clearing, every frame would pile up on the last one.
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(this.cache, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (this.hoverX >= GUTTER) {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath(); ctx.moveTo(this.hoverX + 0.5, 0); ctx.lineTo(this.hoverX + 0.5, this.height); ctx.stroke();
    }
    const x = this.xOf(t);
    if (x >= GUTTER - 1 && x <= w) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, this.height); ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.moveTo(x - 5, 0); ctx.lineTo(x + 5, 0); ctx.lineTo(x, 6); ctx.fill();
    }
    this.lastT = t;
  }

  renderStatic(dpr) {
    const r = this.replay, A = this.analysis;
    const cv = this.cache;
    cv.width = this.canvas.width; cv.height = this.canvas.height;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.w;
    ctx.clearRect(0, 0, W, this.height);
    ctx.font = '11px "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    // Lane backgrounds + labels.
    for (const l of this.lanes) {
      if (l.id === 'ruler') continue;
      ctx.fillStyle = (this.lanes.indexOf(l) % 2) ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.045)';
      ctx.fillRect(GUTTER, l.y, W - GUTTER, l.h);
      ctx.fillStyle = '#8b93a7';
      ctx.fillText(l.label, 8, l.y + l.h / 2);
    }
    const [a, b] = this.view;
    const inView = (t) => t >= a && t <= b;

    // Ruler.
    const ruler = this.lane('ruler');
    const span = b - a;
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
    const step = steps.find((s) => (s / span) * (W - GUTTER) > 70) || 60;
    ctx.fillStyle = '#6b7385';
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    for (let tt = Math.ceil(a / step) * step; tt <= b; tt += step) {
      const x = this.xOf(tt);
      ctx.fillText(formatTime(tt, step < 1 ? 2 : 0), x + 3, ruler.y + ruler.h / 2);
      ctx.beginPath(); ctx.moveTo(x + 0.5, ruler.y + 4); ctx.lineTo(x + 0.5, this.height); ctx.stroke();
    }

    // Pauses.
    const pauses = r.header.pauses || [];
    ctx.fillStyle = 'rgba(148,163,184,0.25)';
    for (const p of pauses) if (p.type === 'pause' && inView(p.t)) ctx.fillRect(this.xOf(p.t) - 1, ruler.y + 6, 2, this.height);

    // Notes: faint ticks (red row above, blue row below), then issue markers.
    const L = this.lane('issues');
    for (const n of r.notes) {
      if (!inView(n.t) || n.g === 3) continue;
      const x = this.xOf(n.t);
      ctx.fillStyle = n.g === 1 ? 'rgba(160,160,170,0.5)' : n.c === 0 ? hexA(r.colors.A, 0.55) : hexA(r.colors.B, 0.55);
      const y = n.g === 1 ? L.y + L.h / 2 - 2 : n.c === 0 ? L.y + 4 : L.y + L.h - 10;
      ctx.fillRect(x - 0.5, y, 1.5, 6);
    }
    for (const x of A.issues) {
      if (!inView(x.tRef)) continue;
      drawMarker(ctx, x.type, this.xOf(x.tRef), L.y + L.h / 2, VERDICT_COLOR[x.verdict]);
    }

    // Cut scores 70..115.
    const S = this.lane('score');
    for (const c of r.header.cuts || []) {
      if (c.total == null || c.max !== 115 || !inView(c.t)) continue;
      const k = Math.max(0, Math.min(1, (c.total - 70) / 45));
      ctx.fillStyle = scoreColor(c.total);
      ctx.fillRect(this.xOf(c.t) - 1, S.y + S.h - 3 - k * (S.h - 6), 2, 2);
    }

    // Energy.
    const E = this.lane('energy');
    const energy = r.energyEvents;
    if (energy.length) {
      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let prev = 0.5;
      ctx.moveTo(GUTTER, E.y + E.h - 2 - prev * (E.h - 4));
      for (const [et, ev] of energy) {
        const x = Math.max(GUTTER, Math.min(W, this.xOf(et)));
        ctx.lineTo(x, E.y + E.h - 2 - prev * (E.h - 4));
        ctx.lineTo(x, E.y + E.h - 2 - ev * (E.h - 4));
        prev = ev;
      }
      ctx.lineTo(W, E.y + E.h - 2 - prev * (E.h - 4));
      ctx.stroke();
    }

    // Tracking lanes: per-pixel worst code + segments with a minimum width so short events stay visible.
    const pxCount = Math.max(1, Math.floor(W - GUTTER));
    const i0 = r.frameIndexAt(a), i1 = r.frameIndexAt(b);
    for (const slot of ['L', 'R', 'H']) {
      const lane = this.lane(slot);
      const codes = A.codes[slot];
      ctx.fillStyle = 'rgba(74,222,128,0.18)';
      ctx.fillRect(GUTTER, lane.y + lane.h / 2 - 1, W - GUTTER, 2);
      const px = new Uint8Array(pxCount + 2);
      for (let i = i0; i <= i1; i++) {
        const c = codes[i] & ~4; // jumps are drawn from segments below, sized by how big they were
        if (c) { const x = Math.floor(this.xOf(r.times[i]) - GUTTER); if (x >= 0 && x <= pxCount) px[x] |= c; }
      }
      for (let x = 0; x <= pxCount; x++) {
        const c = px[x];
        if (!c) continue;
        const col = CODE_PRIORITY.find(([bit]) => c & bit);
        ctx.fillStyle = col[1];
        ctx.fillRect(GUTTER + x, lane.y + 2, 1, lane.h - 4);
      }
      for (const s of A.segments) {
        if (s.hand !== slot || s.t1 < a || s.t0 > b) continue;
        const x0 = this.xOf(s.t0), x1 = Math.max(this.xOf(s.t1), x0 + 3);
        // Small jumps (prediction overshoot in fast swings) are drawn faint and half height.
        const weak = s.kind === 'jump' && !(s.size >= A.options.jumpStrongErr);
        ctx.globalAlpha = weak ? 0.5 : 1;
        ctx.fillStyle = KIND_COLOR[s.kind];
        const hh = weak ? (lane.h - 4) / 2 : lane.h - 4;
        ctx.fillRect(x0, lane.y + (lane.h - hh) / 2, x1 - x0, hh);
        ctx.globalAlpha = 1;
      }
    }

    // Frame time: per-pixel max dt, 0..50 ms.
    const F = this.lane('frame');
    const maxDt = new Float32Array(pxCount + 2);
    for (let i = Math.max(1, i0); i <= i1; i++) {
      const x = Math.floor(this.xOf(r.times[i]) - GUTTER);
      if (x >= 0 && x <= pxCount) maxDt[x] = Math.max(maxDt[x], A.dts[i]);
    }
    const med = A.medianDt;
    const hitchLimit = Math.max(med * A.options.hitchFactor, med + A.options.hitchMinExtra);
    const barH = (dt, min) => Math.max(min, Math.min(1, dt / 0.05) * (F.h - 4));
    ctx.fillStyle = 'rgba(148,163,184,0.45)';
    for (let x = 0; x <= pxCount; x++) {
      const dt = maxDt[x];
      if (!dt || dt > hitchLimit) continue;
      const h = barH(dt, 1);
      ctx.fillRect(GUTTER + x, F.y + F.h - 2 - h, 1, h);
    }
    // Hitches on top, 3 px wide, so a single long frame stays visible when zoomed out.
    for (let x = 0; x <= pxCount; x++) {
      const dt = maxDt[x];
      if (!(dt > hitchLimit)) continue;
      ctx.fillStyle = dt >= A.options.lagMinDt ? '#f43f5e' : KIND_COLOR.hitch;
      const h = barH(dt, 6);
      ctx.fillRect(GUTTER + x - 1, F.y + F.h - 2 - h, 3, h);
    }
    ctx.fillStyle = '#5d6577';
    ctx.font = '10px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(`${(med * 1000).toFixed(1)} ms`, W - 52, F.y + 7);
  }
}

function drawMarker(ctx, type, x, y, color) {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  const s = 6;
  ctx.beginPath();
  if (type === 'miss') {
    ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y + s); ctx.moveTo(x + s, y - s); ctx.lineTo(x - s, y + s);
    ctx.stroke();
  } else if (type === 'bad') {
    ctx.moveTo(x, y - s - 1); ctx.lineTo(x + s + 1, y); ctx.lineTo(x, y + s + 1); ctx.lineTo(x - s - 1, y); ctx.closePath();
    ctx.fill();
  } else if (type === 'bomb') {
    ctx.arc(x, y, s - 0.5, 0, Math.PI * 2); ctx.fill();
  } else {
    ctx.rect(x - s + 1, y - s + 1, 2 * s - 2, 2 * s - 2); ctx.fill();
  }
}

function hexA(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
