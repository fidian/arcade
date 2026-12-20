// Swipe-to-slice. Fruit is tossed up over a picnic table in seeded waves and falls back
// under gravity. Swipe through it (the "trace" input) to cut it in half; several in one
// swipe score a combo bonus. A fruit that falls back down unsliced costs one of three
// lives; cutting a bomb ends the game at once. A frost fruit slows time for a few
// seconds and a coconut takes several cuts. Waves grow denser and faster.
// Keyboard: arrows steer a blade cursor, Space / Enter makes it cut for a moment.
// Everything is deterministic from the seed and the input (fixed 120 Hz physics step).
import { AVATAR_COLORS, avatarAccent, drawAvatar, type Avatar } from "../../avatar";
import { text } from "../../draw";
import { Rng } from "../../rng";
import type { Dir, Input, SoloGame, SoundTable } from "../../types";

// ------------------------------------------------------------------ tuning (px, ms)

export const STEP_MS = 1000 / 120;
export const GRAV = 1100; // px/s², wave 1
export const LIVES = 3;
export const MAX_FRUIT = 16;
export const MAX_CUTS = 8;
export const CUT_MS = 1000; // how long a sliced fruit's halves and juice are shown
export const TRAIL_MS = 150;
export const TRAIL_N = 8;
export const FROST_MS = 4000;
export const FROST_SCALE = 0.45;
export const NUT_HP = 4;
export const NUT_HIT_GAP = 110; // ms between two hits on the same coconut
export const COMBO_MIN = 3;
export const COMBO_GAP = 350; // a combo closes this long after its last cut
export const KB_SPEED = 1300; // blade cursor px/s
export const KB_BLADE_MS = 550;
export const TAP_GUARD = 400; // an `act` this soon after a trace is a screen tap, not a key
export const WAVE_GAP = 700;
export const LAUNCH_Y = 1080;
const POP_MS = 900;
const MISS_MS = 800;
const MIN_SEG = 3;
const TRAIL_SPACING = 10;

/** Kinds. 9 is only used for cuts: shell chips knocked off a coconut. */
export const F = { Orange: 0, Apple: 1, Lime: 2, Lemon: 3, Plum: 4, Kiwi: 5, Frost: 6, Nut: 7, Bomb: 8, Chip: 9 } as const;
export const RADIUS = [46, 48, 40, 44, 42, 40, 46, 60, 46, 60];
export const POINTS = [1, 1, 1, 1, 1, 1, 2, 3, 0, 1];

// ------------------------------------------------------------------ state

export interface Fruit {
    k: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    g: number; // gravity for this throw (px/s²)
    rot: number; // radians
    vr: number;
    hp: number;
    hitAt: number;
}

export interface Cut {
    k: number;
    x: number;
    y: number;
    a: number; // blade direction, radians
    vx: number;
    vy: number;
    t: number; // ms since the cut
}

export interface Throw {
    at: number; // ms into the wave (world time)
    k: number;
    x: number;
    tx: number; // where it would land back at launch height
    apex: number;
    spin: number;
}

export interface SliceState {
    seed: number;
    rng: Rng;
    now: number; // ms of real time simulated
    acc: number;
    lives: number;
    score: number;
    sliced: number;
    wave: number;
    waveT: number;
    plan: Throw[];
    gap: number;
    speed: number; // speed factor of the current wave
    fruit: Fruit[];
    cuts: Cut[];
    trail: { x: number; y: number; t: number }[]; // newest first
    down: boolean; // a stroke is in progress
    lx: number;
    ly: number;
    kb: boolean; // keyboard cursor in use
    cx: number;
    cy: number;
    held: Record<Dir, boolean>;
    kbT: number; // ms the keyboard blade stays sharp
    lastTrace: number;
    combo: number;
    comboX: number;
    comboY: number;
    lastHit: number;
    pop: { n: number; x: number; y: number; t: number } | null;
    misses: { x: number; t: number }[];
    frost: number;
    blast: { x: number; y: number } | null;
    over: boolean;
    fx: string[];
}

export interface SliceView {
    f: number[]; // fruit: [kind, x, y, rot deg, hp] * 16
    c: number[]; // cuts: [kind, x, y, angle deg, age ms, vx, vy] * 8
    b: number[]; // blade trail: [x, y] * 8, newest first
    cu: number[]; // keyboard cursor: [] or [x, y, sharp 0/1]
    l: number; // lives
    s: number; // score
    w: number; // wave
    fr: number; // frost ms left
    p: number[]; // combo popup: [] or [count, x, y, age ms]
    m: number[]; // misses: [x, age ms] * 3
    x: number[]; // bomb blast: [] or [x, y]
    o: boolean; // game over
}

// ------------------------------------------------------------------ rules

/** Does the segment (ax,ay)-(bx,by) pass within r of (cx,cy)? */
export function segHit(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, r: number): boolean {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let u = l2 > 0 ? ((cx - ax) * dx + (cy - ay) * dy) / l2 : 0;
    u = Math.max(0, Math.min(1, u));
    const px = ax + dx * u - cx;
    const py = ay + dy * u - cy;
    return px * px + py * py <= r * r;
}

/** Speed factor of wave n (arcs keep their shape but play out faster). */
export function waveSpeed(n: number): number {
    return Math.min(1.5, 1 + (n - 1) * 0.03);
}

/** Plan the next wave from the seeded generator. */
export function makeWave(s: SliceState) {
    const n = ++s.wave;
    const r = s.rng;
    const count = Math.min(10, 1 + Math.ceil(n * 0.7));
    const volley = n >= 3 && r.next() < 0.3;
    const gap = volley ? 70 : Math.max(150, 650 - n * 35);
    const bombP = n < 2 ? 0 : Math.min(0.25, 0.06 + n * 0.015);
    let frost = n >= 3 && r.next() < 0.3;
    let nut = n >= 4 && r.next() < 0.3;
    const plan: Throw[] = [];
    for (let i = 0; i < count; i++) {
        let k: number;
        if (i > 0 && r.next() < bombP) k = F.Bomb;
        else if (frost && r.next() < 0.4) {
            k = F.Frost;
            frost = false;
        } else if (nut && r.next() < 0.4) {
            k = F.Nut;
            nut = false;
        } else k = r.int(6);
        const x = r.range(140, 860);
        const tx = Math.max(120, Math.min(880, x + r.range(-260, 260)));
        const apex = r.range(120, 420);
        const at = i * gap + (volley ? 0 : r.range(0, gap * 0.3));
        plan.push({ at, k, x, tx, apex, spin: r.range(-4, 4) });
    }
    s.plan = plan;
    s.waveT = 0;
    s.speed = waveSpeed(n);
    s.fx.push("toss");
}

