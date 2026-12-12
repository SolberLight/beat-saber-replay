import { decodeReplay, Replay, formatTime, CUT_DIR_NAMES } from './model.js';
import { analyze, KIND_LABEL, VERDICT_LABEL, handName } from './analysis.js';
import { ReplayScene, VERDICT_COLOR, KIND_COLOR, scoreColor } from './scene.js';
import { Timeline } from './timeline.js';

const $ = (sel, root = document) => root.querySelector(sel);
function h(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') {
      // setProperty is required for CSS custom properties (--x); Object.assign silently drops them.
      for (const [sk, sv] of Object.entries(v)) if (sv != null) e.style.setProperty(sk.startsWith('--') ? sk : sk.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), sv);
    }
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

const SPEEDS = [0.1, 0.25, 0.5, 1, 1.5];
const DIFF_LABEL = { ExpertPlus: 'Expert+', Expert: 'Expert', Hard: 'Hard', Normal: 'Normal', Easy: 'Easy' };
const END_LABEL = { cleared: 'Cleared', failed: 'Failed', quit: 'Quit', restart: 'Restarted', unknown: 'Ended' };
const TYPE_LABEL = { miss: 'Miss', bad: 'Bad cut', bomb: 'Bomb', wall: 'Wall' };
const api = (name, suffix = '') => `/api/replays/${encodeURIComponent(name)}${suffix}`;

let player = null;
let libraryTimer = null;
let lastLibraryJson = '';
let localReplay = null;

// ====================================================================== routing

window.addEventListener('hashchange', route);
route();
setupDragDrop();

function route() {
  const hash = location.hash;
  if (hash.startsWith('#/r/')) {
    // #/r/<file>[@seconds] — the optional time opens the replay at that moment (and selects the issue there).
    const m = /^#\/r\/([^@]+)(?:@([\d.]+))?(?:&cam=(\w+))?$/.exec(hash);
    if (!m) { showLibrary(); return; }
    const name = decodeURIComponent(m[1]);
    if (player && player.source.name === name && m[2]) { player.goTo(Number(m[2])); return; }
    openReplay({ name, at: m[2] ? Number(m[2]) : null, cam: m[3] || null });
  }
  else if (hash === '#/local' && localReplay) openReplay(localReplay);
  else showLibrary();
}

function showView(id) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
  document.body.dataset.view = id;
}

// ====================================================================== library

async function showLibrary() {
  destroyPlayer();
  showView('library');
  document.title = 'Replay Inspector';
  await refreshLibrary(true);
  clearInterval(libraryTimer);
  libraryTimer = setInterval(() => { if (!document.hidden) refreshLibrary(false); }, 4000);
}

async function refreshLibrary(force) {
  let list, info;
  try {
    [list, info] = await Promise.all([fetch('/api/replays').then((r) => r.json()), fetch('/api/info').then((r) => r.json())]);
  } catch {
    renderLibraryError();
    return;
  }
  const json = JSON.stringify(list);
  if (!force && json === lastLibraryJson) return;
  lastLibraryJson = json;
  renderLibrary(list, info);
}

function renderLibraryError() {
  const root = $('#library-list');
  root.replaceChildren(h('div', { class: 'empty' },
    h('h2', {}, 'Viewer server not reachable'),
    h('p', {}, 'Start ReplayInspectorViewer.exe, or drop a .bsri file onto this page.')));
}

