// three.js reconstruction of a replay. Game data is Unity (left-handed, +z forward);
// three.js is right-handed, so every position mirrors z and every rotation becomes (-x, -y, z, w).

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { FRAME, HAND, GAMEPLAY, searchTime } from './model.js';
import { HITBOX } from './analysis.js';

export const VERDICT_COLOR = { tracking: '#d946ef', lag: '#fde047', player: '#fb923c', unclear: '#94a3b8' };
export const KIND_COLOR = { lost: '#d946ef', frozen: '#a855f7', jump: '#f43f5e', rotjump: '#f0abfc', hitch: '#fde047' };
const OUTCOME_COLOR = { miss: '#ff4d4d', bad: '#fb923c', bomb: '#d946ef' };

const toV = (a, o, v) => v.set(a[o], a[o + 1], -a[o + 2]);
const toQ = (a, o, q) => q.set(-a[o], -a[o + 1], a[o + 2], a[o + 3]);
const NOTE_SIZE = 0.42;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

class Pool {
  constructor(parent, factory) { this.parent = parent; this.factory = factory; this.items = []; this.used = 0; }
  begin() { this.used = 0; }
  get() {
    if (this.used >= this.items.length) { const o = this.factory(); this.parent.add(o); this.items.push(o); }
    const o = this.items[this.used++];
    o.visible = true;
    return o;
  }
  end() { for (let i = this.used; i < this.items.length; i++) this.items[i].visible = false; }
}

export const CAMERA_MODES = ['behind', 'pov', 'side', 'top', 'free'];

export class ReplayScene {
  constructor(container, replay, analysis) {
    this.container = container;
    this.replay = replay;
    this.analysis = analysis;
    this.options = { paths: true, outcomes: true, trails: true, walls: true };
    this.focus = null;
    this.mode = 'behind';

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0b0d12');
    this.scene.fog = new THREE.Fog('#0b0d12', 14, 48);
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.03, 200);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;

    this.labels = document.createElement('div');
    this.labels.className = 'scene-labels';
    container.appendChild(this.labels);
    this.labelPool = [];
    this.labelsUsed = 0;

    this._v = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._q = new THREE.Quaternion();
    this._p = new Float32Array(3); this._r = new Float32Array(4); this._a = new Float32Array(3); this._b = new Float32Array(3);
    this.currentCodes = { L: 0, R: 0, H: 0 };

    this.buildEnvironment();
    this.buildObjects();
    this.setCamera('behind');
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  // ------------------------------------------------------------------ setup

  buildEnvironment() {
    const s = this.scene;
    s.add(new THREE.HemisphereLight('#c9d8ff', '#1a1a1a', 1.1));
    const dir = new THREE.DirectionalLight('#ffffff', 1.4);
    dir.position.set(2, 6, 3);
    s.add(dir);

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 90), new THREE.MeshStandardMaterial({ color: '#12151c', roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.z = -30;
    s.add(floor);

    const track = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 60), new THREE.MeshStandardMaterial({ color: '#1a1f2b', roughness: 0.9 }));
    track.rotation.x = -Math.PI / 2;
    track.position.set(0, 0.002, -28);
    s.add(track);

    const laneMat = new THREE.LineBasicMaterial({ color: '#2b3344' });
    const pts = [];
    for (const x of [-1.2, -0.6, 0, 0.6, 1.2]) pts.push(x, 0.004, 2, x, 0.004, -58);
    const laneGeo = new THREE.BufferGeometry();
    laneGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    s.add(new THREE.LineSegments(laneGeo, laneMat));