/** Put a fruit in the air directly (waves use it; tests and previews too). */
export function addFruit(s: SliceState, k: number, x: number, y: number, vx: number, vy: number, g = GRAV, spin = 0): Fruit {
    const f: Fruit = { k, x, y, vx, vy, g, rot: 0, vr: spin, hp: k === F.Nut ? NUT_HP : 1, hitAt: -1e9 };
    s.fruit.push(f);
    return f;
}

function launch(s: SliceState, t: Throw) {
    const g = GRAV * s.speed * s.speed;
    const vy = -Math.sqrt(2 * g * (LAUNCH_Y - t.apex));
    const T = (2 * -vy) / g;
    addFruit(s, t.k, t.x, LAUNCH_Y, (t.tx - t.x) / T, vy, g, t.spin);
}

function addCut(s: SliceState, k: number, f: Fruit, a: number) {
    s.cuts.push({ k, x: f.x, y: f.y, a, vx: f.vx, vy: f.vy, t: 0 });
    if (s.cuts.length > MAX_CUTS) s.cuts.shift();
}

function addTrail(s: SliceState, x: number, y: number, force = false) {
    const p = s.trail[0];
    if (!force && p && Math.hypot(p.x - x, p.y - y) < TRAIL_SPACING) return;
    s.trail.unshift({ x, y, t: s.now });
    if (s.trail.length > TRAIL_N) s.trail.pop();
}

function finishCombo(s: SliceState) {
    if (s.combo >= COMBO_MIN) {
        s.score += s.combo;
        s.pop = { n: s.combo, x: s.comboX, y: s.comboY, t: 0 };
        s.fx.push("combo");
    }
    s.combo = 0;
}

function endStroke(s: SliceState) {
    s.down = false;
    finishCombo(s);
}

function startStroke(s: SliceState, x: number, y: number) {
    if (s.down) endStroke(s);
    s.down = true;
    s.lx = x;
    s.ly = y;
    s.trail = [];
    addTrail(s, x, y, true);
}

/** Move the blade from its last point to (x, y), cutting whatever it passes through. */
export function bladeTo(s: SliceState, x: number, y: number) {
    if (s.over || !s.down) return;
    const ax = s.lx;
    const ay = s.ly;
    s.lx = x;
    s.ly = y;
    addTrail(s, x, y);
    const dx = x - ax;
    const dy = y - ay;
    const len = Math.hypot(dx, dy);
    if (len < MIN_SEG) return;
    const a = Math.atan2(dy, dx);
    // A bomb anywhere on the segment wins.
    for (const f of s.fruit) {
        if (f.k === F.Bomb && segHit(ax, ay, x, y, f.x, f.y, RADIUS[F.Bomb]! * 0.85)) {
            s.over = true;
            s.blast = { x: f.x, y: f.y };
            s.fruit = s.fruit.filter((o) => o !== f);
            s.fx.push("boom");
            return;
        }
    }
    const keep: Fruit[] = [];
    for (const f of s.fruit) {
        if (f.k === F.Bomb || !segHit(ax, ay, x, y, f.x, f.y, RADIUS[f.k]!)) {
            keep.push(f);
            continue;
        }
        if (f.k === F.Nut) {
            if (s.now - f.hitAt < NUT_HIT_GAP) {
                keep.push(f);
                continue;
            }
            f.hitAt = s.now;
            f.hp--;
            if (f.hp > 0) {
                s.score += 1;
                addCut(s, F.Chip, f, a);
                f.vy = Math.min(f.vy, 0) - 220;
                f.vx += (dx / len) * 80;
                f.vr += dx > 0 ? 3 : -3;
                s.fx.push("thunk");
                keep.push(f);
                continue;
            }
        }
        s.score += POINTS[f.k]!;
        s.sliced++;
        addCut(s, f.k, f, a);
        s.combo++;
        s.comboX = f.x;
        s.comboY = f.y;
        s.lastHit = s.now;
        if (f.k === F.Frost) {
            s.frost = FROST_MS;
            s.fx.push("frost");
        } else s.fx.push("slice");
    }
    s.fruit = keep;
}

/** One fixed physics step. */
function sub(s: SliceState) {
    const real = STEP_MS;
    s.now += real;
    const scale = s.frost > 0 ? FROST_SCALE : 1;
    s.frost = Math.max(0, s.frost - real);
    const dtw = (real * scale) / 1000;

    // Keyboard blade cursor.
    if (s.kb) {
        let mx = (s.held.right ? 1 : 0) - (s.held.left ? 1 : 0);
        let my = (s.held.down ? 1 : 0) - (s.held.up ? 1 : 0);
        if (mx && my) {
            mx *= Math.SQRT1_2;
            my *= Math.SQRT1_2;
        }
        const d = (KB_SPEED * real) / 1000;
        s.cx = Math.max(0, Math.min(1000, s.cx + mx * d));
        s.cy = Math.max(0, Math.min(1000, s.cy + my * d));
        if (s.kbT > 0) {
            s.kbT -= real;
            bladeTo(s, s.cx, s.cy);
            if (s.over) return;
            if (s.kbT <= 0) {
                s.kbT = 0;
                endStroke(s);
            }
        }
    }

    // Waves.
    s.waveT += real * scale;
    while (s.plan.length && s.plan[0]!.at <= s.waveT && s.fruit.length < MAX_FRUIT) launch(s, s.plan.shift()!);
    if (!s.plan.length && !s.fruit.length) {
        s.gap += real * scale;
        if (s.gap >= WAVE_GAP) {
            s.gap = 0;
            makeWave(s);
        }
    }

    // Flight.
    const keep: Fruit[] = [];
    for (const f of s.fruit) {
        f.vy += f.g * dtw;
        f.x += f.vx * dtw;
        f.y += f.vy * dtw;
        f.rot += f.vr * dtw;
        if (f.rot > 100 || f.rot < -100) f.rot %= Math.PI * 2;
        if (f.vy > 0 && f.y > 1000 + RADIUS[f.k]! + 30) {
            if (f.k !== F.Bomb) {
                s.lives = Math.max(0, s.lives - 1);
                s.misses.push({ x: Math.max(30, Math.min(970, f.x)), t: 0 });
                if (s.misses.length > 3) s.misses.shift();
                s.fx.push("miss");
                if (s.lives <= 0) s.over = true;
            }
            continue;
        }
        keep.push(f);
    }
    s.fruit = keep;

    // Effects.
    for (const c of s.cuts) c.t += real;
    if (s.cuts.length && s.cuts[0]!.t >= CUT_MS) s.cuts = s.cuts.filter((c) => c.t < CUT_MS);
    for (const m of s.misses) m.t += real;
    if (s.misses.length && s.misses[0]!.t >= MISS_MS) s.misses = s.misses.filter((m) => m.t < MISS_MS);
    if (s.pop) {
        s.pop.t += real;
        if (s.pop.t >= POP_MS) s.pop = null;
    }
    while (s.trail.length && s.now - s.trail[s.trail.length - 1]!.t > TRAIL_MS) s.trail.pop();
    if (s.combo > 0 && s.now - s.lastHit > COMBO_GAP) finishCombo(s);
}