function renderLibrary(list, info) {
  $('#library-count').textContent = list.length ? `${list.length} replay${list.length === 1 ? '' : 's'}` : '';
  $('#library-folders').textContent = (info?.folders || []).join('  ·  ');
  const root = $('#library-list');
  if (!list.length) {
    root.replaceChildren(h('div', { class: 'empty' },
      h('h2', {}, 'No replays yet'),
      h('p', {}, 'Play a song in Beat Saber with the Replay Inspector mod installed. Each play is saved automatically and shows up here within a few seconds.'),
      h('p', { class: 'muted' }, 'Watching: ', (info?.folders || []).join(', '))));
    return;
  }
  const groups = new Map();
  for (const r of list) {
    const d = new Date(r.recordedAt || r.modified);
    const key = dayLabel(d);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const frag = [];
  for (const [label, items] of groups) {
    frag.push(h('div', { class: 'day' }, label));
    for (const r of items) frag.push(replayCard(r));
  }
  root.replaceChildren(...frag);
}

function replayCard(r) {
  const d = new Date(r.recordedAt || r.modified);
  const cover = h('div', { class: 'cover' });
  if (r.hasSongFolder) {
    const img = h('img', { src: api(r.name, '/cover'), alt: '', loading: 'lazy' });
    img.onerror = () => img.remove();
    cover.append(img);
  }
  if (r.error) {
    return h('div', { class: 'card broken' }, cover,
      h('div', { class: 'card-main' }, h('div', { class: 'song' }, r.name), h('div', { class: 'meta' }, `Could not read: ${r.error}`)));
  }
  const counts = [];
  if (r.misses) counts.push(h('span', { class: 'count miss', title: 'Misses' }, `${r.misses} miss${r.misses === 1 ? '' : 'es'}`));
  if (r.badCuts) counts.push(h('span', { class: 'count bad', title: 'Bad cuts' }, `${r.badCuts} bad`));
  if (r.bombHits) counts.push(h('span', { class: 'count bomb', title: 'Bomb hits' }, `${r.bombHits} bomb${r.bombHits === 1 ? '' : 's'}`));
  if (r.wallHits) counts.push(h('span', { class: 'count wall', title: 'Wall hits' }, `${r.wallHits} wall${r.wallHits === 1 ? '' : 's'}`));
  if (!counts.length) counts.push(h('span', { class: 'count clean' }, 'Full combo'));
  const del = h('button', {
    class: 'icon-btn delete', title: 'Delete this replay',
    onclick: async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!confirm(`Delete this replay?\n\n${r.song} (${DIFF_LABEL[r.difficulty] || r.difficulty})\n${d.toLocaleString()}`)) return;
      await fetch(api(r.name), { method: 'DELETE' });
      refreshLibrary(true);
    },
  }, '✕');
  return h('a', { class: 'card', href: `#/r/${encodeURIComponent(r.name)}` },
    cover,
    h('div', { class: 'card-main' },
      h('div', { class: 'song' }, r.song || r.name, r.subName ? h('span', { class: 'sub' }, ` ${r.subName}`) : null),
      h('div', { class: 'meta' }, [r.author, r.mappers ? `mapped by ${r.mappers}` : null].filter(Boolean).join(' · '))),
    h('div', { class: 'card-tags' },
      h('span', { class: 'pill diff' }, `${DIFF_LABEL[r.difficulty] || r.difficulty || '?'}${r.characteristic && r.characteristic !== 'Standard' ? ` · ${r.characteristic}` : ''}`),
      h('span', { class: `pill end ${r.end}` }, END_LABEL[r.end] || r.end || '?')),
    h('div', { class: 'card-counts' }, counts),
    h('div', { class: 'card-when' },
      h('div', {}, d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
      h('div', { class: 'muted' }, `${formatTime(r.played, 0)} played`)),
    del);
}

function dayLabel(d) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', year: today.getFullYear() === d.getFullYear() ? undefined : 'numeric' });
}

// ====================================================================== player

