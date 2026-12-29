// Button & Brush — a complete top-down curling match against the computer.
//
// You throw teal stones, the computer throws amber. Four ends, four stones
// each per end, alternating throws, last stone (the hammer) to the team that
// did not score. Aim with the mouse, set weight with the wheel or W/S, set
// the turn (curl) with Q/E, throw with a click or Space, then hold to sweep:
// brushing the ice in front of a moving stone cuts friction and straightens
// the curl, at the cost of a stamina bar. Stones that stop short of the hog
// line or slide out the back are removed; guards in front of the house are
// protected for the first four throws of an end (the free-guard rule).
// The computer does not throw on rails: it simulates dozens of candidate
// deliveries with the same physics the player faces and picks the one whose
// resting position scores best, blurred by an error that shrinks on the
// harder levels. Everything is drawn on one canvas; sound is synthesised.

const W = 1280, H = 720;
const SHEET = { x0: 64, x1: 1216, y0: 104, y1: 616 };
const HOUSE = { x: 1020, y: 360, r: 132 };
const HOG_X = 756, BACK_X = 1152, HACK_X = 196;
const STONE_R = 21;
const FRICTION = 54;            // px/s^2 of ice drag on a plain stone
const SWEEP_FRICTION = 0.52;    // drag multiplier while sweeping
const RESTITUTION = 0.92;       // stone-on-stone bounciness
const ENDS = 4, STONES_PER_END = 4;
const YOU = 0, CPU = 1;
const TEAM = [
  { name: 'YOU', dark: '#0f766e', light: '#2dd4bf', ring: '#99f6e4' },
  { name: 'CPU', dark: '#b45309', light: '#f59e0b', ring: '#fde68a' },
];
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const params = new URLSearchParams(location.search);
const shotName = params.get('shot');
const seedParam = Number.parseInt(params.get('seed') ?? '', 10);

// --- small seeded rng (mulberry32) so ?seed= and the shot scenes repeat ---
function mulberry(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rng = mulberry(Number.isInteger(seedParam) ? seedParam : (Math.random() * 2 ** 31) | 0);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
const lerp = (a, b, t) => a + (b - a) * t;

// Ice speckle, generated once: the sheet should look pebbled, not flat.
const speckle = [];
{
  const r = mulberry(20261228);
  for (let i = 0; i < 2600; i++) {
    speckle.push({
      x: SHEET.x0 + r() * (SHEET.x1 - SHEET.x0),
      y: SHEET.y0 + r() * (SHEET.y1 - SHEET.y0),
      r: 0.6 + r() * 1.7, a: 0.05 + r() * 0.16,
    });
  }
}

// --- match state -----------------------------------------------------------
const game = {
  screen: 'title',          // title | play | endSummary | matchOver
  paused: false,
  help: false,
  difficulty: 1,            // 0 club, 1 league, 2 championship
  end: 1,
  hammer: YOU,
  scores: [0, 0],
  endScores: [],            // per end: [you, cpu]
  stones: [],
  thrown: 0,                // throws taken this end (0..8)
  turn: YOU,
  phase: 'aim',             // aim | moving | aiThink | settling
  aimAngle: 0,              // radians from straight down-sheet
  power: 300,               // release speed px/s
  spin: 0.55,               // -1..1, sign = curl direction
  sweeping: false,
  stamina: 1,
  activeStone: null,
  snapshot: null,           // positions before the throw (free-guard rule)
  message: '',
  messageT: 0,
  aiTimer: 0,
  aiPlan: null,
  lastEndText: '',
  stats: { takeouts: 0, draws: 0, hogged: 0 },
  muted: false,
  time: 0,
};
const mouse = { x: HOUSE.x, y: HOUSE.y, down: false, seen: false };
const keys = new Set();
let particles = [];
let brushTrail = [];        // {x,y,a} fading sweep marks, drawn under stones

function say(text) {
  game.message = text;
  game.messageT = 3.2;
  statusEl.textContent = text;
}

function newStone(team, x, y) {
  return {
    team, x, y, vx: 0, vy: 0, spin: 0, angle: rng() * Math.PI * 2,
    active: true, thrownStone: false, trail: [],
  };
}

function startEnd() {
  game.stones = [];
  game.thrown = 0;
  game.phase = 'aim';
  game.activeStone = null;
  game.snapshot = null;
  brushTrail = [];
  particles = [];
  // The team without the hammer throws first.
  game.turn = game.hammer === YOU ? CPU : YOU;
  game.stamina = 1;
  resetAim();
  if (game.turn === CPU) planAiThrow();
}

function startMatch() {
  game.end = 1;
  game.scores = [0, 0];
  game.endScores = [];
  game.hammer = YOU;
  game.stats = { takeouts: 0, draws: 0, hogged: 0 };
  game.screen = 'play';
  game.paused = false;
  startEnd();
  say('End 1 — you hold the hammer. CPU throws first.');
}

function resetAim() {
  game.aimAngle = 0;
  game.power = 302;
  game.spin = 0.55;
  game.sweeping = false;
}

function stonesLeft(team) {
  // Throws alternate; count how many of this team's stones are still to come.
  let thrownByTeam = 0;
  for (let i = 0; i < game.thrown; i++) {
    const first = game.hammer === YOU ? CPU : YOU;
    if ((i % 2 === 0 ? first : 1 - first) === team) thrownByTeam++;
  }
  return STONES_PER_END - thrownByTeam;
}

function inHouse(s) {
  return dist(s.x, s.y, HOUSE.x, HOUSE.y) <= HOUSE.r + STONE_R;
}
function inFreeGuardZone(s) {
  return s.x > HOG_X && s.x < HOUSE.x && !inHouse(s);
}

// Who is counting right now, and for how many? Used for the live readout.
function counting() {
  const live = game.stones.filter((s) => s.active && inHouse(s));
  if (!live.length) return { team: -1, count: 0, best: Infinity };
  live.sort((a, b) => dist(a.x, a.y, HOUSE.x, HOUSE.y) - dist(b.x, b.y, HOUSE.x, HOUSE.y));
  const team = live[0].team;
  const bestOther = live.find((s) => s.team !== team);
  const limit = bestOther ? dist(bestOther.x, bestOther.y, HOUSE.x, HOUSE.y) : Infinity;
  const count = live.filter(
    (s) => s.team === team && dist(s.x, s.y, HOUSE.x, HOUSE.y) < limit,
  ).length;
  return { team, count, best: dist(live[0].x, live[0].y, HOUSE.x, HOUSE.y) };
}

// --- physics ---------------------------------------------------------------
// One stone step, shared by the live game, the aim preview and the CPU's
// candidate search, so what you preview is what you get.
function stepStone(s, dt, sweeping) {
  const speed = Math.hypot(s.vx, s.vy);
  if (speed <= 0) return;
  const drag = FRICTION * (sweeping ? SWEEP_FRICTION : 1);
  // Curl: lateral acceleration across the direction of travel. It bites
  // harder as the stone slows, which is why late sweeping straightens it.
  const curl = clamp((s.spin * 1150) / Math.max(speed, 55), -19, 19)
    * (sweeping ? 0.42 : 1);
  const px = -s.vy / speed, py = s.vx / speed;
  s.vx += px * curl * dt;
  s.vy += py * curl * dt;
  const next = Math.max(0, Math.hypot(s.vx, s.vy) - drag * dt);
  const now = Math.hypot(s.vx, s.vy) || 1;
  s.vx = (s.vx / now) * next;
  s.vy = (s.vy / now) * next;
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  s.angle += s.spin * dt * 1.6;
}

// Equal-mass elastic collisions with a little energy loss, plus side walls.
// Returns the hardest impact speed, for the clack sound and ice spray.
function collide(stones) {
  let hardest = 0;
  for (const s of stones) {
    if (!s.active) continue;
    if (s.y < SHEET.y0 + STONE_R) { s.y = SHEET.y0 + STONE_R; s.vy = Math.abs(s.vy) * 0.55; }
    if (s.y > SHEET.y1 - STONE_R) { s.y = SHEET.y1 - STONE_R; s.vy = -Math.abs(s.vy) * 0.55; }
  }
  for (let i = 0; i < stones.length; i++) {
    const a = stones[i];
    if (!a.active) continue;
    for (let j = i + 1; j < stones.length; j++) {
      const b = stones[j];
      if (!b.active) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d === 0 || d >= STONE_R * 2) continue;
      const nx = dx / d, ny = dy / d;
      const overlap = STONE_R * 2 - d;
      a.x -= nx * overlap / 2; a.y -= ny * overlap / 2;
      b.x += nx * overlap / 2; b.y += ny * overlap / 2;
      const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
      if (rel <= 0) continue;
      hardest = Math.max(hardest, rel);
      const impulse = (rel * (1 + RESTITUTION)) / 2;
      a.vx -= impulse * nx; a.vy -= impulse * ny;
      b.vx += impulse * nx; b.vy += impulse * ny;
      // A struck stone picks up a whisper of the striker's turn.
      b.spin = clamp(b.spin + a.spin * 0.25, -1, 1);
    }
  }
  return hardest;
}