export function newState(seed: number): SliceState {
    seed = seed >>> 0;
    return {
        seed,
        rng: new Rng(seed ^ 0x51ce),
        now: 0,
        acc: 0,
        lives: LIVES,
        score: 0,
        sliced: 0,
        wave: 0,
        waveT: 0,
        plan: [],
        gap: WAVE_GAP - 500,
        speed: 1,
        fruit: [],
        cuts: [],
        trail: [],
        down: false,
        lx: 0,
        ly: 0,
        kb: false,
        cx: 500,
        cy: 600,
        held: { up: false, down: false, left: false, right: false },
        kbT: 0,
        lastTrace: -1e9,
        combo: 0,
        comboX: 0,
        comboY: 0,
        lastHit: 0,
        pop: null,
        misses: [],
        frost: 0,
        blast: null,
        over: false,
        fx: [],
    };
}

// ------------------------------------------------------------------ sounds

const sounds: SoundTable = {
    slice: [
        { f: 3000, to: 900, d: 0.07, noise: true, v: 0.18 },
        { f: 900, to: 1500, d: 0.05, w: "triangle", v: 0.08, at: 0.02 },
    ],
    thunk: [
        { f: 180, to: 90, d: 0.08, w: "square", v: 0.14 },
        { f: 1200, to: 400, d: 0.04, noise: true, v: 0.12 },
    ],
    frost: [
        { f: 1760, to: 2640, d: 0.08, w: "sine", v: 0.14 },
        { f: 2093, to: 1046, d: 0.3, w: "triangle", v: 0.1, at: 0.06 },
    ],
    combo: [
        { f: 784, d: 0.06, w: "square", v: 0.09 },
        { f: 988, d: 0.06, w: "square", v: 0.09, at: 0.06 },
        { f: 1175, d: 0.06, w: "square", v: 0.09, at: 0.12 },
        { f: 1568, d: 0.12, w: "square", v: 0.09, at: 0.18 },
    ],
    miss: [{ f: 220, to: 110, d: 0.22, w: "sawtooth", v: 0.12 }],
    boom: [
        { f: 1500, to: 100, d: 0.6, noise: true, v: 0.35 },
        { f: 120, to: 40, d: 0.5, w: "sawtooth", v: 0.18 },
    ],
    toss: [{ f: 260, to: 520, d: 0.12, noise: true, v: 0.06 }],
};

// ------------------------------------------------------------------ drawing

interface Pal {
    rind: string;
    flesh: string;
    juice: string;
    dark: string;
}
const PAL: Pal[] = [
    { rind: "#ff8a1f", flesh: "#ffb347", juice: "#ffa526", dark: "#d9650a" }, // tangerine
    { rind: "#e8283c", flesh: "#fff2c4", juice: "#ffe08a", dark: "#a8132a" }, // apple
    { rind: "#4fc22e", flesh: "#c8f27a", juice: "#a8f04a", dark: "#2d8a17" }, // lime
    { rind: "#ffe12e", flesh: "#fff6a8", juice: "#fff07a", dark: "#d9b400" }, // lemon
    { rind: "#7b2fbf", flesh: "#ffcf5a", juice: "#c24de6", dark: "#4d1680" }, // plum
    { rind: "#8a5a2b", flesh: "#7ed957", juice: "#9be36b", dark: "#5c3a19" }, // kiwi
    { rind: "#9fe8ff", flesh: "#e8fbff", juice: "#bff3ff", dark: "#4cb8e0" }, // frost
    { rind: "#6b4423", flesh: "#fffaf0", juice: "#f4f1e6", dark: "#3d2512" }, // coconut
    { rind: "#22243a", flesh: "#22243a", juice: "#ff6a00", dark: "#0d0e18" }, // bomb
    { rind: "#6b4423", flesh: "#8a5a2b", juice: "#c79a6b", dark: "#3d2512" }, // chips
];
const PLANKS = ["#c98a4b", "#b97a3e", "#d09455", "#be8043", "#c68748"];
const PLANK_W = 200;
const GAP_COL = "#5a3518";
const TAU = Math.PI * 2;

// Grain lines and knots (constant): per plank 4 lines of [x0, amplitude, phase].
const GRAIN: number[] = [];
const KNOTS: number[] = [];
{
    const r = new Rng(7071);
    for (let p = 0; p < 5; p++) {
        for (let i = 0; i < 4; i++) GRAIN.push(p * PLANK_W + 25 + i * 45 + r.range(-8, 8), r.range(4, 12), r.range(0, TAU));
        KNOTS.push(p * PLANK_W + r.range(40, 160), r.range(80, 920), r.range(10, 20));
    }
}

function clampN(v: unknown, lo: number, hi: number, d = 0): number {
    return typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
}
function list(v: unknown, max: number): unknown[] {
    return Array.isArray(v) ? v.slice(0, max) : [];
}
/** Deterministic 0..1 noise for particles. */
function hash(i: number, x: number, y: number): number {
    const h = Math.sin(i * 12.9898 + x * 0.0131 + y * 0.0719) * 43758.5453;
    return h - Math.floor(h);
}