async function openReplay(source) {
  clearInterval(libraryTimer);
  destroyPlayer();
  showView('player');
  const loading = $('#loading');
  loading.hidden = false;
  loading.textContent = 'Loading replay…';
  try {
    const buf = source.buffer || await fetch(api(source.name)).then((r) => {
      if (!r.ok) throw new Error(r.status === 404 ? 'Replay not found (deleted?)' : `HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    const replay = new Replay(await decodeReplay(buf));
    loading.textContent = 'Analyzing tracking…';
    await new Promise((r) => setTimeout(r, 0));
    const analysis = analyze(replay);
    player = new Player(replay, analysis, source);
    loading.hidden = true;
  } catch (err) {
    console.error(err);
    loading.textContent = `Could not open replay: ${err.message}`;
  }
}

function destroyPlayer() {
  if (player) { player.dispose(); player = null; }
}

class Player {
  constructor(replay, analysis, source) {
    this.replay = replay;
    this.analysis = analysis;
    this.source = source;
    this.t = replay.t0;
    this.playing = false;
    this.speed = 1;
    this.reviewSpeed = null;
    this.stopAt = null;
    this.slowmo = loadPref('slowmo', true);
    this.audioOn = loadPref('audio', true);
    this.filter = 'all';
    this.selected = null;
    this.abort = new AbortController();
    window.__replayInspector = this; // handy for debugging in the console

    const H = replay.header;
    document.title = `${H.level?.name || 'Replay'} · Replay Inspector`;

    this.scene = new ReplayScene($('#viewport'), replay, analysis);
    this.scene.setOptions({
      paths: loadPref('paths', true), trails: loadPref('trails', true),
      outcomes: loadPref('outcomes', true), walls: loadPref('walls', true),
    });
    this.timeline = new Timeline($('#timeline'), replay, analysis, {
      onSeek: (t) => { this.stopAt = null; this.reviewSpeed = null; this.seek(t); },
      onHover: (hit) => showTooltip(hit),
      onPick: (issue) => this.focusIssue(issue),
    });

    this.setupAudio();
    this.renderSidebar();
    this.renderControls();
    this.bindKeys();
    this.setCamera(source.cam || loadPref('camera', 'behind'));
    if (source.at != null) this.goTo(source.at);

    this.lastNow = performance.now();
    this.tick = this.tick.bind(this);
    this.raf = requestAnimationFrame(this.tick);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.abort.abort();
    this.scene.dispose();
    this.timeline.dispose();
    if (this.audio) { this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); }
    showTooltip(null);
  }

  // ---------------------------------------------------------------- playback

  get rate() { return (this.stopAt != null && this.reviewSpeed ? this.reviewSpeed : this.speed) * (this.replay.timeScale || 1); }

  tick(now) {
    const dt = Math.min(0.1, (now - this.lastNow) / 1000);
    this.lastNow = now;
    if (this.playing) {
      this.t += dt * this.rate;
      this.syncAudio();
      if (this.stopAt != null && this.t >= this.stopAt) { this.t = this.stopAt; this.pause(); }
      if (this.t >= this.replay.t1) { this.t = this.replay.t1; this.pause(); }
      this.timeline.follow(this.t);
    }
    this.scene.update(this.t);
    this.scene.render();
    this.timeline.draw(this.t);
    this.updateHud();
    this.raf = requestAnimationFrame(this.tick);
  }

  play() {
    if (this.t >= this.replay.t1 - 0.01) this.t = this.replay.t0;
    this.playing = true;
    this.syncAudio();
    this.updatePlayButton();
  }

  pause() {
    this.playing = false;
    this.stopAt = null;
    this.reviewSpeed = null;
    if (this.audio && !this.audio.paused) this.audio.pause();
    this.updatePlayButton();
  }

  toggle() { if (this.playing) this.pause(); else this.play(); }

  seek(t) {
    this.t = Math.max(this.replay.t0, Math.min(this.replay.t1, t));
    if (this.audio && !this.audio.paused) this.audio.currentTime = Math.max(0, this.t + this.replay.audioOffset);
  }

  step(frames) {
    this.pause();
    const i = this.replay.frameIndexAt(this.t + 1e-6) + frames;
    this.seek(this.replay.times[Math.max(0, Math.min(this.replay.frameCount - 1, i))]);
  }

  setSpeed(s) {
    this.speed = s;
    this.reviewSpeed = null;
    for (const b of document.querySelectorAll('#speed button')) b.classList.toggle('on', Number(b.dataset.speed) === s);
  }

  setupAudio() {
    this.audio = null;
    this.audioReady = false;
    const note = $('#audio-state');
    if (!this.source.name) { note.textContent = 'No audio (local file)'; return; }
    const a = new Audio();
    a.preload = 'auto';
    a.preservesPitch = true;
    a.addEventListener('canplay', () => { this.audioReady = true; note.textContent = ''; }, { once: true });
    a.addEventListener('error', () => { this.audioReady = false; note.textContent = 'No song audio found'; });
    a.src = api(this.source.name, '/audio');
    this.audio = a;
  }

  syncAudio() {
    const a = this.audio;
    if (!a || !this.audioReady) return;
    const rate = this.rate;
    const at = this.t + this.replay.audioOffset;
    const want = this.playing && this.audioOn && rate >= 0.5 && rate <= 2 && at >= 0 && at < (a.duration || Infinity);
    if (!want) { if (!a.paused) a.pause(); return; }
    if (Math.abs(a.playbackRate - rate) > 1e-3) a.playbackRate = rate;
    if (a.paused) { a.currentTime = at; a.play().catch(() => {}); return; }
    const drift = a.currentTime - at;
    if (Math.abs(drift) > 0.15) a.currentTime = at;
    else this.t += drift * 0.08; // gently follow the audio clock
  }

  // ---------------------------------------------------------------- issues

  visibleIssues() {
    return this.analysis.issues.filter((x) => this.filter === 'all' || x.verdict === this.filter);
  }

  focusIssue(issue, autoplay = true) {
    if (!issue) return;
    this.selected = issue;
    this.scene.setFocus(issue);
    this.renderIssueList();
    this.seek(issue.tRef - 0.9);
    if (autoplay) {
      this.reviewSpeed = this.slowmo ? 0.3 : null;
      this.playing = true;
      this.stopAt = issue.tRef + 0.4;
      this.syncAudio();
      this.updatePlayButton();
    }
    const [a, b] = this.timeline.view;
    if (issue.tRef < a || issue.tRef > b) this.timeline.setView(issue.tRef - (b - a) / 2, issue.tRef + (b - a) / 2);
    const item = document.querySelector(`.issue[data-id="${issue.id}"]`);
    item?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /** Pauses at time t and selects the issue there, if any. */
  goTo(t) {
    this.pause();
    const near = this.analysis.issues.find((x) => Math.abs(x.tRef - t) < 1.0);
    if (near) {
      this.selected = near;
      this.scene.setFocus(near);
      this.renderIssueList();
    }
    this.seek(t);
  }

  nextIssue(dir) {
    const list = this.visibleIssues();
    if (!list.length) return;
    let target;
    if (this.selected && list.includes(this.selected)) {
      const i = list.indexOf(this.selected) + dir;
      target = list[Math.max(0, Math.min(list.length - 1, i))];
    } else {
      const ref = this.t + 0.9;
      target = dir > 0 ? list.find((x) => x.tRef > ref + 0.01) || list[list.length - 1] : [...list].reverse().find((x) => x.tRef < ref - 0.01) || list[0];
    }
    this.focusIssue(target);
  }

  // ---------------------------------------------------------------- sidebar

  renderSidebar() {
    const r = this.replay, H = r.header, A = this.analysis;
    const cover = $('#song-cover');
    cover.replaceChildren();
    if (this.source.name && H.level?.folder) {
      const img = h('img', { src: api(this.source.name, '/cover'), alt: '' });
      img.onerror = () => img.remove();
      cover.append(img);
    }
    $('#song-title').textContent = H.level?.name || 'Unknown song';
    $('#song-sub').textContent = [H.level?.subName, H.level?.author].filter(Boolean).join(' · ');
    const diff = H.difficulty || {};
    $('#song-meta').replaceChildren(
      h('span', { class: 'pill diff' }, DIFF_LABEL[diff.difficulty] || diff.difficulty || '?'),
      h('span', { class: `pill end ${H.end?.state}` }, END_LABEL[H.end?.state] || H.end?.state || '?'),
      h('span', { class: 'muted' }, (H.level?.mappers || []).length ? `mapped by ${H.level.mappers.join(', ')}` : ''),
    );

    const v = A.stats.verdicts;
    const chips = [['all', 'All', A.issues.length], ['tracking', 'Tracking', v.tracking || 0], ['lag', 'Lag', v.lag || 0], ['player', 'Player', v.player || 0], ['unclear', 'Unclear', v.unclear || 0]];
    $('#issue-filters').replaceChildren(...chips.filter(([k, , n]) => k === 'all' || n > 0).map(([k, label, n]) =>
      h('button', { class: `chip ${k}${this.filter === k ? ' on' : ''}`, onclick: () => { this.filter = k; this.renderSidebar(); } }, label, h('b', {}, n))));
    $('#tab-issues-count').textContent = A.issues.length;
    $('#tab-tracking-count').textContent = A.segments.length;
    this.renderIssueList();
    this.renderTracking();
    this.renderInfo();

    for (const btn of document.querySelectorAll('.tabs button')) {
      btn.onclick = () => {
        for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b === btn);
        for (const p of document.querySelectorAll('.tab-body')) p.hidden = p.id !== btn.dataset.tab;
      };
    }
  }

  renderIssueList() {
    const list = this.visibleIssues();
    const root = $('#issue-list');
    if (!this.analysis.issues.length) {
      root.replaceChildren(h('div', { class: 'empty small' }, h('b', {}, 'No misses, bad cuts, bombs or wall hits.'),
        h('p', {}, 'Check the Tracking tab for glitches that did not cost you a note.')));
      return;
    }
    root.replaceChildren(...list.map((x) => this.issueItem(x)));
  }

  issueItem(x) {
    const open = this.selected === x;
    const color = VERDICT_COLOR[x.verdict];
    const noteColor = x.type === 'wall' ? null : this.noteColorOf(x);
    const head = h('button', { class: 'issue-head', onclick: () => this.focusIssue(x) },
      h('span', { class: 'time' }, formatTime(x.tRef)),
      h('span', { class: `type-icon ${x.type}`, style: noteColor ? { '--nc': noteColor } : null }),
      h('span', { class: 'title' }, x.title),
      h('span', { class: 'verdict', style: { '--vc': color } }, VERDICT_LABEL[x.verdict]));
    const item = h('div', { class: `issue${open ? ' open' : ''}`, 'data-id': x.id, style: { '--vc': color } }, head,
      h('div', { class: 'headline' }, x.headline));
    if (open) item.append(this.issueDetail(x));
    return item;
  }

  noteColorOf(x) {
    const n = this.replay.notes[x.note];
    if (!n || n.g === 1) return '#6b6f80';
    return n.c === 0 ? this.replay.colors.A : this.replay.colors.B;
  }

  issueDetail(x) {
    const r = this.replay;
    const box = h('div', { class: 'detail' });
    if (x.reasons.length) {
      box.append(h('div', { class: 'detail-label' }, x.verdict === 'player' ? 'What happened' : 'What the game saw'),
        h('ul', {}, x.reasons.map((s) => h('li', {}, s))));
    }
    const ev = [...x.evidence, ...x.weakEvidence];
    if (ev.length) {
      box.append(h('div', { class: 'detail-label' }, 'Tracking / timing evidence'),
        h('ul', { class: 'evidence' }, ev.map((s) => h('li', {},
          h('button', { class: 'link', style: { '--kc': KIND_COLOR[s.kind] }, onclick: () => { this.pause(); this.seek(s.t0 - 0.15); } },
            `${relMs(s.t0 - x.tRef)}  `, s.text)))));
    }
    const rows = [];
    const g = x.metrics?.closest;
    if (g && x.type === 'miss') {
      for (const hand of ['L', 'R']) {
        const gh = g[hand];
        if (!gh) continue;
        rows.push([`${handName(hand, true)} blade vs hitbox`, gh.pass
          ? `went through (${Math.round(Math.abs(gh.pass.dirDev))}° off the arrow, ${gh.pass.maxSpeed.toFixed(1)} m/s)`
          : `${Math.round(gh.gap * 100)} cm short at ${relMs(gh.t - x.noteTime)}`]);
      }
    }
    if (x.metrics?.swingSpeed != null) rows.push(['Swing speed (tip)', `${x.metrics.swingSpeed.toFixed(1)} m/s`]);
    const cut = x.metrics?.cut || r.cutByNote.get(x.note);
    if (cut && x.type !== 'miss') {
      rows.push(['Cut by', `${handName(r.handForSaber(cut.saber), true)} saber`]);
      rows.push(['Direction off by', `${Math.round(cut.dirDev)}°`]);
      rows.push(['Saber speed', `${cut.speed.toFixed(1)} m/s`]);
      rows.push(['Cut timing', `${relMs(cut.timeDev)} vs note center`]);
    }
    const n = r.notes[x.note];
    if (n && n.g !== 1) rows.push(['Note', `${n.c === 0 ? 'Red' : 'Blue'} ${CUT_DIR_NAMES[n.d] || ''} · lane ${n.x + 1}, layer ${n.y + 1}`]);
    if (rows.length) box.append(h('table', { class: 'kv' }, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))));
    box.append(h('div', { class: 'detail-actions' },
      h('button', { class: 'btn', onclick: () => this.focusIssue(x) }, '↻ Replay moment'),
      h('button', { class: 'btn', onclick: () => this.nextIssue(-1) }, '← Prev'),
      h('button', { class: 'btn', onclick: () => this.nextIssue(1) }, 'Next →')));
    return box;
  }

  renderTracking() {
    const A = this.analysis, S = A.stats;
    const root = $('#tab-tracking');
    const handRow = (slot) => {
      const p = S.perHand[slot], rt = S.runtime[slot];
      const total = p.lost + p.frozen + p.jumps + p.rot;
      return h('tr', {},
        h('th', {}, handName(slot, true)),
        h('td', { class: total ? 'warn' : 'ok' }, total ? `${total} event${total === 1 ? '' : 's'}` : 'clean'),
        h('td', { class: 'muted' }, [p.lost && `${p.lost} lost`, p.frozen && `${p.frozen} frozen`, p.jumps && `${p.jumps} jumps`, p.rot && `${p.rot} rot`].filter(Boolean).join(', ') || '—'),
        h('td', { class: 'muted', title: 'Whether the XR runtime reported tracking state for this device' }, rt.available ? (rt.unreliable ? 'flags unreliable' : 'runtime flags') : 'no runtime flags'));
    };
    const items = A.segments.map((s) => h('button', {
      class: 'seg', style: { '--kc': KIND_COLOR[s.kind] },
      onclick: () => { this.pause(); this.seek(s.t0 - 0.4); this.setSpeed(0.25); },
    }, h('span', { class: 'time' }, formatTime(s.t0)), h('span', { class: 'kind' }, KIND_LABEL[s.kind]), h('span', { class: 'text' }, s.text)));
    root.replaceChildren(
      h('table', { class: 'kv hands' }, ['L', 'R', 'H'].map(handRow)),
      h('div', { class: 'detail-label' }, `Frame timing: median ${(S.medianDt * 1000).toFixed(1)} ms (${Math.round(S.fps)} fps), ${S.hitches} hitch${S.hitches === 1 ? '' : 'es'}, ${S.bigHitches} over ${Math.round(A.options.lagMinDt * 1000)} ms`),
      items.length ? h('div', { class: 'seg-list' }, items) : h('div', { class: 'empty small' }, h('b', {}, 'No tracking problems detected.')),
      h('p', { class: 'muted small' }, 'Lost = runtime said not tracked. Frozen = identical pose for several frames (no tracking data). Jump = the controller\'s tracked point moved in a way a hand can\'t (over ~150 g); 15 cm or more counts as a glitch that can cause a miss, smaller ones are shown faint. Hitch = slow frame.'));
  }

  renderInfo() {
    const H = this.replay.header, S = this.analysis.stats;
    const d = H.difficulty || {}, m = H.modifiers || {}, p = H.player || {}, dev = H.device || {};
    const activeMods = Object.entries(m).filter(([k, v]) => v === true || (k === 'songSpeed' && v !== 'Normal') || (k === 'energyType' && v !== 'Bar') || (k === 'obstacles' && v !== 'All')).map(([k, v]) => (v === true ? k : `${k}: ${v}`));
    const rows = [
      ['Recorded', H.recordedAt ? new Date(H.recordedAt).toLocaleString() : '?'],
      ['Result', `${END_LABEL[H.end?.state] || H.end?.state} · score ${(H.end?.score ?? 0).toLocaleString()} · max combo ${H.end?.maxCombo ?? 0}`],
      ['Played', `${formatTime(H.firstSongTime, 1)} → ${formatTime(H.lastSongTime, 1)}`],
      ['Difficulty', `${d.characteristic} ${DIFF_LABEL[d.difficulty] || d.difficulty}`],
      ['NJS / offset', `${fmt(d.effectiveNjs ?? d.njs)} / ${fmt(d.noteJumpStartBeatOffset)}`],
      ['Jump distance', d.jumpDistance ? `${fmt(d.jumpDistance)} m (${Math.round((d.jumpDuration || 0) * 500)} ms reaction)` : '?'],
      ['BPM', fmt(H.level?.bpm)],
      ['Modifiers', activeMods.length ? activeMods.join(', ') : 'none'],
      ['Player', `${p.leftHanded ? 'left-handed, ' : ''}height ${fmt(p.playerHeight)} m${p.automaticPlayerHeight ? ' (auto)' : ''}`],
      ['Headset', [dev.hmd, dev.xrLoader].filter(Boolean).join(' · ') || '?'],
      ['Controllers', [dev.left, dev.right].filter(Boolean).join(' / ') || '?'],
      ['Tracked point', ['L', 'R'].map((k) => {
        const tp = S.trackedPoint?.[k];
        return tp ? `${k} ${Math.round(-tp.offset[2] * 100)} cm below blade (${tp.source})` : null;
      }).filter(Boolean).join(' · ') || '?'],
      ['Frames', `${S.frames.toLocaleString()} (${Math.round(S.fps)} fps median)`],
      ['Avg cut (good)', S.cuts.count ? `${S.cuts.avgTotal.toFixed(1)} = ${S.cuts.avgBefore.toFixed(1)} pre + ${S.cuts.avgAcc.toFixed(1)} acc + ${S.cuts.avgAfter.toFixed(1)} post` : '—'],
      ['Mod / game', `${H.modVersion} / ${H.gameVersion}`],
      ['Level ID', H.level?.id || '?'],
    ];
    $('#tab-info').replaceChildren(h('table', { class: 'kv' }, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))));
  }

  // ---------------------------------------------------------------- controls + HUD

  renderControls() {
    const sig = { signal: this.abort.signal };
    $('#btn-play').addEventListener('click', () => this.toggle(), sig);
    $('#btn-prev-issue').addEventListener('click', () => this.nextIssue(-1), sig);
    $('#btn-next-issue').addEventListener('click', () => this.nextIssue(1), sig);
    $('#btn-back').addEventListener('click', () => this.seek(this.t - 1), sig);
    $('#btn-fwd').addEventListener('click', () => this.seek(this.t + 1), sig);
    $('#btn-step-back').addEventListener('click', () => this.step(-1), sig);
    $('#btn-step-fwd').addEventListener('click', () => this.step(1), sig);
    $('#speed').replaceChildren(...SPEEDS.map((s) => h('button', { 'data-speed': s, class: s === this.speed ? 'on' : '', onclick: () => this.setSpeed(s) }, `${s}×`)));
    const toggle = (id, get, set) => {
      const el = $(id);
      el.checked = get();
      el.addEventListener('change', () => set(el.checked), sig);
    };
    toggle('#opt-slowmo', () => this.slowmo, (v) => { this.slowmo = v; savePref('slowmo', v); });
    toggle('#opt-audio', () => this.audioOn, (v) => { this.audioOn = v; savePref('audio', v); this.syncAudio(); });
    for (const key of ['paths', 'trails', 'outcomes', 'walls']) {
      toggle(`#opt-${key}`, () => this.scene.options[key], (v) => { this.scene.setOptions({ [key]: v }); savePref(key, v); });
    }
    for (const b of document.querySelectorAll('#camera-bar button')) {
      b.addEventListener('click', () => this.setCamera(b.dataset.cam), sig);
    }
    $('#btn-library').addEventListener('click', () => { location.hash = '#/'; }, sig);
    $('#duration').textContent = formatTime(this.replay.t1);
    this.updatePlayButton();
  }

  setCamera(mode) {
    this.scene.setCamera(mode);
    savePref('camera', mode);
    for (const b of document.querySelectorAll('#camera-bar button')) b.classList.toggle('on', b.dataset.cam === mode);
  }

  updatePlayButton() {
    $('#btn-play').textContent = this.playing ? '❚❚' : '▶';
    $('#btn-play').title = this.playing ? 'Pause (Space)' : 'Play (Space)';
  }

  updateHud() {
    const r = this.replay, t = this.t;
    if (this._hudT === t && !this.playing) return;
    this._hudT = t;
    $('#current-time').textContent = formatTime(t);
    $('#hud-score').textContent = Replay.valueAt(r.scoreEvents, t, 0).toLocaleString();
    $('#hud-combo').textContent = Replay.valueAt(r.comboEvents, t, 0);
    const e = Replay.valueAt(r.energyEvents, t, 0.5);
    $('#hud-energy').style.width = `${Math.round(e * 100)}%`;
    const i = r.frameIndexAt(t);
    const dt = this.analysis.dts[i] || 0;
    const codes = this.analysis.codes;
    const recent = (slot) => {
      let c = 0;
      const j0 = r.frameIndexAt(t - 0.12 * (r.timeScale || 1));
      for (let j = j0; j <= i; j++) c |= codes[slot][j];
      return c;
    };
    for (const slot of ['L', 'R', 'H']) {
      const c = recent(slot);
      const el = $(`#trk-${slot}`);
      const [label, color] = c & 4 ? ['JUMP', KIND_COLOR.jump] : c & 1 ? ['LOST', KIND_COLOR.lost] : c & 2 ? ['FROZEN', KIND_COLOR.frozen] : c & 8 ? ['ROT SNAP', KIND_COLOR.rotjump] : ['OK', '#4ade80'];
      el.querySelector('b').textContent = label;
      el.style.setProperty('--sc', color);
      el.classList.toggle('bad', label !== 'OK');
    }
    const fpsEl = $('#trk-fps');
    fpsEl.querySelector('b').textContent = dt ? `${(dt * 1000).toFixed(1)} ms` : '—';
    const hitch = dt > Math.max(this.analysis.medianDt * this.analysis.options.hitchFactor, this.analysis.medianDt + this.analysis.options.hitchMinExtra);
    fpsEl.style.setProperty('--sc', hitch ? KIND_COLOR.hitch : '#4ade80');
    fpsEl.classList.toggle('bad', hitch);
    $('#rate-note').textContent = this.playing && this.reviewSpeed && this.stopAt != null ? `review ${this.reviewSpeed}×` : '';
  }

  bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.target.closest('input, textarea, select')) return;
      const k = e.key;
      const handled = () => e.preventDefault();
      if (k === ' ') { handled(); this.toggle(); }
      else if (k === 'ArrowLeft') { handled(); this.seek(this.t - (e.shiftKey ? 5 : 1)); }
      else if (k === 'ArrowRight') { handled(); this.seek(this.t + (e.shiftKey ? 5 : 1)); }
      else if (k === ',') this.step(-1);
      else if (k === '.') this.step(1);
      else if (k === 'n' || k === 'N' || k === ']') this.nextIssue(1);
      else if (k === 'p' || k === 'P' || k === '[') this.nextIssue(-1);
      else if (k === 'r' || k === 'R') { if (this.selected) this.focusIssue(this.selected); }
      else if (k >= '1' && k <= '5') this.setCamera(['behind', 'pov', 'side', 'top', 'free'][Number(k) - 1]);
      else if (k === 'm' || k === 'M') { const el = $('#opt-audio'); el.checked = !el.checked; el.dispatchEvent(new Event('change')); }
      else if (k === 't' || k === 'T') { const el = $('#opt-paths'); el.checked = !el.checked; el.dispatchEvent(new Event('change')); }
      else if (k === '+' || k === '=') this.setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(this.speed) + 1)] ?? 1);
      else if (k === '-') this.setSpeed(SPEEDS[Math.max(0, SPEEDS.indexOf(this.speed) - 1)] ?? 1);
      else if (k === 'Escape') { if ($('#help').open) $('#help').close(); else location.hash = '#/'; }
      else if (k === '?') $('#help').showModal();
    }, { signal: this.abort.signal });
  }
}