function anyMoving(stones) {
  return stones.some((s) => s.active && Math.hypot(s.vx, s.vy) > 2.5);
}

// Simulate a delivery on clones until everything rests (or 14 s pass).
function simulate(stones, thrown, sweeping) {
  const sim = stones.map((s) => ({ ...s, trail: [] }));
  const mine = { ...thrown, trail: [] };
  sim.push(mine);
  const dt = 1 / 90;
  for (let t = 0; t < 14; t += dt) {
    for (const s of sim) if (s.active) stepStone(s, dt, sweeping && s === mine);
    collide(sim);
    for (const s of sim) {
      if (s.active && (s.x > BACK_X + STONE_R || s.x < SHEET.x0 - 40)) s.active = false;
    }
    if (!anyMoving(sim)) break;
  }
  for (const s of sim) { s.vx = 0; s.vy = 0; }
  return sim;
}

function deliveryStone(team, angle, power, spin) {
  const s = newStone(team, HACK_X + 26, HOUSE.y);
  s.vx = Math.cos(angle) * power;
  s.vy = Math.sin(angle) * power;
  s.spin = spin;
  s.thrownStone = true;
  return s;
}

function throwStone(team, angle, power, spin) {
  game.snapshot = game.stones.map((s) => ({ ...s, trail: s.trail }));
  const s = deliveryStone(team, angle, power, spin);
  game.stones.push(s);
  game.activeStone = s;
  game.thrown++;
  game.phase = 'moving';
  game.sweeping = false;
  playSlide(power);
  return s;
}

// After everything rests: hog/back removals, the free-guard rule, next turn.
function settleThrow() {
  const thrown = game.activeStone;
  game.activeStone = null;
  game.sweeping = false;
  stopSlide();

  // Free-guard rule: during the first four throws, an opponent guard in
  // front of the house may not be removed. If it was, restore the sheet
  // and remove the thrown stone instead.
  if (game.thrown <= 4 && game.snapshot && thrown) {
    const removedGuard = game.snapshot.some((before) => {
      if (before.team === thrown.team || !before.active || !inFreeGuardZone(before)) return false;
      const now = game.stones.find((s) => s !== thrown
        && Math.abs(s.x - before.x) < 1 && Math.abs(s.y - before.y) < 1);
      const stillThere = game.stones.some((s) => s !== thrown && s.active
        && s.team === before.team && dist(s.x, s.y, before.x, before.y) < STONE_R * 2.2
        && s.x > HOG_X && s.x < HOUSE.x + HOUSE.r);
      return !now && !stillThere;
    });
    if (removedGuard) {
      game.stones = game.snapshot.map((s) => ({ ...s }));
      say('Free-guard rule: that guard was protected. Stone removed, sheet restored.');
      advanceTurn();
      return;
    }
  }

  for (const s of game.stones) {
    if (!s.active) continue;
    if (s.x > BACK_X + STONE_R) {
      s.active = false;
      if (s === thrown) say('Through the house and out the back — removed.');
    } else if (s === thrown && s.x - STONE_R < HOG_X) {
      s.active = false;
      game.stats.hogged += thrown.team === YOU ? 1 : 0;
      say(thrown.team === YOU
        ? 'Hogged! The stone never crossed the hog line.'
        : 'CPU hogged that one. Free stone for you.');
    }
  }
  if (thrown && thrown.active && inHouse(thrown) && thrown.team === YOU) game.stats.draws++;
  advanceTurn();
}