function drawTable(ctx: CanvasRenderingContext2D, tile: boolean) {
    for (let p = 0; p < 5; p++) {
        ctx.fillStyle = PLANKS[p]!;
        ctx.fillRect(p * PLANK_W, 0, PLANK_W, 1000);
    }
    if (!tile) {
        ctx.strokeStyle = "rgba(90,50,20,0.28)";
        ctx.lineWidth = 3;
        for (let i = 0; i + 2 < GRAIN.length; i += 3) {
            const x0 = GRAIN[i]!;
            const amp = GRAIN[i + 1]!;
            const ph = GRAIN[i + 2]!;
            ctx.beginPath();
            ctx.moveTo(x0, 0);
            for (let y = 100; y <= 1000; y += 100) ctx.lineTo(x0 + Math.sin(y / 160 + ph) * amp, y);
            ctx.stroke();
        }
        for (let i = 0; i + 2 < KNOTS.length; i += 3) {
            ctx.strokeStyle = "rgba(90,50,20,0.4)";
            ctx.beginPath();
            ctx.ellipse(KNOTS[i]!, KNOTS[i + 1]!, KNOTS[i + 2]! * 0.6, KNOTS[i + 2]!, 0, 0, TAU);
            ctx.stroke();
            ctx.beginPath();
            ctx.ellipse(KNOTS[i]!, KNOTS[i + 1]!, KNOTS[i + 2]! * 1.1, KNOTS[i + 2]! * 1.8, 0, 0, TAU);
            ctx.stroke();
        }
        // Plank edge highlights
        ctx.fillStyle = "rgba(255,230,190,0.18)";
        for (let p = 0; p < 5; p++) ctx.fillRect(p * PLANK_W + 6, 0, 6, 1000);
    }
    ctx.fillStyle = GAP_COL;
    for (let p = 1; p < 5; p++) ctx.fillRect(p * PLANK_W - 4, 0, 8, 1000);
    if (!tile) {
        // Gingham cloth runner along the bottom edge.
        ctx.fillStyle = "#fff4e6";
        ctx.fillRect(0, 940, 1000, 60);
        ctx.fillStyle = "rgba(214,48,64,0.55)";
        for (let x = 0; x < 1000; x += 40) ctx.fillRect(x, 940, 20, 60);
        ctx.fillRect(0, 950, 1000, 20);
        ctx.fillRect(0, 980, 1000, 20);
    }
}

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, a: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(s * 0.6, -s * 0.5, s * 1.2, 0);
    ctx.quadraticCurveTo(s * 0.6, s * 0.5, 0, 0);
    ctx.fillStyle = "#3fa535";
    ctx.fill();
    ctx.restore();
}

/** The outline of a whole fruit of kind k (radius r), centered at the origin. */
function fruitPath(ctx: CanvasRenderingContext2D, k: number, r: number) {
    ctx.beginPath();
    switch (k) {
        case F.Apple:
            ctx.moveTo(0, -r * 0.72);
            ctx.bezierCurveTo(r * 0.5, -r * 1.12, r * 1.18, -r * 0.7, r * 0.98, r * 0.1);
            ctx.bezierCurveTo(r * 0.85, r * 0.8, r * 0.4, r * 1.05, 0, r * 0.88);
            ctx.bezierCurveTo(-r * 0.4, r * 1.05, -r * 0.85, r * 0.8, -r * 0.98, r * 0.1);
            ctx.bezierCurveTo(-r * 1.18, -r * 0.7, -r * 0.5, -r * 1.12, 0, -r * 0.72);
            break;
        case F.Lime:
            ctx.ellipse(0, 0, r, r * 0.86, 0, 0, TAU);
            break;
        case F.Lemon:
            ctx.moveTo(-r * 1.22, 0);
            ctx.quadraticCurveTo(-r * 1.05, -r * 0.2, -r * 0.9, -r * 0.5);
            ctx.bezierCurveTo(-r * 0.5, -r * 1.02, r * 0.5, -r * 1.02, r * 0.9, -r * 0.5);
            ctx.quadraticCurveTo(r * 1.05, -r * 0.2, r * 1.22, 0);
            ctx.quadraticCurveTo(r * 1.05, r * 0.2, r * 0.9, r * 0.5);
            ctx.bezierCurveTo(r * 0.5, r * 1.02, -r * 0.5, r * 1.02, -r * 0.9, r * 0.5);
            ctx.quadraticCurveTo(-r * 1.05, r * 0.2, -r * 1.22, 0);
            break;
        case F.Kiwi:
            ctx.ellipse(0, 0, r * 1.15, r * 0.88, 0, 0, TAU);
            break;
        case F.Frost: {
            // Rounded eight-point crystal berry.
            for (let i = 0; i <= 16; i++) {
                const a = (i / 16) * TAU;
                const rr = i % 2 ? r * 0.86 : r * 1.04;
                if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
                else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
            }
            break;
        }
        default:
            ctx.arc(0, 0, r, 0, TAU);
    }
    ctx.closePath();
}