// ====================================================================== shared UI bits

function showTooltip(hit) {
  const tip = $('#tooltip');
  if (!hit) { tip.hidden = true; return; }
  tip.hidden = false;
  tip.textContent = hit.text;
  const x = Math.min(window.innerWidth - 340, hit.x + 14);
  tip.style.transform = `translate(${x}px, ${hit.y - 12}px) translateY(-100%)`;
}

function setupDragDrop() {
  const overlay = $('#drop-overlay');
  let depth = 0;
  window.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { depth++; overlay.hidden = false; } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) overlay.hidden = true; });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    const file = [...e.dataTransfer.files].find((f) => /\.bsri$/i.test(f.name)) || e.dataTransfer.files[0];
    if (file) openLocalFile(file);
  });
  $('#file-input').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) openLocalFile(f); e.target.value = ''; });
}

async function openLocalFile(file) {
  localReplay = { buffer: await file.arrayBuffer(), fileName: file.name };
  if (location.hash === '#/local') openReplay(localReplay);
  else location.hash = '#/local';
}

function relMs(dt) {
  const ms = Math.round(dt * 1000);
  return `${ms >= 0 ? '+' : '−'}${Math.abs(ms)} ms`;
}

function fmt(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return '?';
  return Number(v.toFixed(d)).toString();
}

function loadPref(key, fallback) {
  try { const v = localStorage.getItem(`ri.${key}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}

function savePref(key, value) {
  try { localStorage.setItem(`ri.${key}`, JSON.stringify(value)); } catch { /* private mode etc. */ }
}

export { scoreColor };