function advanceTurn() {
  if (game.thrown >= STONES_PER_END * 2) { finishEnd(); return; }
  game.turn = 1 - game.turn;
  game.phase = 'aim';
  game.stamina = Math.min(1, game.stamina + 0.55);
  resetAim();
  const c = counting();
  if (c.team >= 0) {
    say(`${TEAM[c.team].name} counting ${c.count}. ${game.turn === YOU ? 'Your stone.' : 'CPU to throw…'}`);
  } else {
    say(game.turn === YOU ? 'House is empty. Your stone.' : 'House is empty. CPU to throw…');
  }
  if (game.turn === CPU) planAiThrow();
}

function finishEnd() {
  const c = counting();
  const gained = [0, 0];
  if (c.team >= 0) gained[c.team] = c.count;
  game.scores[0] += gained[0];
  game.scores[1] += gained[1];
  game.endScores.push(gained);
  if (c.team === -1) {
    game.lastEndText = `End ${game.end} blanked — no score. Hammer stays with ${TEAM[game.hammer].name}.`;
  } else {
    game.lastEndText = `${TEAM[c.team].name} score${c.team === YOU ? '' : 's'} ${c.count} in end ${game.end}.`;
    game.hammer = 1 - c.team; // hammer passes to the team that did not score
  }
  playChime(c.team === YOU);
  const lastEnd = game.end >= ENDS;
  if (lastEnd && game.scores[0] !== game.scores[1]) {
    game.screen = 'matchOver';
    say(game.scores[0] > game.scores[1] ? 'You win the match!' : 'CPU takes the match.');
  } else {
    if (lastEnd) game.lastEndText += ' Tied — extra end!';
    game.screen = 'endSummary';
    say(game.lastEndText);
  }
  game.phase = 'settling';
}

function nextEnd() {
  game.end++;
  game.screen = 'play';
  startEnd();
  say(`End ${game.end} of ${ENDS}${game.end > ENDS ? ' (extra)' : ''} — ${TEAM[game.hammer].name} hold${game.hammer === YOU ? '' : 's'} the hammer.`);
}

// --- the computer skip ------------------------------------------------------
// Score a resting sheet from the CPU's point of view: points counting now,
// plus a shaping term so a stone near the button beats one at the edge.
function evaluate(stones) {
  const live = stones.filter((s) => s.active);
  const inH = live.filter(inHouse);
  let value = 0;
  if (inH.length) {
    const sorted = [...inH].sort(
      (a, b) => dist(a.x, a.y, HOUSE.x, HOUSE.y) - dist(b.x, b.y, HOUSE.x, HOUSE.y));
    const bestYou = sorted.find((s) => s.team === YOU);
    const bestCpu = sorted.find((s) => s.team === CPU);
    const limitCpu = bestYou ? dist(bestYou.x, bestYou.y, HOUSE.x, HOUSE.y) : Infinity;
    const limitYou = bestCpu ? dist(bestCpu.x, bestCpu.y, HOUSE.x, HOUSE.y) : Infinity;
    value += 3.2 * sorted.filter((s) => s.team === CPU
      && dist(s.x, s.y, HOUSE.x, HOUSE.y) < limitCpu).length;
    value -= 3.2 * sorted.filter((s) => s.team === YOU
      && dist(s.x, s.y, HOUSE.x, HOUSE.y) < limitYou).length;
  }
  for (const s of live) {
    const d = dist(s.x, s.y, HOUSE.x, HOUSE.y);
    const closeness = Math.max(0, 1 - d / (HOUSE.r * 1.9));
    value += (s.team === CPU ? 1 : -1) * closeness * closeness * 1.15;
    // A guard on the centre line in front of the house has real value.
    if (inFreeGuardZone(s) && Math.abs(s.y - HOUSE.y) < 46) {
      value += s.team === CPU ? 0.34 : -0.34;
    }
    if (s.x <= HOG_X) value += s.team === CPU ? -0.8 : 0.8; // hogged / useless
  }
  return value;
}

function planAiThrow() {
  game.phase = 'aiThink';
  game.aiTimer = 0.85;
  const err = [0.055, 0.028, 0.013][game.difficulty]; // aim blur by level
  const base = game.stones.filter((s) => s.active);
  let best = null;
  // Candidate families: draws at several weights, guards, and takeouts
  // aimed at each of your stones, each with both turns of curl.
  const candidates = [];
  for (const spin of [-0.8, -0.45, 0.45, 0.8]) {
    for (const power of [268, 288, 302, 316, 334]) {
      for (const dy of [-64, -28, 0, 28, 64]) {
        candidates.push({ angle: Math.atan2(dy, HOUSE.x - HACK_X), power, spin });
      }
    }
    for (const power of [238, 256]) { // guards
      for (const dy of [-30, 0, 30]) {
        candidates.push({ angle: Math.atan2(dy, HOUSE.x - HACK_X), power, spin });
      }
    }
  }
  for (const target of base.filter((s) => s.team === YOU && s.x > HOG_X)) {
    for (const spin of [-0.35, 0.35]) {
      for (const power of [392, 452, 520]) {
        candidates.push({
          angle: Math.atan2(target.y - HOUSE.y, target.x - HACK_X - 26),
          power, spin,
        });
      }
    }
  }
  for (const c of candidates) {
    const sim = simulate(base, deliveryStone(CPU, c.angle, c.power, c.spin), false);
    const mine = sim[sim.length - 1];
    let value = evaluate(sim);
    if (!mine.active || mine.x - STONE_R < HOG_X) value -= 2.4;
    if (!best || value > best.value) best = { ...c, value };
  }
  // Blur the chosen delivery; harder levels blur less.
  best.angle += (rng() * 2 - 1) * err * 0.16;
  best.power *= 1 + (rng() * 2 - 1) * err;
  best.spin = clamp(best.spin + (rng() * 2 - 1) * err * 2, -1, 1);
  game.aiPlan = best;
}