    // Player area outline.
    const sq = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.8, 0.005, 0.8), new THREE.Vector3(0.8, 0.005, 0.8), new THREE.Vector3(0.8, 0.005, -0.8), new THREE.Vector3(-0.8, 0.005, -0.8)]),
      new THREE.LineBasicMaterial({ color: '#3a4458' }));
    s.add(sq);
  }

  buildObjects() {
    const r = this.replay;
    const colorA = new THREE.Color(r.colors.A), colorB = new THREE.Color(r.colors.B);
    const mkNoteMat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.4, metalness: 0.1, emissive: c, emissiveIntensity: 0.18 });
    this.noteMats = { 0: mkNoteMat(colorA), 1: mkNoteMat(colorB) };
    const white = new THREE.MeshBasicMaterial({ color: '#f5f7fb' });

    const box = new THREE.BoxGeometry(NOTE_SIZE, NOTE_SIZE, NOTE_SIZE);
    const chainBox = new THREE.BoxGeometry(NOTE_SIZE, NOTE_SIZE * 0.32, NOTE_SIZE);
    const face = NOTE_SIZE / 2 + 0.002;
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(-0.15, -0.02); arrowShape.lineTo(0.15, -0.02); arrowShape.lineTo(0, -0.14); arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape).translate(0, 0, face);
    const dotGeo = new THREE.CircleGeometry(0.07, 20).translate(0, 0, face);
    const chainDotGeo = new THREE.CircleGeometry(0.05, 16).translate(0, 0, face);
    const outlineGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(NOTE_SIZE + 0.08, NOTE_SIZE + 0.08, NOTE_SIZE + 0.08));

    const makeNote = (chain) => () => {
      const g = new THREE.Group();
      g.body = new THREE.Mesh(chain ? chainBox : box, this.noteMats[0]);
      g.arrow = new THREE.Mesh(arrowGeo, white);
      g.dot = new THREE.Mesh(chain ? chainDotGeo : dotGeo, white);
      g.outline = new THREE.LineSegments(outlineGeo, new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95 }));
      g.add(g.body, g.arrow, g.dot, g.outline);
      return g;
    };
    this.notesGroup = new THREE.Group();
    this.scene.add(this.notesGroup);
    this.notePool = new Pool(this.notesGroup, makeNote(false));
    this.chainPool = new Pool(this.notesGroup, makeNote(true));

    const bombGeo = new THREE.IcosahedronGeometry(0.19, 1);
    const bombMat = new THREE.MeshStandardMaterial({ color: '#2a2b33', roughness: 0.35, metalness: 0.7, flatShading: true });
    const bombWire = new THREE.LineBasicMaterial({ color: '#6b6f80' });
    this.bombPool = new Pool(this.notesGroup, () => {
      const g = new THREE.Group();
      g.body = new THREE.Mesh(bombGeo, bombMat);
      g.add(g.body, new THREE.LineSegments(new THREE.EdgesGeometry(bombGeo), bombWire));
      g.outline = new THREE.LineSegments(outlineGeo, new THREE.LineBasicMaterial({ color: '#ffffff' }));
      g.add(g.outline);
      return g;
    });

    // Walls: unit box spanning x[-.5,.5], y[0,1], z[0,-1] (three space) scaled by width/height/length.
    const wallGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, -0.5);
    const wallColor = new THREE.Color(r.colors.wall);
    const wallMat = new THREE.MeshBasicMaterial({ color: wallColor, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
    const wallEdge = new THREE.LineBasicMaterial({ color: wallColor });
    const wallEdges = new THREE.EdgesGeometry(wallGeo);
    this.wallPool = new Pool(this.scene, () => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(wallGeo, wallMat), new THREE.LineSegments(wallEdges, wallEdge));
      return g;
    });

    // Sabers.
    this.sabers = {};
    for (const hand of ['L', 'R']) {
      const color = new THREE.Color(r.handColor[hand]);
      const blade = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 1, 10), new THREE.MeshBasicMaterial({ color }));
      const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 1, 12, 1, true),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false }));
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.2, 10), new THREE.MeshStandardMaterial({ color: '#8a90a0', roughness: 0.5, metalness: 0.6 }));
      this.scene.add(blade, glow, handle);
      this.sabers[hand] = { blade, glow, handle, color, trail: this.makeTrail(color), path: this.makePath() };
    }

    // Head.
    const head = new THREE.Group();
    const shellGeo = new THREE.BoxGeometry(0.19, 0.1, 0.11);
    const shell = new THREE.Mesh(shellGeo, new THREE.MeshStandardMaterial({ color: '#5b6476', roughness: 0.55 }));
    const shellEdges = new THREE.LineSegments(new THREE.EdgesGeometry(shellGeo), new THREE.LineBasicMaterial({ color: '#c3cad8' }));
    const visor = new THREE.Mesh(new THREE.PlaneGeometry(0.17, 0.07), new THREE.MeshBasicMaterial({ color: '#7dd3fc' }));
    visor.position.z = -0.056;
    visor.rotation.y = Math.PI;
    // Strap ring so the head reads from behind too.
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.008, 6, 24), new THREE.MeshBasicMaterial({ color: '#7dd3fc' }));
    strap.rotation.x = Math.PI / 2;
    strap.scale.set(1, 1.25, 1);
    strap.position.z = 0.05;
    const fwd = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, -0.06), new THREE.Vector3(0, 0, -0.45)]), new THREE.LineBasicMaterial({ color: '#7dd3fc', transparent: true, opacity: 0.6 }));
    head.add(shell, shellEdges, visor, strap, fwd);
    head.strap = strap;
    head.shell = shell;
    head.visor = visor;
    this.scene.add(head);
    this.head = head;
    this.headPath = this.makePath();

    // Cut / miss flashes.
    const ringGeo = new THREE.RingGeometry(0.16, 0.2, 32);
    this.flashPool = new Pool(this.scene, () => new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: '#fff', transparent: true, depthWrite: false, side: THREE.DoubleSide })));

    // Issue focus helpers.
    this.focusGhost = new THREE.LineSegments(outlineGeo, new THREE.LineBasicMaterial({ color: '#ffffff' }));
    this.focusLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineDashedMaterial({ color: '#ffffff', dashSize: 0.03, gapSize: 0.02 }));
    this.focusBlade = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineDashedMaterial({ color: '#ffffff', dashSize: 0.05, gapSize: 0.03, transparent: true, opacity: 0.8 }));
    this.focusDot = new THREE.Mesh(new THREE.SphereGeometry(0.02, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
    // The game's good-cut hitbox (much bigger than the cube). Unity local center z -> three.js +z.
    const hbScale = this.replay.header.modifiers?.notesUniformScale || 1;
    const hb = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(HITBOX.half[0] * 2, HITBOX.half[1] * 2, HITBOX.half[2] * 2)),
      new THREE.LineDashedMaterial({ color: '#ffffff', dashSize: 0.04, gapSize: 0.03, transparent: true, opacity: 0.55 }));
    hb.computeLineDistances();
    hb.position.set(HITBOX.center[0], HITBOX.center[1], -HITBOX.center[2]);
    this.focusHitbox = new THREE.Group();
    this.focusHitbox.add(hb);
    this.focusHitbox.scale.setScalar(hbScale);
    this.focusHitbox.edges = hb;
    this.scene.add(this.focusGhost, this.focusLine, this.focusBlade, this.focusDot, this.focusHitbox);
    this.setFocusVisible(false);
  }

  makeTrail(color) {
    const MAX = 64;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 2 * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX * 2 * 3), 3));
    const idx = [];
    for (let i = 0; i < MAX - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return { mesh, MAX, color };
  }

  makePath() {
    const MAX = 512;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3));
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95 }));
    line.frustumCulled = false;
    this.scene.add(line);
    return { line, MAX };
  }

  // ------------------------------------------------------------------ public API

  setOptions(opts) { Object.assign(this.options, opts); }

  setFocus(issue) { this.focus = issue; }

  setCamera(mode) {
    this.mode = mode;
    const c = this.camera, ctl = this.controls;
    ctl.enabled = mode !== 'pov';
    c.fov = mode === 'pov' ? 85 : 60;
    c.updateProjectionMatrix();
    const presets = {
      behind: { pos: [0, 2.15, 2.6], target: [0, 1.15, -3.2] },
      side: { pos: [3.6, 1.5, -0.9], target: [0, 1.2, -0.9] },
      top: { pos: [0, 6.5, 0.4], target: [0, 0.8, -2.2] },
      free: { pos: [-2.6, 2.4, 2.2], target: [0, 1.2, -1.2] },
    };
    const p = presets[mode];
    if (p) {
      c.position.set(...p.pos);
      ctl.target.set(...p.target);
      ctl.update();
    }
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render() {
    if (this.mode !== 'pov') this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();
  }

  dispose() {
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.remove();
  }

  // ------------------------------------------------------------------ per frame

  update(t) {
    const r = this.replay, A = this.analysis;
    const fl = r.frameLerp(t);
    this.labelsUsed = 0;

    // Current tracking state (shown on sabers + HUD).
    for (const slot of ['L', 'R', 'H']) this.currentCodes[slot] = A.codes[slot][fl.i] | A.codes[slot][fl.j];

    // Head.
    r.lerpVec(fl, FRAME.HEAD_POS, this._p);
    r.lerpQuat(fl, FRAME.HEAD_ROT, this._r);
    toV(this._p, 0, this.head.position);
    toQ(this._r, 0, this.head.quaternion);
    this.head.visible = this.mode !== 'pov';
    const headColor = this.currentCodes.H ? KIND_COLOR.lost : '#7dd3fc';
    this.head.visor.material.color.set(headColor);
    this.head.strap.material.color.set(headColor);
    if (this.mode === 'pov') {
      this.camera.position.lerp(this.head.position, 0.6);
      this.camera.quaternion.slerp(this.head.quaternion, 0.35);
    }

    // Sabers.
    for (const hand of ['L', 'R']) this.updateSaber(hand, fl, t);
    this.updatePath(this.headPath, 'H', t, FRAME.HEAD_POS);
    this.headPath.line.visible = this.options.paths && this.mode !== 'pov';

    this.updateNotes(t);
    this.updateWalls(t);
    this.updateFlashes(t);
    this.updateFocus(t);
    this.updateIssueLabels(t);
  }

  updateSaber(hand, fl, t) {
    const r = this.replay, s = this.sabers[hand], h = HAND[hand];
    r.lerpVec(fl, h.bottom, this._a);
    r.lerpVec(fl, h.top, this._b);
    const a = toV(this._a, 0, new THREE.Vector3()), b = toV(this._b, 0, new THREE.Vector3());
    const dir = this._v.copy(b).sub(a);
    const len = dir.length() || 1;
    dir.divideScalar(len);
    const q = this._q.setFromUnitVectors(Y_AXIS, dir);
    for (const m of [s.blade, s.glow]) {
      m.position.copy(a).addScaledVector(dir, len / 2);
      m.quaternion.copy(q);
      m.scale.set(1, len, 1);
    }
    s.handle.position.copy(a).addScaledVector(dir, -0.1);
    s.handle.quaternion.copy(q);

    const code = this.currentCodes[hand];
    const warn = code & 4 ? KIND_COLOR.jump : code & 1 ? KIND_COLOR.lost : code & 2 ? KIND_COLOR.frozen : code & 8 ? KIND_COLOR.rotjump : null;
    s.blade.material.color.set(warn || s.color);
    s.glow.material.color.set(warn || s.color);
    s.glow.material.opacity = warn ? 0.6 + 0.3 * Math.sin(performance.now() / 60) : 0.28;

    this.updateTrail(s.trail, hand, t);
    s.trail.mesh.visible = this.options.trails;
    this.updatePath(s.path, hand, t, h.bottom);
    s.path.line.visible = this.options.paths;
  }

  updateTrail(trail, hand, t) {
    const r = this.replay, h = HAND[hand];
    const dur = 0.12 * (r.timeScale || 1);
    const pos = trail.mesh.geometry.attributes.position, col = trail.mesh.geometry.attributes.color;
    const iEnd = r.frameIndexAt(t);
    let iStart = r.frameIndexAt(t - dur);
    if (iEnd - iStart + 1 > trail.MAX) iStart = iEnd - trail.MAX + 1;
    let n = 0;
    for (let i = iStart; i <= iEnd; i++, n++) {
      r.vec(i, h.bottom, this._a);
      r.vec(i, h.top, this._b);
      const k = (r.times[i] - (t - dur)) / dur;
      const f = Math.max(0, Math.min(1, k)) ** 1.5;
      // Trail along the outer 60% of the blade.
      for (let c = 0; c < 3; c++) this._a[c] = this._a[c] + (this._b[c] - this._a[c]) * 0.4;
      pos.setXYZ(n * 2, this._a[0], this._a[1], -this._a[2]);
      pos.setXYZ(n * 2 + 1, this._b[0], this._b[1], -this._b[2]);
      col.setXYZ(n * 2, trail.color.r * f, trail.color.g * f, trail.color.b * f);
      col.setXYZ(n * 2 + 1, trail.color.r * f, trail.color.g * f, trail.color.b * f);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    trail.mesh.geometry.setDrawRange(0, Math.max(0, n - 1) * 6);
  }

  /** Hand/head position path: past 0.75 s solid, next 0.35 s faint; tracking problems recolored. */
  updatePath(path, slot, t, off) {
    const r = this.replay, codes = this.analysis.codes[slot];
    const pos = path.line.geometry.attributes.position, col = path.line.geometry.attributes.color;
    const base = new THREE.Color(slot === 'H' ? '#9aa4b8' : r.handColor[slot]);
    const i0 = r.frameIndexAt(t - 0.75), i1 = Math.min(r.frameCount - 1, r.frameIndexAt(t + 0.35));
    const step = Math.max(1, Math.ceil((i1 - i0 + 1) / path.MAX));
    const tmp = new THREE.Color();
    let n = 0;
    for (let i = i0; i <= i1 && n < path.MAX; i += step, n++) {
      r.vec(i, off, this._a);
      pos.setXYZ(n, this._a[0], this._a[1], -this._a[2]);
      const code = codes[i];
      if (code & 4) tmp.set(KIND_COLOR.jump);
      else if (code & 1) tmp.set(KIND_COLOR.lost);
      else if (code & 2) tmp.set(KIND_COLOR.frozen);
      else tmp.copy(base);
      const future = r.times[i] > t;
      const k = future ? 0.3 : 0.35 + 0.65 * (1 - (t - r.times[i]) / 0.75);
      col.setXYZ(n, tmp.r * k, tmp.g * k, tmp.b * k);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    path.line.geometry.setDrawRange(0, n);
  }

  updateNotes(t) {
    const r = this.replay;
    this.notePool.begin(); this.chainPool.begin(); this.bombPool.begin();
    for (let i = 0; i < r.notes.length; i++) {
      const tr = r.noteTracks[i];
      if (!tr || t < tr.t0 || t > tr.t1) continue;
      if (!r.notePose(i, t, this._p, this._r)) continue;
      const note = r.notes[i];
      let obj;
      if (note.g === GAMEPLAY.BOMB) obj = this.bombPool.get();
      else {
        obj = (note.g === GAMEPLAY.CHAIN_LINK ? this.chainPool : this.notePool).get();
        obj.body.material = this.noteMats[note.c === 1 ? 1 : 0];
        obj.arrow.visible = note.d !== 8 && note.g !== GAMEPLAY.CHAIN_LINK;
        obj.dot.visible = !obj.arrow.visible;
      }
      toV(this._p, 0, obj.position);
      toQ(this._r, 0, obj.quaternion);
      const outcome = note.r === 'miss' || note.r === 'bad' || note.r === 'bomb' ? note.r : null;
      const focused = this.focus && this.focus.note === i;
      obj.outline.visible = !!((this.options.outcomes && outcome) || focused);
      if (obj.outline.visible) obj.outline.material.color.set(focused ? VERDICT_COLOR[this.focus.verdict] : OUTCOME_COLOR[outcome]);
    }
    this.notePool.end(); this.chainPool.end(); this.bombPool.end();
  }

  updateWalls(t) {
    const r = this.replay;
    this.wallPool.begin();
    if (this.options.walls) {
      for (let i = 0; i < r.walls.length; i++) {
        if (!r.wallPose(i, t, this._p, this._r)) continue;
        const w = r.walls[i];
        const obj = this.wallPool.get();
        toV(this._p, 0, obj.position);
        toQ(this._r, 0, obj.quaternion);
        obj.scale.set(w.width || 0.6, w.height || 1, Math.max(0.01, r.wallLength(i, t)));
      }
    }
    this.wallPool.end();
  }

  updateFlashes(t) {
    const r = this.replay, cuts = r.header.cuts || [], misses = r.header.misses || [];
    this.flashPool.begin();
    const life = 0.3;
    const showFlash = (posArr, color, age) => {
      const m = this.flashPool.get();
      toV(posArr, 0, m.position);
      m.quaternion.copy(this.camera.quaternion);
      const s = 0.6 + age / life * 1.4;
      m.scale.set(s, s, s);
      m.material.color.set(color);
      m.material.opacity = 1 - age / life;
    };
    for (let k = lowerBound(cuts, t - life); k < cuts.length && cuts[k].t <= t; k++) {
      const c = cuts[k];
      const note = r.notes[c.n];
      const color = note?.r === 'bomb' ? OUTCOME_COLOR.bomb : note?.r === 'bad' ? OUTCOME_COLOR.bad : scoreColor(c.total);
      showFlash(c.notePos || c.point, color, t - c.t);
    }
    for (let k = lowerBound(misses, t - life); k < misses.length && misses[k].t <= t; k++) {
      showFlash(misses[k].pos, OUTCOME_COLOR.miss, t - misses[k].t);
    }
    this.flashPool.end();
  }

  setFocusVisible(v) {
    this.focusGhost.visible = this.focusLine.visible = this.focusBlade.visible = this.focusDot.visible = this.focusHitbox.visible = v;
  }

  updateFocus(t) {
    const x = this.focus;
    const g = x && x.expectedHand && x.metrics?.closest?.[x.expectedHand];
    if (!x || !g || Math.abs(t - x.tRef) > 1.5 || x.type !== 'miss') { this.setFocusVisible(false); return; }
    this.setFocusVisible(true);
    const color = VERDICT_COLOR[x.verdict];
    const np = toV(g.notePos, 0, new THREE.Vector3());
    const bp = toV(g.bladePoint, 0, new THREE.Vector3());
    const xp = toV(g.boxPoint, 0, new THREE.Vector3());
    this.focusGhost.position.copy(np);
    toQ(g.noteRot, 0, this.focusGhost.quaternion);
    this.focusGhost.material.color.set(color);
    this.focusHitbox.position.copy(np);
    toQ(g.noteRot, 0, this.focusHitbox.quaternion);
    this.focusHitbox.edges.material.color.set(color);
    this.focusLine.visible = !g.pass && g.gap >= 0.01;
    this.focusLine.geometry.setFromPoints([xp, bp]);
    this.focusLine.computeLineDistances();
    this.focusLine.material.color.set(color);
    this.focusDot.position.copy(bp);
    this.focusDot.material.color.set(color);
    const h = HAND[x.expectedHand];
    this.replay.vec(g.frame, h.bottom, this._a);
    this.replay.vec(g.frame, h.top, this._b);
    this.focusBlade.geometry.setFromPoints([toV(this._a, 0, new THREE.Vector3()), toV(this._b, 0, new THREE.Vector3())]);
    this.focusBlade.computeLineDistances();
    const text = g.pass ? `through hitbox · ${Math.round(Math.abs(g.pass.dirDev))}° off` : `${Math.round(g.gap * 100)} cm short`;
    this.addLabel(g.pass ? bp : xp.clone().lerp(bp, 0.5), text, color, 'dist');
  }

  updateIssueLabels(t) {
    for (const x of this.analysis.issues) {
      if (t < x.tRef - 0.9 || t > x.tRef + 0.6) continue;
      let pos = null;
      if (x.note != null && this.replay.notePose(x.note, Math.min(t, this.replay.noteTracks[x.note]?.t1 ?? t), this._p, null)) pos = toV(this._p, 0, new THREE.Vector3());
      else if (x.type === 'wall') pos = this.head.position.clone();
      if (!pos) continue;
      pos.y += 0.38;
      const verdict = x.verdict === 'player' ? '' : ` · ${x.verdict}`;
      this.addLabel(pos, `${x.type === 'bad' ? 'BAD CUT' : x.type.toUpperCase()}${verdict}`, VERDICT_COLOR[x.verdict], 'issue');
    }
  }

  // ------------------------------------------------------------------ HTML labels

  addLabel(worldPos, text, color, kind) {
    if (this.labelsUsed >= this.labelPool.length) {
      const el = document.createElement('div');
      this.labels.appendChild(el);
      this.labelPool.push({ el, pos: new THREE.Vector3() });
    }
    const l = this.labelPool[this.labelsUsed++];
    l.pos.copy(worldPos);
    if (l.text !== text) { l.el.textContent = text; l.text = text; }
    l.el.className = `scene-label lbl-${kind}`;
    l.el.style.setProperty('--c', color);
  }

  updateLabels() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    for (let i = 0; i < this.labelPool.length; i++) {
      const l = this.labelPool[i];
      if (i >= this.labelsUsed) { l.el.style.display = 'none'; continue; }
      const p = this._v2.copy(l.pos).project(this.camera);
      if (p.z > 1 || p.z < -1) { l.el.style.display = 'none'; continue; }
      l.el.style.display = '';
      l.el.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px) translate(-50%, -100%)`;
    }
  }

  snapshot() { return this.renderer.domElement.toDataURL('image/png'); }
}

export function scoreColor(total) {
  if (total == null) return '#9ca3af';
  if (total >= 113) return '#4ade80';
  if (total >= 108) return '#a3e635';
  if (total >= 100) return '#facc15';
  return '#fb923c';
}

function lowerBound(list, t) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].t < t) lo = mid + 1; else hi = mid; }
  return lo;
}

export { searchTime };