function drawFruit(ctx: CanvasRenderingContext2D, k: number, r: number, hp: number, t: number, tile: boolean) {
    const p = PAL[k] ?? PAL[0]!;
    if (k === F.Bomb) {
        // Fuse first (behind the cap).
        ctx.strokeStyle = "#c9a46b";
        ctx.lineWidth = tile ? 8 : 5;
        ctx.beginPath();
        ctx.moveTo(0, -r * 0.9);
        ctx.quadraticCurveTo(r * 0.2, -r * 1.4, r * 0.55, -r * 1.35);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TAU);
        ctx.fillStyle = p.rind;
        ctx.fill();
        ctx.fillStyle = "#e0303e";
        ctx.fillRect(-r, -r * 0.16, r * 2, r * 0.32);
        ctx.fillStyle = "#3a3d5c";
        ctx.fillRect(-r * 0.3, -r * 1.05, r * 0.6, r * 0.25);
        if (!tile) {
            ctx.fillStyle = "rgba(255,255,255,0.25)";
            ctx.beginPath();
            ctx.ellipse(-r * 0.4, -r * 0.45, r * 0.22, r * 0.12, -0.6, 0, TAU);
            ctx.fill();
            // Skull-free warning mark: an exclamation on the band.
            ctx.fillStyle = "#fff2c4";
            ctx.fillRect(-r * 0.06, -r * 0.6, r * 0.12, r * 0.3);
        }
        // Spark
        const fl = 0.6 + 0.4 * Math.sin(t / 37);
        ctx.fillStyle = "#ffd23d";
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
            const a = (i / 10) * TAU;
            const rr = (i % 2 ? 6 : 16) * fl * (tile ? 1.4 : 1);
            const x = r * 0.55 + Math.cos(a) * rr;
            const y = -r * 1.35 + Math.sin(a) * rr;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        return;
    }
    if (k === F.Apple && !tile) {
        ctx.strokeStyle = "#5c3a19";
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(0, -r * 0.65);
        ctx.lineTo(r * 0.1, -r * 1.1);
        ctx.stroke();
        leaf(ctx, r * 0.1, -r * 0.95, r * 0.5, -0.5);
    }
    fruitPath(ctx, k, r);
    ctx.fillStyle = p.rind;
    ctx.fill();
    if (tile) {
        ctx.lineWidth = 6;
        ctx.strokeStyle = p.dark;
        ctx.stroke();
        return;
    }
    ctx.lineWidth = 3;
    ctx.strokeStyle = p.dark;
    ctx.stroke();
    switch (k) {
        case F.Orange:
            ctx.fillStyle = p.dark;
            for (let i = 0; i < 9; i++) {
                const a = i * 2.4;
                const d = r * (0.3 + (i % 3) * 0.2);
                ctx.fillRect(Math.cos(a) * d - 2, Math.sin(a) * d - 2, 4, 4);
            }
            leaf(ctx, 0, -r * 0.92, r * 0.45, -0.9);
            break;
        case F.Lime:
        case F.Lemon:
            ctx.fillStyle = p.dark;
            for (let i = 0; i < 7; i++) ctx.fillRect(Math.cos(i * 2.1) * r * 0.5 - 2, Math.sin(i * 2.1) * r * 0.45 - 2, 4, 4);
            break;
        case F.Plum:
            ctx.strokeStyle = p.dark;
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.moveTo(0, -r * 0.95);
            ctx.quadraticCurveTo(r * 0.35, 0, 0, r * 0.95);
            ctx.stroke();
            break;
        case F.Kiwi:
            ctx.strokeStyle = p.dark;
            ctx.lineWidth = 2;
            ctx.beginPath();
            for (let i = 0; i < 14; i++) {
                const a = i * 0.45;
                const x = Math.cos(a) * r * 1.05;
                const y = Math.sin(a) * r * 0.8;
                ctx.moveTo(x, y);
                ctx.lineTo(x * 1.12, y * 1.12);
            }
            ctx.stroke();
            break;
        case F.Frost: {
            ctx.strokeStyle = "rgba(255,255,255,0.85)";
            ctx.lineWidth = 3;
            ctx.beginPath();
            for (let i = 0; i < 3; i++) {
                const a = (i / 3) * Math.PI + 0.3;
                ctx.moveTo(Math.cos(a) * r * 0.6, Math.sin(a) * r * 0.6);
                ctx.lineTo(-Math.cos(a) * r * 0.6, -Math.sin(a) * r * 0.6);
            }
            ctx.stroke();
            const tw = 0.5 + 0.5 * Math.sin(t / 120);
            ctx.fillStyle = `rgba(255,255,255,${0.5 + tw * 0.5})`;
            ctx.beginPath();
            ctx.arc(r * 0.35, -r * 0.4, 4 + tw * 5, 0, TAU);
            ctx.fill();
            break;
        }
        case F.Nut: {
            ctx.strokeStyle = p.dark;
            ctx.lineWidth = 2;
            ctx.beginPath();
            for (let i = 0; i < 18; i++) {
                const a = i * 0.35;
                const d = r * (0.35 + (i % 4) * 0.15);
                ctx.moveTo(Math.cos(a) * d, Math.sin(a) * d);
                ctx.lineTo(Math.cos(a + 0.25) * d, Math.sin(a + 0.25) * d);
            }
            ctx.stroke();
            ctx.fillStyle = "#2a170a";
            for (let i = 0; i < 3; i++) {
                ctx.beginPath();
                ctx.arc(Math.cos(i * 2.1 - 1.6) * r * 0.22, -r * 0.45 + Math.sin(i * 2.1 - 1.6) * r * 0.16, r * 0.08, 0, TAU);
                ctx.fill();
            }
            // Cracks grow as it is hit.
            const dmg = Math.max(0, Math.min(NUT_HP - 1, NUT_HP - hp));
            ctx.strokeStyle = "#fffaf0";
            ctx.lineWidth = 4;
            ctx.beginPath();
            for (let i = 0; i < dmg; i++) {
                const a = i * 2.2 + 0.4;
                ctx.moveTo(Math.cos(a) * r * 0.15, Math.sin(a) * r * 0.15);
                ctx.lineTo(Math.cos(a + 0.3) * r * 0.55, Math.sin(a + 0.3) * r * 0.55);
                ctx.lineTo(Math.cos(a - 0.1) * r * 0.95, Math.sin(a - 0.1) * r * 0.95);
            }
            ctx.stroke();
            break;
        }
    }
    // Shine
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.beginPath();
    ctx.ellipse(-r * 0.38, -r * 0.38, r * 0.22, r * 0.12, -0.7, 0, TAU);
    ctx.fill();
}

/** Half a fruit: the side of the cut line (local x axis) given by `side` (+1 below, -1 above). */
function drawHalf(ctx: CanvasRenderingContext2D, k: number, r: number, side: number, tile: boolean) {
    const p = PAL[k] ?? PAL[0]!;
    const a0 = side > 0 ? 0 : Math.PI;
    ctx.beginPath();
    ctx.arc(0, 0, r, a0, a0 + Math.PI);
    ctx.closePath();
    ctx.fillStyle = p.rind;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.84, a0, a0 + Math.PI);
    ctx.closePath();
    ctx.fillStyle = p.flesh;
    ctx.fill();
    if (tile) return;
    // Cross-section detail.
    if (k === F.Kiwi || k === F.Apple || k === F.Plum) {
        ctx.fillStyle = k === F.Kiwi ? "#1a1a1a" : k === F.Apple ? "#5c3a19" : "#8a4a10";
        const n = k === F.Kiwi ? 8 : 2;
        for (let i = 0; i < n; i++) {
            const a = a0 + ((i + 0.5) / n) * Math.PI;
            const d = r * (k === F.Kiwi ? 0.45 : 0.22);
            ctx.beginPath();
            ctx.ellipse(Math.cos(a) * d, Math.sin(a) * d, 3, 6, a, 0, TAU);
            ctx.fill();
        }
    } else if (k === F.Orange || k === F.Lime || k === F.Lemon) {
        ctx.strokeStyle = p.rind;
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let i = 0; i <= 4; i++) {
            const a = a0 + (i / 4) * Math.PI;
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(a) * r * 0.82, Math.sin(a) * r * 0.82);
        }
        ctx.stroke();
    }
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.fillRect(-r * 0.84, side > 0 ? 0 : -3, r * 1.68, 3);
}