// --- synthesised sound ------------------------------------------------------
let audio = null, slideNodes = null;
function ensureAudio() {
  if (audio || game.muted) return;
  try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; }
}
function noiseBuffer(seconds) {
  const buf = audio.createBuffer(1, audio.sampleRate * seconds, audio.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}
function playSlide(power) {
  ensureAudio();
  if (!audio) return;
  stopSlide();
  const src = audio.createBufferSource();
  src.buffer = noiseBuffer(2);
  src.loop = true;
  const filter = audio.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 420 + power * 0.7;
  const gain = audio.createGain();
  gain.gain.value = 0.035;
  src.connect(filter).connect(gain).connect(audio.destination);
  src.start();
  slideNodes = { src, gain };
}
function stopSlide() {
  if (!slideNodes) return;
  try {
    slideNodes.gain.gain.linearRampToValueAtTime(0, audio.currentTime + 0.18);
    slideNodes.src.stop(audio.currentTime + 0.2);
  } catch { /* already stopped */ }
  slideNodes = null;
}
function playClack(strength) {
  ensureAudio();
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = 'triangle';
  osc.frequency.value = 1900 + Math.random() * 500;
  gain.gain.setValueAtTime(clamp(strength / 900, 0.02, 0.22), audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.09);
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.1);
}
function playBrush() {
  ensureAudio();
  if (!audio) return;
  const src = audio.createBufferSource();
  src.buffer = noiseBuffer(0.16);
  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 2600;
  const gain = audio.createGain();
  gain.gain.value = 0.05;
  src.connect(filter).connect(gain).connect(audio.destination);
  src.start();
}
function playChime(good) {
  ensureAudio();
  if (!audio) return;
  [good ? 659 : 392, good ? 880 : 330].forEach((freq, i) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t = audio.currentTime + i * 0.16;
    gain.gain.setValueAtTime(0.09, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.55);
  });
}

// --- update -----------------------------------------------------------------
function update(dt) {
  game.time += dt;
  if (game.messageT > 0) game.messageT -= dt;
  for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt; }
  particles = particles.filter((p) => p.life > 0);
  for (const b of brushTrail) b.a -= dt * 0.16;
  brushTrail = brushTrail.filter((b) => b.a > 0);
  if (game.screen !== 'play' || game.paused) return;

  if (game.phase === 'aiThink') {
    game.aiTimer -= dt;
    if (game.aiTimer <= 0 && game.aiPlan) {
      const p = game.aiPlan;
      game.aiPlan = null;
      throwStone(CPU, p.angle, p.power, p.spin);
      say(p.power > 380 ? 'CPU calls the takeout!' : 'CPU delivers…');
    }
    return;
  }

  if (game.phase === 'aim' && game.turn === YOU) {
    if (mouse.seen) {
      const targetAngle = Math.atan2(mouse.y - HOUSE.y, Math.max(60, mouse.x - HACK_X - 26));
      game.aimAngle = clamp(targetAngle, -0.34, 0.34);
    }
    if (keys.has('ArrowUp') || keys.has('KeyW')) game.power = clamp(game.power + 150 * dt, 190, 640);
    if (keys.has('ArrowDown') || keys.has('KeyS')) game.power = clamp(game.power - 150 * dt, 190, 640);
    if (keys.has('ArrowLeft') || keys.has('KeyA')) game.aimAngle = clamp(game.aimAngle - 0.35 * dt, -0.34, 0.34);
    if (keys.has('ArrowRight') || keys.has('KeyD')) game.aimAngle = clamp(game.aimAngle + 0.35 * dt, -0.34, 0.34);
    if (keys.has('KeyQ')) game.spin = clamp(game.spin - 1.6 * dt, -1, 1);
    if (keys.has('KeyE')) game.spin = clamp(game.spin + 1.6 * dt, -1, 1);
  }

  if (game.phase === 'moving') {
    const stone = game.activeStone;
    const wantSweep = (mouse.down || keys.has('Space') || keys.has('KeyB'))
      && stone && stone.team === YOU && Math.hypot(stone.vx, stone.vy) > 26;
    game.sweeping = Boolean(wantSweep && game.stamina > 0);
    if (game.sweeping) {
      game.stamina = Math.max(0, game.stamina - dt * 0.34);
      if (Math.random() < 0.5) playBrush();
      brushTrail.push({
        x: stone.x + stone.vx * 0.09 + (Math.random() - 0.5) * 26,
        y: stone.y + stone.vy * 0.09 + (Math.random() - 0.5) * 30,
        a: 0.55,
      });
      if (brushTrail.length > 220) brushTrail.shift();
    } else {
      game.stamina = Math.min(1, game.stamina + dt * 0.1);
    }
    // Sub-step so fast takeouts cannot tunnel through a stone.
    const steps = 3, sdt = dt / steps;
    for (let i = 0; i < steps; i++) {
      for (const s of game.stones) {
        if (s.active) stepStone(s, sdt, game.sweeping && s === stone);
      }
      const hit = collide(game.stones);
      if (hit > 42) {
        playClack(hit);
        if (stone && hit > 150 && stone.team === YOU) game.stats.takeouts++;
        spawnSpray(stone, hit);
      }
      for (const s of game.stones) {
        if (s.active && s.x > BACK_X + STONE_R + 30) s.active = false;
      }
    }
    if (stone && stone.active) {
      stone.trail.push({ x: stone.x, y: stone.y });
      if (stone.trail.length > 90) stone.trail.shift();
    }
    if (!anyMoving(game.stones)) {
      for (const s of game.stones) { s.vx = 0; s.vy = 0; }
      settleThrow();
    }
  }
}

function spawnSpray(stone, hit) {
  if (!stone) return;
  const n = clamp(Math.round(hit / 26), 4, 18);
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2, v = 30 + rng() * 130;
    particles.push({
      x: stone.x, y: stone.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      life: 0.35 + rng() * 0.4, r: 1 + rng() * 2.4,
    });
  }
}

// Aim preview: the same integrator, dots until rest or first contact.
function previewPoints() {
  const s = deliveryStone(YOU, game.aimAngle, game.power, game.spin);
  const others = game.stones.filter((o) => o.active);
  const points = [];
  const dt = 1 / 60;
  for (let t = 0; t < 13; t += dt) {
    stepStone(s, dt, false);
    if (t % 0.14 < dt) points.push({ x: s.x, y: s.y });
    if (others.some((o) => dist(s.x, s.y, o.x, o.y) < STONE_R * 2)) {
      points.push({ x: s.x, y: s.y, hit: true });
      break;
    }
    if (Math.hypot(s.vx, s.vy) <= 0 || s.x > BACK_X) break;
  }
  return { points, rest: { x: s.x, y: s.y } };
}

function weightLabel(power) {
  if (power < 262) return 'Guard weight';
  if (power < 292) return 'Draw weight — front house';
  if (power < 322) return 'Draw weight — button';
  if (power < 356) return 'Draw weight — back house';
  if (power < 430) return 'Hit and roll';
  return 'Takeout weight';
}

// --- rendering --------------------------------------------------------------
const view = { scale: 1, x: 0, y: 0 };
function resize() {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * ratio);
  canvas.height = Math.round(window.innerHeight * ratio);
  view.scale = Math.min(canvas.width / W, canvas.height / H);
  view.x = (canvas.width - W * view.scale) / 2;
  view.y = (canvas.height - H * view.scale) / 2;
}
window.addEventListener('resize', resize);
resize();