function splat(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, seed: number) {
    ctx.beginPath();
    for (let i = 0; i <= 10; i++) {
        const a = (i / 10) * TAU;
        const rr = r * (0.7 + hash(i % 10, seed, y) * 0.6);
        if (i === 0) ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
        else ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
}

function bladeColors(av: Avatar | undefined): [string, string] {
    if (!av) return ["#7ef9ff", "#ffffff"];
    let glow = AVATAR_COLORS[av.bg] ?? "#7ef9ff";
    if (glow === "#3a3a4a") glow = "#c9d1ff";
    let core = avatarAccent(av);
    if (core === "#000000" || core === "#3a3a4a" || core === glow) core = "#ffffff";
    return [glow, core];
}

// ------------------------------------------------------------------ game

export const slice: SoloGame<SliceState, SliceView> = {
    id: "slice",
    label: "Fruit slicer",
    kind: "solo",
    timeLimitSec: 120,
    help: "Swipe through fruit, never the bombs · keys: arrows aim, Space cuts",
    sounds,

    init: (seed) => newState(seed),

    input(s, ev: Input) {
        if (s.over || !ev || typeof ev !== "object") return;
        switch (ev.k) {
            case "trace": {
                if (!Number.isFinite(ev.x) || !Number.isFinite(ev.y)) return;
                const x = Math.max(-100, Math.min(1100, ev.x));
                const y = Math.max(-100, Math.min(1100, ev.y));
                s.lastTrace = s.now;
                s.kb = false;
                s.kbT = 0;
                if (ev.s === 0) startStroke(s, x, y);
                else if (ev.s === 1) {
                    if (s.down) bladeTo(s, x, y);
                    else startStroke(s, x, y);
                } else if (ev.s === 2) {
                    if (s.down) bladeTo(s, x, y);
                    endStroke(s);
                }
                break;
            }
            case "dir":
                if (ev.src !== "key" || !(ev.d in s.held)) return;
                s.kb = true;
                s.held[ev.d] = true;
                break;
            case "dirUp":
                if (ev.d in s.held) s.held[ev.d] = false;
                break;
            case "act":
                if (s.now - s.lastTrace < TAP_GUARD) return; // the tail of a screen tap
                s.kb = true;
                if (s.kbT <= 0) startStroke(s, s.cx, s.cy);
                s.kbT = KB_BLADE_MS;
                break;
        }
    },

    step(s, dt) {
        dt = Math.max(0, Math.min(50, Number.isFinite(dt) ? dt : 0));
        if (s.over) return;
        s.acc += dt;
        while (s.acc >= STEP_MS) {
            s.acc -= STEP_MS;
            sub(s);
            if (s.over) {
                s.acc = 0;
                break;
            }
        }
    },

    fx(s) {
        const f = s.fx.slice(0, 8).map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => s.score,
    over: (s) => s.over,

    view(s) {
        const r = Math.round;
        const cx = (v: number) => Math.max(-300, Math.min(1400, r(v)));
        const deg = (a: number) => ((r((a * 180) / Math.PI) % 360) + 360) % 360;
        const f: number[] = [];
        for (const o of s.fruit.slice(0, MAX_FRUIT)) f.push(o.k, cx(o.x), cx(o.y), deg(o.rot), Math.max(0, Math.min(NUT_HP, o.hp)));
        const c: number[] = [];
        for (const o of s.cuts.slice(-MAX_CUTS)) {
            c.push(o.k, cx(o.x), cx(o.y), deg(o.a), Math.max(0, Math.min(CUT_MS, r(o.t))));
            c.push(Math.max(-3000, Math.min(3000, r(o.vx))), Math.max(-3000, Math.min(3000, r(o.vy))));
        }
        const b: number[] = [];
        for (const p of s.trail.slice(0, TRAIL_N)) {
            if (s.now - p.t > TRAIL_MS) break;
            b.push(Math.max(-100, Math.min(1100, r(p.x))), Math.max(-100, Math.min(1100, r(p.y))));
        }
        const m: number[] = [];
        for (const o of s.misses.slice(-3)) m.push(Math.max(0, Math.min(1000, r(o.x))), Math.max(0, Math.min(MISS_MS, r(o.t))));
        return {
            f,
            c,
            b,
            cu: s.kb ? [r(s.cx), r(s.cy), s.kbT > 0 ? 1 : 0] : [],
            l: Math.max(0, Math.min(LIVES, s.lives)),
            s: Math.max(0, Math.min(1e9, s.score)),
            w: Math.max(0, Math.min(9999, s.wave)),
            fr: Math.max(0, Math.min(FROST_MS, r(s.frost))),
            p: s.pop ? [Math.min(99, s.pop.n), Math.max(0, Math.min(1000, r(s.pop.x))), Math.max(0, Math.min(1000, r(s.pop.y))), Math.min(POP_MS, r(s.pop.t))] : [],
            m,
            x: s.blast ? [cx(s.blast.x), cx(s.blast.y)] : [],
            o: s.over,
        };
    },

    preview() {
        return {
            f: [0, 230, 420, 30, 1, 1, 520, 260, 300, 1, 7, 780, 470, 120, 2, 8, 660, 620, 10, 1, 6, 360, 700, 0, 1, 3, 860, 250, 200, 1],
            c: [2, 420, 380, 20, 260, 120, -900, 4, 600, 520, 25, 140, -80, -700],
            b: [690, 300, 610, 330, 540, 360, 470, 385, 400, 410, 340, 430, 290, 445, 250, 455],
            cu: [],
            l: 2,
            s: 47,
            w: 7,
            fr: 0,
            p: [3, 560, 360, 250],
            m: [140, 300],
            x: [],
            o: false,
        };
    },

    render(ctx, v, { t, tile, av }) {
        t = clampN(t, 0, 1e12);
        drawTable(ctx, tile);
        const fr = clampN(v.fr, 0, FROST_MS);

        // Juice stains under everything.
        const cuts = list(v.c, MAX_CUTS * 7);
        for (let i = 0; i + 6 < cuts.length; i += 7) {
            const k = Math.floor(clampN(cuts[i], 0, 9));
            if (k === F.Chip) continue;
            const x = clampN(cuts[i + 1], -300, 1400);
            const y = clampN(cuts[i + 2], -300, 1400);
            const age = clampN(cuts[i + 4], 0, CUT_MS) / CUT_MS;
            ctx.globalAlpha = 0.45 * (1 - age);
            ctx.fillStyle = PAL[k]!.juice;
            splat(ctx, x, y, RADIUS[k]! * (1.1 + age * 0.5), x + k);
        }
        ctx.globalAlpha = 1;

        // Whole fruit.
        const fl = list(v.f, MAX_FRUIT * 5);
        for (let i = 0; i + 4 < fl.length; i += 5) {
            const k = Math.floor(clampN(fl[i], 0, 8));
            const x = clampN(fl[i + 1], -300, 1400);
            const y = clampN(fl[i + 2], -300, 1400);
            const rot = (clampN(fl[i + 3], 0, 359) * Math.PI) / 180;
            const hp = Math.floor(clampN(fl[i + 4], 0, NUT_HP));
            const rad = RADIUS[k]!;
            if (!tile) {
                ctx.fillStyle = "rgba(60,30,10,0.25)";
                ctx.beginPath();
                ctx.ellipse(x + 14, y + 18, rad, rad * 0.9, 0, 0, TAU);
                ctx.fill();
                if (k === F.Bomb) {
                    ctx.fillStyle = `rgba(255,60,40,${0.18 + 0.12 * Math.sin(t / 90)})`;
                    ctx.beginPath();
                    ctx.arc(x, y, rad * 1.45, 0, TAU);
                    ctx.fill();
                } else if (k === F.Frost) {
                    ctx.fillStyle = "rgba(170,235,255,0.3)";
                    ctx.beginPath();
                    ctx.arc(x, y, rad * 1.4, 0, TAU);
                    ctx.fill();
                }
            }
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(rot);
            drawFruit(ctx, k, rad, hp, t, tile);
            ctx.restore();
        }

        // Sliced halves, juice drops, and the slash flash.
        for (let i = 0; i + 6 < cuts.length; i += 7) {
            const k = Math.floor(clampN(cuts[i], 0, 9));
            const x = clampN(cuts[i + 1], -300, 1400);
            const y = clampN(cuts[i + 2], -300, 1400);
            const a = (clampN(cuts[i + 3], 0, 359) * Math.PI) / 180;
            const ageMs = clampN(cuts[i + 4], 0, CUT_MS);
            const age = ageMs / CUT_MS;
            const tau = ageMs / 1000;
            const vx = clampN(cuts[i + 5], -3000, 3000) * 0.6;
            const vy = clampN(cuts[i + 6], -3000, 3000) * 0.6;
            const rad = RADIUS[k]!;
            const pal = PAL[k]!;
            const nx = -Math.sin(a);
            const ny = Math.cos(a);
            const fall = 0.5 * 1500 * tau * tau;
            if (k === F.Chip) {
                // Shell flakes knocked off a coconut.
                ctx.fillStyle = pal.flesh;
                for (let j = 0; j < (tile ? 3 : 6); j++) {
                    const ang = hash(j, x, y) * TAU;
                    const sp = 200 + hash(j + 9, x, y) * 300;
                    const px = x + Math.cos(ang) * sp * tau;
                    const py = y + Math.sin(ang) * sp * tau + fall;
                    const sz = 12 * (1 - age);
                    ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
                }
                continue;
            }
            for (const side of [-1, 1]) {
                const hx = x + vx * tau + side * nx * 170 * tau;
                const hy = y + vy * tau + side * ny * 170 * tau + fall;
                ctx.save();
                ctx.globalAlpha = age > 0.8 ? (1 - age) * 5 : 1;
                ctx.translate(hx, hy);
                ctx.rotate(a + side * tau * 2.5);
                drawHalf(ctx, k, rad, side, tile);
                ctx.restore();
            }
            ctx.globalAlpha = 1;
            const n = tile ? 3 : 10;
            ctx.fillStyle = pal.juice;
            for (let j = 0; j < n; j++) {
                const ang = hash(j, x, y) * TAU;
                const sp = 250 + hash(j + 17, x, y) * 450;
                const px = x + Math.cos(ang) * sp * tau;
                const py = y + Math.sin(ang) * sp * tau + fall * 0.8;
                const sz = rad * (0.12 + hash(j + 5, x, y) * 0.12) * (1 - age);
                ctx.beginPath();
                ctx.arc(px, py, Math.max(0.5, sz), 0, TAU);
                ctx.fill();
            }
            if (ageMs < 140) {
                const fa = 1 - ageMs / 140;
                ctx.globalAlpha = fa;
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = 8 * fa + 2;
                ctx.beginPath();
                ctx.moveTo(x - Math.cos(a) * rad * 1.6, y - Math.sin(a) * rad * 1.6);
                ctx.lineTo(x + Math.cos(a) * rad * 1.6, y + Math.sin(a) * rad * 1.6);
                ctx.stroke();
                ctx.globalAlpha = 1;
            }
        }

        // Blade trail.
        const [glow, core] = bladeColors(av);
        const bl = list(v.b, TRAIL_N * 2);
        const np = Math.floor(bl.length / 2);
        if (np >= 2) {
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            for (let pass = tile ? 1 : 0; pass < 2; pass++) {
                ctx.strokeStyle = pass === 0 ? glow : core;
                ctx.globalAlpha = pass === 0 ? 0.45 : 1;
                for (let i = 0; i + 1 < np; i++) {
                    const w = (tile ? 22 : 16) * (1 - i / np) + 3;
                    ctx.lineWidth = pass === 0 ? w * 2.4 : w;
                    ctx.beginPath();
                    ctx.moveTo(clampN(bl[i * 2], -100, 1100), clampN(bl[i * 2 + 1], -100, 1100));
                    ctx.lineTo(clampN(bl[i * 2 + 2], -100, 1100), clampN(bl[i * 2 + 3], -100, 1100));
                    ctx.stroke();
                }
            }
            ctx.globalAlpha = 1;
            ctx.lineCap = "butt";
        }

        // Keyboard cursor.
        const cu = list(v.cu, 3);
        if (cu.length === 3) {
            const x = clampN(cu[0], 0, 1000);
            const y = clampN(cu[1], 0, 1000);
            const on = clampN(cu[2], 0, 1) > 0;
            ctx.strokeStyle = on ? core : glow;
            ctx.lineWidth = tile ? 10 : 5;
            ctx.beginPath();
            ctx.arc(x, y, on ? 26 : 20, 0, TAU);
            ctx.moveTo(x - 36, y);
            ctx.lineTo(x - 12, y);
            ctx.moveTo(x + 12, y);
            ctx.lineTo(x + 36, y);
            ctx.moveTo(x, y - 36);
            ctx.lineTo(x, y - 12);
            ctx.moveTo(x, y + 12);
            ctx.lineTo(x, y + 36);
            ctx.stroke();
            if (on) {
                ctx.fillStyle = glow;
                ctx.globalAlpha = 0.5;
                ctx.beginPath();
                ctx.arc(x, y, 12, 0, TAU);
                ctx.fill();
                ctx.globalAlpha = 1;
            }
        }

        // Frost tint.
        if (fr > 0) {
            const k = Math.min(1, fr / 600);
            ctx.fillStyle = `rgba(150,215,255,${0.2 * k})`;
            ctx.fillRect(0, 0, 1000, 1000);
            if (!tile) {
                ctx.strokeStyle = `rgba(255,255,255,${0.7 * k})`;
                ctx.lineWidth = 3;
                ctx.beginPath();
                for (let i = 0; i < 8; i++) {
                    const sx = i < 4 ? 40 + (i % 2) * 70 : 960 - (i % 2) * 70;
                    const sy = (i % 4 < 2 ? 140 : 860) + (i % 2) * 40;
                    for (let j = 0; j < 3; j++) {
                        const a = (j / 3) * Math.PI;
                        ctx.moveTo(sx - Math.cos(a) * 18, sy - Math.sin(a) * 18);
                        ctx.lineTo(sx + Math.cos(a) * 18, sy + Math.sin(a) * 18);
                    }
                }
                ctx.stroke();
            }
            ctx.fillStyle = "#bff3ff";
            ctx.fillRect(350, 96, 300 * (fr / FROST_MS), 12);
        }

        // Missed fruit marks.
        const ms = list(v.m, 6);
        for (let i = 0; i + 1 < ms.length; i += 2) {
            const x = clampN(ms[i], 0, 1000);
            const age = clampN(ms[i + 1], 0, MISS_MS) / MISS_MS;
            const sz = 26 + age * 14;
            ctx.globalAlpha = 1 - age;
            ctx.strokeStyle = "#ff2e3e";
            ctx.lineWidth = tile ? 16 : 10;
            ctx.beginPath();
            ctx.moveTo(x - sz, 900 - sz);
            ctx.lineTo(x + sz, 900 + sz);
            ctx.moveTo(x + sz, 900 - sz);
            ctx.lineTo(x - sz, 900 + sz);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Combo popup.
        const p = list(v.p, 4);
        if (p.length === 4) {
            const n = Math.floor(clampN(p[0], 0, 99));
            const age = clampN(p[3], 0, POP_MS) / POP_MS;
            const x = Math.max(200, Math.min(800, clampN(p[1], 0, 1000)));
            const y = Math.max(160, Math.min(900, clampN(p[2], 0, 1000))) - age * 80;
            ctx.globalAlpha = age > 0.7 ? (1 - age) / 0.3 : 1;
            text(ctx, `${n} FRUIT COMBO`, x, y, tile ? 52 : 36, "#fff36b", "center", tile ? 0 : 12);
            text(ctx, `+${n}`, x, y + (tile ? 60 : 46), tile ? 60 : 42, "#ffffff", "center");
            ctx.globalAlpha = 1;
        }

        // Bomb blast.
        const bx = list(v.x, 2);
        if (bx.length === 2) {
            const x = clampN(bx[0], -300, 1400);
            const y = clampN(bx[1], -300, 1400);
            ctx.fillStyle = "rgba(255,235,200,0.55)";
            ctx.fillRect(0, 0, 1000, 1000);
            ctx.fillStyle = "#ffb020";
            ctx.beginPath();
            const spin = t / 900;
            for (let i = 0; i < 24; i++) {
                const a = (i / 24) * TAU + spin;
                const rr = i % 2 ? 90 : 260 + (i % 4) * 60;
                if (i === 0) ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
                else ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
            }
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = "#fff8e0";
            ctx.beginPath();
            ctx.arc(x, y, 80, 0, TAU);
            ctx.fill();
        }

        // HUD.
        const lives = Math.floor(clampN(v.l, 0, LIVES));
        const score = Math.floor(clampN(v.s, 0, 1e9));
        const hudX = av ? 110 : 30;
        if (av) {
            if (tile) {
                ctx.fillStyle = AVATAR_COLORS[av.bg] ?? "#fff";
                ctx.beginPath();
                ctx.arc(60, 60, 42, 0, TAU);
                ctx.fill();
            } else drawAvatar(ctx, av, 60, 60, 36);
        }
        ctx.fillStyle = "rgba(40,20,5,0.45)";
        ctx.fillRect(hudX - 12, 20, tile ? 330 : 260, tile ? 90 : 70);
        text(ctx, String(score), hudX, tile ? 65 : 55, tile ? 64 : 44, "#ffffff", "left");
        if (!tile) text(ctx, `WAVE ${Math.floor(clampN(v.w, 0, 9999))}`, hudX, 112, 20, "#fff4d6", "left");
        for (let i = 0; i < LIVES; i++) {
            const x = 950 - i * (tile ? 90 : 70);
            const y = 60;
            if (i < lives) {
                ctx.save();
                ctx.translate(x, y);
                drawFruit(ctx, F.Orange, tile ? 34 : 24, 1, t, true);
                ctx.restore();
            } else {
                ctx.strokeStyle = "#ff2e3e";
                ctx.lineWidth = tile ? 12 : 8;
                const sz = tile ? 26 : 18;
                ctx.beginPath();
                ctx.moveTo(x - sz, y - sz);
                ctx.lineTo(x + sz, y + sz);
                ctx.moveTo(x + sz, y - sz);
                ctx.lineTo(x - sz, y + sz);
                ctx.stroke();
            }
        }
        if (v.o === true) {
            ctx.fillStyle = "rgba(30,12,4,0.45)";
            ctx.fillRect(0, 420, 1000, 160);
            text(ctx, "GAME OVER", 500, 500, tile ? 90 : 64, "#ffffff", "center", tile ? 0 : 16);
        }
    },
};