function text(str, x, y, size, color, align = 'left', weight = 600) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawSheet() {
  // Arena surround and boards.
  ctx.fillStyle = '#0b1622';
  ctx.fillRect(0, 0, W, H);
  const board = ctx.createLinearGradient(0, SHEET.y0 - 26, 0, SHEET.y1 + 26);
  board.addColorStop(0, '#17334d');
  board.addColorStop(1, '#10253a');
  ctx.fillStyle = board;
  roundRect(SHEET.x0 - 22, SHEET.y0 - 22, SHEET.x1 - SHEET.x0 + 44, SHEET.y1 - SHEET.y0 + 44, 18);
  ctx.fill();
  // Ice with a soft lengthwise sheen.
  const ice = ctx.createLinearGradient(SHEET.x0, 0, SHEET.x1, 0);
  ice.addColorStop(0, '#dceef7');
  ice.addColorStop(0.55, '#eef7fc');
  ice.addColorStop(1, '#d7e9f4');
  ctx.fillStyle = ice;
  roundRect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0, 10);
  ctx.fill();
  ctx.save();
  roundRect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0, 10);
  ctx.clip();
  ctx.fillStyle = '#ffffff';
  for (const s of speckle) {
    ctx.globalAlpha = s.a;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Faint club logo frozen into the ice at the delivery end.
  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.strokeStyle = '#2563eb';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(430, HOUSE.y, 92, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = '#dc2626';
  ctx.beginPath();
  ctx.arc(430, HOUSE.y, 56, 0, Math.PI * 2);
  ctx.stroke();
  text('BUTTON', 430, HOUSE.y - 14, 27, '#1e3a8a', 'center', 800);
  text('& BRUSH', 430, HOUSE.y + 18, 27, '#1e3a8a', 'center', 800);
  ctx.restore();
  // Brush trail: polished streaks where the sweepers have been.
  for (const b of brushTrail) {
    ctx.globalAlpha = b.a * 0.85;
    ctx.fillStyle = '#b9d9ea';
    ctx.beginPath();
    ctx.ellipse(b.x, b.y, 30, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = b.a * 0.5;
    ctx.strokeStyle = '#7fb3cc';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  drawHouseAndLines();
  ctx.restore();
}

function drawHouseAndLines() {
  const rings = [
    [HOUSE.r, '#2563eb'], [HOUSE.r * 0.72, '#f8fafc'],
    [HOUSE.r * 0.44, '#dc2626'], [HOUSE.r * 0.17, '#f8fafc'],
  ];
  for (const [r, color] of rings) {
    ctx.fillStyle = color;
    ctx.globalAlpha = color === '#f8fafc' ? 0.92 : 0.78;
    ctx.beginPath();
    ctx.arc(HOUSE.x, HOUSE.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = 'rgba(30,64,175,0.55)';
  ctx.lineWidth = 2;
  for (const [r] of rings) {
    ctx.beginPath();
    ctx.arc(HOUSE.x, HOUSE.y, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Button.
  ctx.fillStyle = '#1e3a8a';
  ctx.beginPath();
  ctx.arc(HOUSE.x, HOUSE.y, 5, 0, Math.PI * 2);
  ctx.fill();
  // Lines: centre, tee, hog, back, hack.
  ctx.strokeStyle = 'rgba(71,105,135,0.65)';
  ctx.lineWidth = 2;
  line(SHEET.x0 + 8, HOUSE.y, SHEET.x1 - 8, HOUSE.y);
  line(HOUSE.x, SHEET.y0 + 6, HOUSE.x, SHEET.y1 - 6);
  ctx.strokeStyle = 'rgba(220,38,38,0.8)';
  ctx.lineWidth = 5;
  line(HOG_X, SHEET.y0 + 4, HOG_X, SHEET.y1 - 4);
  line(BACK_X, SHEET.y0 + 4, BACK_X, SHEET.y1 - 4);
  ctx.fillStyle = '#334155';
  roundRect(HACK_X - 26, HOUSE.y - 30, 12, 60, 4);
  ctx.fill();
  text('HOG LINE', HOG_X, SHEET.y0 + 18, 13, '#b91c1c', 'center', 700);
  text('BACK LINE', BACK_X, SHEET.y1 - 16, 13, '#b91c1c', 'center', 700);
  text('TEE', HOUSE.x + 22, SHEET.y0 + 18, 13, '#31597c', 'left', 700);
  text('HACK', HACK_X - 20, HOUSE.y + 52, 13, '#31597c', 'center', 700);
  // Free-guard zone tint.
  ctx.fillStyle = 'rgba(37,99,235,0.07)';
  ctx.fillRect(HOG_X, SHEET.y0, HOUSE.x - HOUSE.r - HOG_X, SHEET.y1 - SHEET.y0);
}
function line(x0, y0, x1, y1) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function drawStone(s, ghost = false) {
  const team = TEAM[s.team];
  ctx.save();
  if (ghost) ctx.globalAlpha = 0.85;
  // Shadow, granite body, polished running band, coloured handle.
  ctx.fillStyle = 'rgba(15,40,60,0.28)';
  ctx.beginPath();
  ctx.ellipse(s.x + 4, s.y + 6, STONE_R, STONE_R * 0.92, 0, 0, Math.PI * 2);
  ctx.fill();
  const body = ctx.createRadialGradient(
    s.x - 7, s.y - 8, 3, s.x, s.y, STONE_R + 2);
  body.addColorStop(0, '#f1f5f9');
  body.addColorStop(0.65, '#c3cedb');
  body.addColorStop(1, '#7d8ea3');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(s.x, s.y, STONE_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#5b6b7f';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(s.x, s.y, STONE_R - 4.5, 0, Math.PI * 2);
  ctx.stroke();
  // Handle: a bar across the top, rotating with the stone's turn.
  ctx.translate(s.x, s.y);
  ctx.rotate(s.angle);
  ctx.fillStyle = team.dark;
  roundRect(-13, -4.5, 26, 9, 4.5);
  ctx.fill();
  ctx.fillStyle = team.light;
  roundRect(-13, -4.5, 26, 4, 2);
  ctx.fill();
  ctx.fillStyle = team.ring;
  ctx.beginPath();
  ctx.arc(0, 0, 4.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBrush(x, y, angle, flip) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(1, flip ? -1 : 1);
  // Shaft angled back, brush head on the ice.
  ctx.strokeStyle = '#8a5a2b';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  line(0, 0, -64, -34);
  ctx.fillStyle = '#0f766e';
  roundRect(-7, -17, 14, 34, 5);
  ctx.fill();
  ctx.fillStyle = '#f8fafc';
  for (let i = -14; i <= 14; i += 5) ctx.fillRect(5, i, 5, 2.4);
  ctx.restore();
}

function drawHud() {
  // Top bar: title, end, hammer, score, counting.
  ctx.fillStyle = 'rgba(8,24,40,0.92)';
  roundRect(24, 16, W - 48, 64, 14);
  ctx.fill();
  text('BUTTON & BRUSH', 44, 48, 25, '#f0f9ff', 'left', 800);
  const endLabel = game.end > ENDS ? `EXTRA END` : `END ${game.end} / ${ENDS}`;
  text(endLabel, 330, 48, 19, '#bae6fd', 'left', 700);
  // Hammer marker.
  text('🔨', 486, 48, 21, '#fde68a', 'center');
  text(`${TEAM[game.hammer].name} hammer`, 502, 48, 17, '#e2e8f0', 'left', 600);
  // Scoreboard with per-end columns.
  const sx = 700;
  text('YOU', sx, 34, 15, TEAM[YOU].light, 'center', 800);
  text('CPU', sx, 62, 15, TEAM[CPU].light, 'center', 800);
  for (let e = 0; e < Math.max(ENDS, game.endScores.length); e++) {
    const x = sx + 52 + e * 42;
    text(String(e + 1), x, 20, 12, '#7dd3fc', 'center', 700);
    const row = game.endScores[e];
    text(row ? String(row[0]) : '·', x, 34, 16, '#f8fafc', 'center', 700);
    text(row ? String(row[1]) : '·', x, 62, 16, '#f8fafc', 'center', 700);
  }
  const totalX = sx + 52 + Math.max(ENDS, game.endScores.length) * 42 + 16;
  text(String(game.scores[0]), totalX, 34, 24, '#ffffff', 'center', 800);
  text(String(game.scores[1]), totalX, 62, 24, '#ffffff', 'center', 800);
  const c = counting();
  if (c.team >= 0 && game.screen === 'play') {
    text(`${TEAM[c.team].name} counting ${c.count}`,
      totalX + 96, 48, 17, TEAM[c.team].light, 'left', 700);
  }
  // Stones remaining, as little handles under the sheet.
  for (const team of [YOU, CPU]) {
    const y = SHEET.y1 + 40 + team * 34;
    text(TEAM[team].name, 44, y, 15, TEAM[team].light, 'left', 800);
    for (let i = 0; i < STONES_PER_END; i++) {
      const x = 104 + i * 34;
      ctx.globalAlpha = i < stonesLeft(team) ? 1 : 0.18;
      ctx.fillStyle = TEAM[team].dark;
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = TEAM[team].light;
      roundRect(x - 8, y - 3, 16, 6, 3);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
  // Message line.
  if (game.message && game.messageT > 0) {
    ctx.globalAlpha = clamp(game.messageT, 0, 1);
    text(game.message, W / 2, SHEET.y1 + 42, 20, '#f0f9ff', 'center', 700);
    ctx.globalAlpha = 1;
  }
}

function drawAim() {
  const start = { x: HACK_X + 26, y: HOUSE.y };
  drawStone({ ...newStone(YOU, start.x, start.y), angle: game.spin * 0.8 }, true);
  const { points, rest } = previewPoints();
  points.forEach((p, i) => {
    ctx.fillStyle = p.hit ? '#dc2626' : 'rgba(15,118,110,0.75)';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.hit ? 7 : 3.6 - Math.min(1.6, i * 0.05), 0, Math.PI * 2);
    ctx.fill();
  });
  // Resting marker: where this weight stops if nothing is touched.
  ctx.strokeStyle = 'rgba(15,118,110,0.9)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(rest.x, rest.y, STONE_R, 0, Math.PI * 2);
  ctx.stroke();
  text('rest', rest.x, rest.y - STONE_R - 12, 13, '#0f766e', 'center', 700);
  drawMeters();
}

function drawMeters() {
  const x = 44, y = 150, w = 252;
  ctx.fillStyle = 'rgba(8,24,40,0.88)';
  roundRect(x - 14, y - 34, w + 28, 196, 14);
  ctx.fill();
  text('YOUR DELIVERY', x, y - 14, 15, '#7dd3fc', 'left', 800);
  // Weight bar with named zones.
  const t = (game.power - 190) / (640 - 190);
  ctx.fillStyle = '#1e3a52';
  roundRect(x, y + 8, w, 16, 8);
  ctx.fill();
  const grad = ctx.createLinearGradient(x, 0, x + w, 0);
  grad.addColorStop(0, '#2dd4bf');
  grad.addColorStop(0.55, '#facc15');
  grad.addColorStop(1, '#ef4444');
  ctx.fillStyle = grad;
  roundRect(x, y + 8, Math.max(14, w * t), 16, 8);
  ctx.fill();
  text(weightLabel(game.power), x, y + 44, 16, '#f8fafc', 'left', 700);
  // Curl dial: needle from centre, arrows show which way it will bend.
  const cy = y + 82;
  text('CURL', x, cy, 14, '#7dd3fc', 'left', 800);
  ctx.strokeStyle = '#33506e';
  ctx.lineWidth = 3;
  line(x + 62, cy, x + w, cy);
  const nx = x + 62 + ((game.spin + 1) / 2) * (w - 62);
  ctx.fillStyle = '#2dd4bf';
  ctx.beginPath();
  ctx.arc(nx, cy, 8, 0, Math.PI * 2);
  ctx.fill();
  text(game.spin < -0.08 ? '◀ bends up' : game.spin > 0.08 ? 'bends down ▶' : 'straight',
    x, cy + 26, 15, '#e2e8f0', 'left', 600);
  text('Q / E', x + w, cy + 26, 13, '#94a3b8', 'right', 600);
  text('Mouse aims · click / Space throws', x, cy + 52, 14, '#bae6fd', 'left', 600);
}

function drawSweepMeter() {
  const stone = game.activeStone;
  if (!stone || stone.team !== YOU) return;
  const x = W / 2 - 170, y = SHEET.y0 - 2;
  ctx.fillStyle = 'rgba(8,24,40,0.88)';
  roundRect(x - 14, y - 30, 368, 52, 12);
  ctx.fill();
  text(game.sweeping ? 'SWEEPING! straighter + farther' : 'HOLD mouse / Space to sweep',
    W / 2, y - 12, 16, game.sweeping ? '#5eead4' : '#e2e8f0', 'center', 800);
  ctx.fillStyle = '#1e3a52';
  roundRect(x, y + 2, 340, 10, 5);
  ctx.fill();
  ctx.fillStyle = game.stamina > 0.25 ? '#2dd4bf' : '#ef4444';
  roundRect(x, y + 2, 340 * game.stamina, 10, 5);
  ctx.fill();
}

function panel(title, lines, prompt) {
  ctx.fillStyle = 'rgba(4,18,32,0.72)';
  ctx.fillRect(0, 0, W, H);
  const w = 760, h = 150 + lines.length * 34;
  const x = (W - w) / 2, y = (H - h) / 2;
  ctx.fillStyle = 'rgba(10,32,52,0.97)';
  roundRect(x, y, w, h, 22);
  ctx.fill();
  ctx.strokeStyle = '#2dd4bf';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  text(title, W / 2, y + 56, 44, '#f0f9ff', 'center', 800);
  lines.forEach((ln, i) => {
    text(ln, W / 2, y + 112 + i * 34, 19, ln.startsWith('—') ? '#7dd3fc' : '#dbeafe', 'center', 600);
  });
  if (prompt) {
    const pulse = 0.72 + Math.sin(game.time * 4) * 0.28;
    ctx.globalAlpha = pulse;
    text(prompt, W / 2, y + h - 36, 21, '#5eead4', 'center', 800);
    ctx.globalAlpha = 1;
  }
}

function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0b1622';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(view.scale, 0, 0, view.scale, view.x, view.y);
  drawSheet();
  // Trails of the stone in motion.
  for (const s of game.stones) {
    if (!s.active || s.trail.length < 2) continue;
    ctx.strokeStyle = TEAM[s.team].dark;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(s.trail[0].x, s.trail[0].y);
    for (const p of s.trail) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  for (const s of game.stones) if (s.active) drawStone(s);
  // Sweepers flank the moving stone, brushes working.
  const stone = game.activeStone;
  if (stone && stone.active && Math.hypot(stone.vx, stone.vy) > 8) {
    const ang = Math.atan2(stone.vy, stone.vx);
    const wiggle = game.sweeping ? Math.sin(game.time * 26) * 9 : Math.sin(game.time * 3) * 2;
    const fx = stone.x + Math.cos(ang) * 34, fy = stone.y + Math.sin(ang) * 34;
    drawBrush(fx - Math.sin(ang) * 30, fy + Math.cos(ang) * 30 + wiggle, ang, false);
    drawBrush(fx + Math.sin(ang) * 30, fy - Math.cos(ang) * 30 - wiggle, ang, true);
  }
  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life * 1.6, 0, 1);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (game.screen === 'play' && game.phase === 'aim' && game.turn === YOU) drawAim();
  if (game.screen === 'play' && game.phase === 'aiThink') {
    drawStone({ ...newStone(CPU, HACK_X + 26, HOUSE.y), angle: 0.6 }, true);
    text('CPU is reading the ice…', HACK_X + 26, HOUSE.y - 56, 18, '#92400e', 'center', 800);
  }
  if (game.screen === 'play' && game.phase === 'moving') drawSweepMeter();
  drawHud();
  text('H help · P pause · M sound · R restart', W - 40, H - 22, 14, '#7d93ab', 'right', 600);

  if (game.screen === 'title') {
    panel('🥌 BUTTON & BRUSH', [
      'A four-end curling match against the computer skip.',
      'Mouse aims · wheel / W S sets weight · Q E sets the curl',
      'Click or Space throws — then HOLD to sweep the stone home.',
      'Closest stone to the button scores; guards are protected early.',
      `— Level: ${['Club', 'League', 'Championship'][game.difficulty]}  (1 / 2 / 3 to change) —`,
    ], 'Click or press Space to play');
  } else if (game.screen === 'endSummary') {
    panel(`END ${game.end} COMPLETE`, [
      game.lastEndText,
      `Match score — YOU ${game.scores[0]} · CPU ${game.scores[1]}`,
      `${TEAM[game.hammer].name} hold${game.hammer === YOU ? '' : 's'} the hammer next end.`,
    ], 'Click or press Space for the next end');
  } else if (game.screen === 'matchOver') {
    panel(game.scores[0] > game.scores[1] ? '🏆 YOU WIN!' : 'CPU WINS', [
      `Final score — YOU ${game.scores[0]} · CPU ${game.scores[1]}`,
      `Stones in the house: ${game.stats.draws} · big hits: ${game.stats.takeouts} · hogged: ${game.stats.hogged}`,
      game.scores[0] > game.scores[1]
        ? 'The button was yours. Championship form.'
        : 'The amber skip read the ice better today.',
    ], 'Click or press Space to play again');
  }
  if (game.paused && game.screen === 'play') {
    panel('PAUSED', ['The ice waits for no one — except now.'], 'P or click to resume');
  }
  if (game.help) {
    panel('HOW TO PLAY', [
      'Aim: mouse (or A/D). The dotted line is the true curl path.',
      'Weight: wheel or W/S. The ring marks where the stone stops.',
      'Curl: Q/E. More turn bends the stone late, as it slows.',
      'Throw: click / Space. Sweep: HOLD mouse / Space / B.',
      'Sweeping = farther + straighter, but stamina runs out.',
      'Short of the hog line or out the back: stone removed.',
      'First four throws: guards in front cannot be taken out.',
      'Only the closest team scores, one per stone inside theirs.',
    ], 'H to close');
  }
}

// --- input ------------------------------------------------------------------
function toGame(event) {
  const rect = canvas.getBoundingClientRect();
  const px = (event.clientX - rect.left) * (canvas.width / rect.width);
  const py = (event.clientY - rect.top) * (canvas.height / rect.height);
  return { x: (px - view.x) / view.scale, y: (py - view.y) / view.scale };
}
function confirm() {
  ensureAudio();
  if (game.help) { game.help = false; return; }
  if (game.paused) { game.paused = false; return; }
  if (game.screen === 'title' || game.screen === 'matchOver') startMatch();
  else if (game.screen === 'endSummary') nextEnd();
  else if (game.screen === 'play' && game.phase === 'aim' && game.turn === YOU) {
    throwStone(YOU, game.aimAngle, game.power, game.spin);
    say(`${weightLabel(game.power)} — sweep it home!`);
  }
}
canvas.addEventListener('pointermove', (e) => {
  const p = toGame(e);
  mouse.x = p.x; mouse.y = p.y; mouse.seen = true;
});
canvas.addEventListener('pointerdown', (e) => {
  const p = toGame(e);
  mouse.x = p.x; mouse.y = p.y; mouse.seen = true; mouse.down = true;
  // A click during your stone's slide is sweeping, not a new throw.
  if (!(game.screen === 'play' && game.phase === 'moving')) confirm();
});
window.addEventListener('pointerup', () => { mouse.down = false; });
window.addEventListener('blur', () => { mouse.down = false; keys.clear(); });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (game.screen === 'play' && game.phase === 'aim' && game.turn === YOU) {
    game.power = clamp(game.power - Math.sign(e.deltaY) * 7, 190, 640);
  }
}, { passive: false });
window.addEventListener('keydown', (e) => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'Space' || e.code === 'Enter') {
    if (!(game.screen === 'play' && game.phase === 'moving')) confirm();
  }
  if (e.code === 'KeyP' || e.code === 'Escape') {
    if (game.screen === 'play') game.paused = !game.paused;
  }
  if (e.code === 'KeyH') game.help = !game.help;
  if (e.code === 'KeyM') {
    game.muted = !game.muted;
    if (game.muted) stopSlide();
    say(game.muted ? 'Sound off.' : 'Sound on.');
  }
  if (e.code === 'KeyR') startMatch();
  if (game.screen === 'title' && ['Digit1', 'Digit2', 'Digit3'].includes(e.code)) {
    game.difficulty = Number(e.code.slice(-1)) - 1;
    say(`Level: ${['Club', 'League', 'Championship'][game.difficulty]}`);
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

// --- screenshot scenes (?shot=start|play|end&seed=N) ------------------------
// Real game states, staged deterministically: a mid-end aim, a stone being
// swept with its brush trail, and a scored end. All show the sheet from
// above, the house, both teams' stones, hammer, end and score.
function stageShot(name) {
  rng = mulberry(Number.isInteger(seedParam) ? seedParam : 1);
  game.screen = 'play';
  game.difficulty = 1;
  game.scores = [2, 1];
  game.endScores = [[1, 0], [1, 1]];
  game.end = 3;
  game.hammer = YOU;
  const place = (team, x, y, angle = 0.7) => {
    const s = newStone(team, x, y);
    s.angle = angle;
    game.stones.push(s);
    return s;
  };
  if (name === 'start') {
    // End 3, your delivery: amber sits on the button, your guard is up,
    // the dotted curl path and weight/curl meters are on screen.
    place(CPU, HOUSE.x + 44, HOUSE.y + 32, 1.9);
    place(YOU, HOUSE.x + 70, HOUSE.y - 60, 0.4);
    place(CPU, HOUSE.x + 104, HOUSE.y - 18, 2.6);
    place(YOU, 838, HOUSE.y - 18, 1.1);          // centre guard
    place(CPU, 890, HOUSE.y + 110, 0.2);
    game.thrown = 5;
    game.turn = YOU;
    game.phase = 'aim';
    game.aimAngle = 0.09;
    game.power = 296;
    game.spin = -0.45;
    say('End 3 — CPU counting 1. Draw around your guard to the button.');
  } else if (name === 'play') {
    // Your stone sliding through the free-guard zone, sweepers working,
    // brush trail polished into the ice behind it.
    place(CPU, HOUSE.x - 20, HOUSE.y - 16, 1.4);
    place(YOU, HOUSE.x + 64, HOUSE.y + 40, 0.9);
    place(CPU, 852, HOUSE.y + 58, 2.2);
    place(YOU, HOUSE.x - 96, HOUSE.y + 88, 0.1);
    const moving = place(YOU, 742, HOUSE.y - 34, 2.4);
    moving.vx = 168; moving.vy = 21; moving.spin = 0.72;
    moving.thrownStone = true;
    for (let i = 0; i < 26; i++) {
      moving.trail.push({ x: 742 - i * 13, y: HOUSE.y - 34 - i * 1.7 });
      brushTrail.push({
        x: 756 - i * 15 + (rng() - 0.5) * 18,
        y: HOUSE.y - 30 - i * 1.7 + (rng() - 0.5) * 34,
        a: 0.55 - i * 0.014,
      });
    }
    game.activeStone = moving;
    game.thrown = 6;
    game.turn = YOU;
    game.phase = 'moving';
    game.sweeping = true;
    game.stamina = 0.68;
    say('Sweeping! Holding the line around the guard…');
  } else {
    // End 4 scored: two teal stones inside amber's best.
    game.end = 4;
    game.scores = [4, 2];
    game.endScores = [[1, 0], [1, 1], [0, 1], [2, 0]];
    game.hammer = CPU;
    place(YOU, HOUSE.x - 8, HOUSE.y + 6, 1.2);
    place(YOU, HOUSE.x + 44, HOUSE.y - 38, 2.8);
    place(CPU, HOUSE.x - 74, HOUSE.y + 52, 0.5);
    place(CPU, HOUSE.x + 92, HOUSE.y + 20, 1.7);
    place(YOU, 846, HOUSE.y - 24, 0.3);
    place(CPU, 918, HOUSE.y - 104, 2.1);
    game.thrown = 8;
    game.turn = CPU;
    game.phase = 'settling';
    game.screen = 'matchOver';
    game.stats = { takeouts: 3, draws: 6, hogged: 0 };
    game.lastEndText = 'YOU score 2 in end 4 — shot stone on the button!';
    say(game.lastEndText);
  }
  game.messageT = 99; // keep the caption up for the capture
}

// --- boot -------------------------------------------------------------------
if (shotName) {
  stageShot(shotName);
  draw(); // paint once synchronously so a capture never sees a blank sheet
  let painted = 0;
  const paint = () => {
    draw();
    if (++painted < 2) requestAnimationFrame(paint);
    else window.__shotReady = true;
  };
  requestAnimationFrame(paint);
} else {
  let last = performance.now();
  let accumulator = 0;
  const frame = (now) => {
    const elapsed = Math.min(0.25, (now - last) / 1000);
    last = now;
    accumulator += elapsed;
    const step = 1 / 120;
    while (accumulator >= step) {
      update(step);
      accumulator -= step;
    }
    draw();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
