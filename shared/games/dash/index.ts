// One-button rhythm runner. A square slides right at a fixed speed (synced to a fixed
// beat) through an endless course of hand-made chunks: spikes, block steps, pits, jump
// pads, mid-air orbs, gravity gates, and flying sections. Touch anything sharp and the
// attempt restarts from the start (or the last checkpoint gate) after a short burst.
// The course comes from the seed, so everybody with the same seed runs the same course.
// Score = best distance reached (in blocks) plus a bonus per checkpoint gate reached.
import { AVATAR_COLORS, avatarAccent, avatarFill, drawAvatar, type Avatar } from "../../avatar";
import { scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";

// ------------------------------------------------------------------ tuning (world units = blocks)

/** Fixed tempo. Obstacles and visual pulses line up with it; music can use it too. */
export const DASH_BPM = 128;
/** Blocks travelled per beat. */
export const BEAT_BLOCKS = 5;
/** Horizontal speed, blocks per second. */
export const SPEED = (BEAT_BLOCKS * DASH_BPM) / 60;
/** Height of the playfield in blocks (floor at 0, roof at CEIL). */
export const CEIL = 9;
const STEP = 1 / 240; // fixed physics step, seconds
export const GRAV = 90;
export const JUMP_V = 20;
export const PAD_V = 28;
export const ORB_V = 20;
const FALL_MAX = 26;
const SHIP_G = 30;
const FLAP_V = 9;
const THRUST = 75;
const SHIP_MAX = 11;
const BUFFER = 0.12; // a press stays "live" this long (s)
const SNAP = 0.25; // landing tolerance
const ROT_SPEED = 405; // deg/s while airborne (about half a turn per jump)
export const DEATH_MS = 600;
export const CP_EVERY = 6; // every 6th chunk starts with a checkpoint gate
export const CP_BONUS = 25;
const MAX_CHUNKS = 6000;
export const XMAX = 99000;
const TRAIL = 8;
const TRAIL_GAP = 0.35;
const EFFECT_MS = 400;

// ------------------------------------------------------------------ course

/** Object kinds in chunk templates: [kind, x, y, w, h] (x, y relative to the chunk). */
export const K = {
    Spike: 0, // pointing up, cell (x, y)
    Hang: 1, // pointing down, cell (x, y)
    Block: 2, // solid (x, y, w, h)
    Pad: 3, // jump pad on a surface at (x, y)
    Orb: 4, // tap in mid-air (cell x, y)
    Flip: 5, // gravity up gate
    Norm: 6, // gravity down gate
    Ship: 7, // flying gate
    Cube: 8, // back-to-running gate
    Pit: 9, // no floor over [x, x + w)
} as const;

type Obj = readonly number[];
export interface Chunk {
    d: number; // difficulty 0..4
    len: number;
    o: Obj[];
}

const S = (x: number, y = 0): Obj => [K.Spike, x, y];
const Hg = (x: number, y = CEIL - 1): Obj => [K.Hang, x, y];
const B = (x: number, y: number, w: number, h: number): Obj => [K.Block, x, y, w, h];
const P = (x: number, y = 0): Obj => [K.Pad, x, y];
const O = (x: number, y: number): Obj => [K.Orb, x, y];
const G = (k: number, x: number): Obj => [k, x];
const H = (x: number, w: number): Obj => [K.Pit, x, 0, w];
const row = (f: (x: number) => Obj, x0: number, n: number): Obj[] => Array.from({ length: n }, (_, i) => f(x0 + i));

/** Hand-made chunks. Every chunk starts and ends on flat floor, running, gravity down. */
export const CHUNKS: Chunk[] = [
    /* 0 lead-in */ { d: -1, len: 10, o: [] },
    // --- easy
    /* 1 lone spike */ { d: 0, len: 12, o: [S(6)] },
    /* 2 two singles */ { d: 0, len: 16, o: [S(5), S(11)] },
    /* 3 double */ { d: 0, len: 12, o: [S(6), S(7)] },
    /* 4 steps */ { d: 0, len: 17, o: [B(5, 0, 3, 1), B(10, 0, 4, 2)] },
    /* 5 pad leap */ { d: 0, len: 16, o: [P(4), ...row(S, 6, 4)] },
    // --- medium
    /* 6 triple */ { d: 1, len: 13, o: [S(6), S(7), S(8)] },
    /* 7 pit */ { d: 1, len: 14, o: [H(5, 3)] },
    /* 8 spiked platform */ { d: 1, len: 17, o: [S(4), B(6, 0, 7, 1), S(10, 1)] },
    /* 9 orb bridge */ { d: 1, len: 18, o: [...row(S, 5, 6), O(7, 1)] },
    /* 10 roof run */ { d: 1, len: 24, o: [G(K.Flip, 4), ...row(S, 8, 6), Hg(11), Hg(12), G(K.Norm, 17)] },
    /* 11 first flight */ { d: 1, len: 32, o: [G(K.Ship, 3), B(9, 0, 2, 3), B(15, 6, 2, 3), B(21, 0, 2, 4), G(K.Cube, 27)] },
    // --- hard
    /* 12 stairs */ { d: 2, len: 20, o: [B(4, 0, 2, 1), S(6), S(7), B(8, 0, 2, 2), S(10), S(11), B(12, 0, 3, 3)] },
    /* 13 high pad */ { d: 2, len: 20, o: [P(5), S(7), S(8), B(9, 0, 6, 3), S(13, 3)] },
    /* 14 orb chain */ { d: 2, len: 20, o: [H(4, 11), O(7, 1), O(11, 1)] },
    /* 15 roof triple */ { d: 2, len: 24, o: [G(K.Flip, 4), ...row(S, 7, 7), Hg(10), Hg(11), Hg(12), G(K.Norm, 17)] },
    /* 16 spike corridor */ {
        d: 2,
        len: 34,
        o: [G(K.Ship, 3), ...row(S, 6, 22), ...row(Hg, 6, 22), B(14, 3, 2, 3), G(K.Cube, 30)],
    },
    // --- expert
    /* 17 rhythm */ { d: 3, len: 21, o: [S(4), S(5), B(9, 0, 2, 1), S(11), S(12), B(13, 0, 2, 2), S(17)] },
    /* 18 double flip */ { d: 3, len: 32, o: [G(K.Flip, 3), Hg(8), Hg(9), G(K.Norm, 12), S(19), S(20), G(K.Flip, 23), Hg(26), G(K.Norm, 28)] },
    /* 19 pad and orb */ { d: 3, len: 20, o: [P(3), H(5, 9), O(8, 3)] },
    /* 20 zigzag flight */ {
        d: 3,
        len: 36,
        o: [G(K.Ship, 3), B(8, 0, 2, 4), B(12, 5, 2, 4), B(16, 0, 2, 4), B(20, 5, 2, 4), B(24, 0, 2, 3), G(K.Cube, 30)],
    },
    /* 21 pit hop */ { d: 4, len: 23, o: [H(4, 2), S(8), S(9), H(12, 3), S(18), S(19)] },
    /* 22 orb ladder */ { d: 4, len: 22, o: [...row(S, 4, 12), O(6, 1), O(10, 2), O(14, 2)] },
];
const MAXD = 4;

export interface Course {
    seed: number;
    rng: Rng;
    ids: number[];
    starts: number[];
    end: number;
    fixed: boolean;
}

function newCourse(seed: number): Course {
    return { seed, rng: new Rng(seed ^ 0x5eed1e), ids: [0], starts: [0], end: CHUNKS[0]!.len, fixed: false };
}

/** A course made of exactly these chunks (tests, previews). */
export function fixedCourse(ids: number[]): Course {
    const c: Course = { seed: 0, rng: new Rng(1), ids: [], starts: [], end: 0, fixed: true };
    for (const id of ids) {
        c.ids.push(id);
        c.starts.push(c.end);
        c.end += CHUNKS[id]!.len;
    }
    return c;
}

/** Grow the course until it reaches past x (cheap: chunk ids only). */
export function extend(c: Course, x: number) {
    while (!c.fixed && c.end < x + 40 && c.ids.length < MAX_CHUNKS) {
        const i = c.ids.length;
        const cap = Math.min(MAXD, Math.floor(i / 4));
        const lo = Math.max(0, cap - 2);
        const last = c.ids[i - 1];
        const pool: number[] = [];
        for (let k = 1; k < CHUNKS.length; k++) {
            const d = CHUNKS[k]!.d;
            if (d >= lo && d <= cap && k !== last) pool.push(k);
        }
        const id = c.rng.pick(pool);
        c.ids.push(id);
        c.starts.push(c.end);
        c.end += CHUNKS[id]!.len;
    }
}

// Courses are derived from the seed only; render shares them (rebuilding per frame would be waste).
const courses = new Map<number, Course>();
export function courseFor(seed: number): Course {
    seed = seed >>> 0;
    let c = courses.get(seed);
    if (!c) {
        if (courses.size >= 8) courses.clear();
        c = newCourse(seed);
        courses.set(seed, c);
    }
    return c;
}

/** Index of the chunk containing x. */
export function chunkAt(c: Course, x: number): number {
    let lo = 0;
    let hi = c.starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (c.starts[mid]! <= x) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

// ------------------------------------------------------------------ state

export interface Effect {
    k: number; // 0 orb, 1 pad, 2 gate, 3 checkpoint
    x: number;
    y: number;
    t: number;
}

export interface DashState {
    seed: number;
    course: Course;
    x: number;
    y: number;
    vy: number;
    g: number; // 1 = falls down, -1 = falls up
    mode: number; // 0 running cube, 1 flying
    ground: boolean;
    rot: number; // degrees, clockwise
    held: boolean; // Up key held
    pressT: number; // seconds a press stays live
    acc: number; // seconds not yet simulated
    dead: number; // ms of death burst left (0 = alive)
    attempts: number;
    best: number;
    cpIdx: number; // chunk index of the respawn point
    cpX: number;
    cps: number; // checkpoint gates reached
    used: number[]; // pads/orbs already used this attempt
    trail: number[];
    trailX: number;
    eff: Effect[];
    fx: string[];
}

export interface DashView {
    sd: number; // seed (the course is rebuilt from it)
    x: number; // distance, 1/100 block
    y: number; // height, 1/100 block
    r: number; // rotation, degrees 0..359
    m: number; // 0 cube, 1 flying
    f: boolean; // gravity flipped
    a: number; // attempt number
    b: number; // best distance (blocks)
    s: number; // score
    dt: number; // death burst ms left (0 = alive)
    c: number; // respawn point (blocks)
    tr: number[]; // trail heights, 1/100 block, newest first
    e: number[]; // effects: [kind, x, y, age ms] ...
}

function die(s: DashState) {
    if (s.dead) return;
    s.dead = DEATH_MS;
    s.vy = 0;
    s.fx.push("die");
}

function respawn(s: DashState) {
    s.dead = 0;
    s.x = s.cpX;
    s.y = 0;
    s.vy = 0;
    s.g = 1;
    s.mode = 0;
    s.ground = true;
    s.rot = 0;
    s.pressT = 0;
    s.acc = 0;
    s.used = [];
    s.trail = [];
    s.trailX = s.x;
    s.attempts++;
}

function addEffect(s: DashState, k: number, x: number, y: number) {
    s.eff.push({ k, x, y, t: 0 });
    if (s.eff.length > 4) s.eff.shift();
}

const overlap = (ax0: number, ay0: number, ax1: number, ay1: number, bx0: number, by0: number, bx1: number, by1: number) =>
    ax0 < bx1 && ax1 > bx0 && ay0 < by1 && ay1 > by0;

/** One fixed physics step. */
function sub(s: DashState) {
    const c = s.course;
    extend(c, s.x);
    const prevX = s.x;
    const prevY = s.y;
    s.x = Math.min(XMAX, s.x + SPEED * STEP);
    const g = s.g;
    if (s.pressT > 0) s.pressT = Math.max(0, s.pressT - STEP);

    if (s.mode === 0) {
        s.vy -= GRAV * g * STEP;
        if (s.vy * g < -FALL_MAX) s.vy = -FALL_MAX * g;
    } else {
        if (s.pressT > 0) {
            if (s.vy * g < FLAP_V) s.vy = FLAP_V * g;
            s.pressT = 0;
            s.fx.push("flap");
        }
        s.vy += (s.held ? THRUST - SHIP_G : -SHIP_G) * g * STEP;
        s.vy = Math.max(-SHIP_MAX, Math.min(SHIP_MAX, s.vy));
    }
    s.y += s.vy * STEP;

    const ci = chunkAt(c, s.x);
    const last = Math.min(c.ids.length - 1, ci + 1);
    const lo = Math.max(0, ci - 1);

    // Floor (unless over a pit) and roof.
    let pit = false;
    for (let i = lo; i <= last; i++) {
        const base = c.starts[i]!;
        for (const o of CHUNKS[c.ids[i]!]!.o) {
            if (o[0] === K.Pit && s.x + 0.2 >= base + o[1]! && s.x + 0.8 <= base + o[1]! + o[3]!) pit = true;
        }
    }
    let ground = false;
    if (!pit && s.y < 0) {
        if (prevY >= -SNAP) {
            s.y = 0;
            if (s.vy < 0) s.vy = 0;
            if (g > 0) ground = true;
        } else return die(s); // ran into the far wall of a pit
    }
    if (s.y > CEIL - 1) {
        s.y = CEIL - 1;
        if (s.vy > 0) s.vy = 0;
        if (g < 0) ground = true;
    }

    const x0 = s.x;
    const x1 = s.x + 1;
    for (let i = lo; i <= last; i++) {
        const base = c.starts[i]!;
        const objs = CHUNKS[c.ids[i]!]!.o;
        for (let j = 0; j < objs.length; j++) {
            const o = objs[j]!;
            const k = o[0]!;
            const ox = base + o[1]!;
            const oy = o[2] ?? 0;
            if (ox > x1 + 1 || ox + (o[3] ?? 1) < x0 - 1) continue;
            const y0 = s.y;
            const y1 = s.y + 1;
            switch (k) {
                case K.Block: {
                    const top = oy + o[4]!;
                    const bot = oy;
                    if (!overlap(x0, s.y, x1, s.y + 1, ox, bot, ox + o[3]!, top)) break;
                    if ((g > 0 || s.mode === 1) && s.vy <= 0 && prevY >= top - SNAP) {
                        s.y = top;
                        s.vy = 0;
                        if (g > 0) ground = true;
                    } else if ((g < 0 || s.mode === 1) && s.vy >= 0 && prevY + 1 <= bot + SNAP) {
                        s.y = bot - 1;
                        s.vy = 0;
                        if (g < 0) ground = true;
                    } else if (overlap(x0 + 0.3, s.y + 0.3, x1 - 0.3, s.y + 0.7, ox, bot, ox + o[3]!, top)) return die(s);
                    break;
                }
                case K.Spike:
                    if (overlap(x0 + 0.2, y0 + 0.2, x1 - 0.2, y1 - 0.2, ox + 0.3, oy, ox + 0.7, oy + 0.5)) return die(s);
                    break;
                case K.Hang:
                    if (overlap(x0 + 0.2, y0 + 0.2, x1 - 0.2, y1 - 0.2, ox + 0.3, oy + 0.5, ox + 0.7, oy + 1)) return die(s);
                    break;
                case K.Pad: {
                    const key = i * 64 + j;
                    if (s.used.includes(key)) break;
                    if (overlap(x0, y0, x1, y1, ox + 0.1, oy, ox + 0.9, oy + 0.3)) {
                        s.used.push(key);
                        s.vy = PAD_V * s.g;
                        ground = false;
                        s.fx.push("pad");
                        addEffect(s, 1, ox + 0.5, oy);
                    }
                    break;
                }
                case K.Orb: {
                    if (s.pressT <= 0 || ground || s.mode !== 0) break;
                    const key = i * 64 + j;
                    if (s.used.includes(key)) break;
                    if (Math.hypot(s.x + 0.5 - (ox + 0.5), s.y + 0.5 - (oy + 0.5)) < 0.95) {
                        s.used.push(key);
                        s.vy = ORB_V * s.g;
                        s.pressT = 0;
                        s.fx.push("orb");
                        addEffect(s, 0, ox + 0.5, oy + 0.5);
                    }
                    break;
                }
                case K.Flip:
                case K.Norm:
                case K.Ship:
                case K.Cube: {
                    const gx = ox + 0.5;
                    if (prevX + 0.5 < gx && s.x + 0.5 >= gx) {
                        if (k === K.Flip || k === K.Norm) {
                            const ng = k === K.Flip ? -1 : 1;
                            if (ng !== s.g) {
                                s.g = ng;
                                s.vy *= 0.5;
                                ground = false;
                            }
                        } else {
                            s.mode = k === K.Ship ? 1 : 0;
                            if (s.mode === 1) s.vy = Math.max(-4, Math.min(4, s.vy));
                        }
                        s.fx.push("portal");
                        addEffect(s, 2, gx, s.y + 0.5);
                    }
                    break;
                }
            }
        }
    }

    if (s.mode === 0 && ground && (s.pressT > 0 || s.held)) {
        s.vy = JUMP_V * s.g;
        ground = false;
        s.pressT = 0;
        s.fx.push("jump");
    }
    s.ground = ground;

    if (s.mode === 0) {
        if (ground) s.rot = Math.round(s.rot / 90) * 90;
        else s.rot += ROT_SPEED * s.g * STEP;
        s.rot = ((s.rot % 360) + 360) % 360;
    } else {
        s.rot = ((((-Math.atan2(s.vy, SPEED) * 180) / Math.PI) % 360) + 360) % 360;
    }

    if (s.y < -1.5) return die(s);

    // Checkpoint gates.
    if (ci > s.cpIdx && ci % CP_EVERY === 0) {
        s.cpIdx = ci;
        s.cpX = c.starts[ci]!;
        const n = ci / CP_EVERY;
        if (n > s.cps) {
            s.cps = n;
            s.fx.push("check");
            addEffect(s, 3, s.cpX, 0);
        }
    }
    s.best = Math.max(s.best, Math.floor(s.x));
    if (s.x >= s.trailX) {
        s.trail.unshift(s.y);
        if (s.trail.length > TRAIL) s.trail.pop();
        s.trailX = s.x + TRAIL_GAP;
    }
}

/** Start a run on a given course (tests use fixed courses). */
export function initOn(course: Course): DashState {
    const s: DashState = {
        seed: course.seed,
        course,
        x: 0,
        y: 0,
        vy: 0,
        g: 1,
        mode: 0,
        ground: true,
        rot: 0,
        held: false,
        pressT: 0,
        acc: 0,
        dead: 0,
        attempts: 0,
        best: 0,
        cpIdx: 0,
        cpX: 0,
        cps: 0,
        used: [],
        trail: [],
        trailX: 0,
        eff: [],
        fx: [],
    };
    respawn(s);
    return s;
}

function press(s: DashState) {
    if (!s.dead) s.pressT = BUFFER;
}

// ------------------------------------------------------------------ sounds

const sounds: SoundTable = {
    jump: [{ f: 440, to: 880, d: 0.07, w: "square", v: 0.1 }],
    flap: [{ f: 200, to: 320, d: 0.05, w: "triangle", v: 0.12 }],
    orb: [
        { f: 660, to: 1320, d: 0.09, w: "sine", v: 0.2 },
        { f: 1320, d: 0.07, w: "triangle", v: 0.1, at: 0.06 },
    ],
    pad: [{ f: 300, to: 1200, d: 0.13, w: "sawtooth", v: 0.1 }],
    portal: [
        { f: 220, to: 880, d: 0.16, w: "sine", v: 0.18 },
        { f: 880, to: 440, d: 0.12, w: "triangle", v: 0.1, at: 0.12 },
    ],
    die: [
        { f: 2000, to: 200, d: 0.3, noise: true, v: 0.3 },
        { f: 330, to: 55, d: 0.3, w: "sawtooth", v: 0.14 },
    ],
    check: [
        { f: 784, d: 0.08, w: "square", v: 0.1 },
        { f: 988, d: 0.08, w: "square", v: 0.1, at: 0.08 },
        { f: 1319, d: 0.14, w: "square", v: 0.1, at: 0.16 },
    ],
};

// ------------------------------------------------------------------ drawing

const U = 80; // px per block
const PX = 240; // player's left edge on screen
const FY = 840; // floor line on screen
const CY = FY - CEIL * U; // roof line on screen

// Section palettes (change at every checkpoint): sky top, sky bottom, neon, ground.
const SECTIONS = [
    ["#12043a", "#3a0b5e", "#ff3df2", "#1d0638"],
    ["#031a3a", "#0b4a6e", "#2ef6ff", "#04203a"],
    ["#1d0a00", "#5c1f05", "#ffb52e", "#2a0f02"],
    ["#04240f", "#0d5a33", "#7dff4a", "#03200d"],
    ["#2a0416", "#6a0f3a", "#ff4f8b", "#2a0414"],
    ["#0a0a2e", "#25307a", "#9d8bff", "#0b0b30"],
] as const;
const CUBE_FACE = "#c6ff3d";
const CUBE_EDGE = "#2b0a4a";
const SPIKE_FILL = "#0a0418";
const GATE_COLS = ["#3df2ff", "#ffd23d", "#ff5ae0", "#7dff4a"]; // flip, normal, ship, cube
const EFFECT_COLS = ["#ffe94d", "#ffd23d", "#ffffff", "#7dff4a"];

// Parallax squares (constant).
const DECO: number[] = [];
{
    const r = new Rng(4242);
    for (let i = 0; i < 12; i++) DECO.push(r.range(0, 2000), r.range(CY + 40, FY - 60), r.range(30, 110), r.range(0, 90));
}

function trailColor(av: Avatar | undefined): string {
    if (!av) return "#3df2ff";
    const a = avatarAccent(av);
    if (a !== "#000000" && a !== "#3a3a4a") return a;
    const bg = AVATAR_COLORS[av.bg] ?? "#ffffff";
    return bg === "#3a3a4a" ? "#ffffff" : bg;
}

function drawSpike(ctx: CanvasRenderingContext2D, sx: number, sy: number, down: boolean, neon: string, tile: boolean) {
    ctx.beginPath();
    if (down) {
        ctx.moveTo(sx + 4, sy - U);
        ctx.lineTo(sx + U - 4, sy - U);
        ctx.lineTo(sx + U / 2, sy - 6);
    } else {
        ctx.moveTo(sx + 4, sy);
        ctx.lineTo(sx + U - 4, sy);
        ctx.lineTo(sx + U / 2, sy - U + 6);
    }
    ctx.closePath();
    ctx.fillStyle = tile ? neon : SPIKE_FILL;
    ctx.fill();
    if (!tile) {
        ctx.strokeStyle = neon;
        ctx.lineWidth = 4;
        ctx.stroke();
    }
}

function drawBlock(ctx: CanvasRenderingContext2D, sx: number, sy: number, w: number, h: number, neon: string, dark: string, tile: boolean) {
    const W = w * U;
    const Hh = h * U;
    ctx.fillStyle = tile ? neon : dark;
    ctx.fillRect(sx, sy - Hh, W, Hh);
    if (tile) return;
    ctx.strokeStyle = neon;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 2;
    for (let i = 0; i < Math.min(w, 12); i++) {
        for (let j = 0; j < Math.min(h, 12); j++) ctx.strokeRect(sx + i * U + 16, sy - (j + 1) * U + 16, U - 32, U - 32);
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 5;
    ctx.strokeRect(sx + 2, sy - Hh + 2, W - 4, Hh - 4);
}

function drawCube(ctx: CanvasRenderingContext2D, fill: string | CanvasPattern, edge: string, s: number, tile: boolean) {
    ctx.fillStyle = fill;
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.strokeStyle = edge;
    ctx.lineWidth = tile ? 8 : 6;
    ctx.strokeRect(-s / 2 + 3, -s / 2 + 3, s - 6, s - 6);
    if (tile) return;
    ctx.lineWidth = 4;
    ctx.strokeRect(-s * 0.2, -s * 0.2, s * 0.4, s * 0.4);
}

function drawShip(ctx: CanvasRenderingContext2D, fill: string | CanvasPattern, edge: string, tile: boolean, t: number) {
    // Flame
    if (!tile) {
        const fl = 18 + Math.sin(t / 40) * 8;
        ctx.fillStyle = "#ffb52e";
        ctx.beginPath();
        ctx.moveTo(-U * 0.6, -8);
        ctx.lineTo(-U * 0.6 - fl, 0);
        ctx.lineTo(-U * 0.6, 8);
        ctx.fill();
    }
    // Small cube rider
    ctx.save();
    ctx.translate(-4, -U * 0.32);
    drawCube(ctx, fill, edge, U * 0.42, true);
    ctx.restore();
    // Hull
    ctx.beginPath();
    ctx.moveTo(-U * 0.62, -U * 0.12);
    ctx.lineTo(U * 0.2, -U * 0.18);
    ctx.lineTo(U * 0.68, U * 0.08);
    ctx.lineTo(U * 0.3, U * 0.3);
    ctx.lineTo(-U * 0.62, U * 0.3);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = tile ? 8 : 5;
    ctx.stroke();
}

function clampN(v: unknown, lo: number, hi: number, d = 0): number {
    return typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
}

// ------------------------------------------------------------------ game

export const dash: SoloGame<DashState, DashView> = {
    id: "dash",
    label: "Beat dash",
    kind: "solo",
    timeLimitSec: 150,
    help: "Tap / Space / Up: jump · hold Up to keep jumping · tap to fly up",
    sounds,

    init(seed) {
        return initOn(courseFor(seed));
    },

    input(s, ev: Input) {
        switch (ev.k) {
            case "act":
            case "act2":
                press(s);
                break;
            case "dir":
                if (ev.d === "up") {
                    press(s);
                    if (ev.src === "key") s.held = true;
                }
                break;
            case "dirUp":
                if (ev.d === "up") s.held = false;
                break;
        }
    },

    step(s, dt) {
        dt = Math.max(0, Math.min(50, Number.isFinite(dt) ? dt : 0));
        for (const e of s.eff) e.t += dt;
        s.eff = s.eff.filter((e) => e.t < EFFECT_MS);
        if (s.dead > 0) {
            s.dead -= dt;
            if (s.dead <= 0) respawn(s);
            return;
        }
        s.acc += dt / 1000;
        while (s.acc >= STEP) {
            s.acc -= STEP;
            sub(s);
            if (s.dead) {
                s.acc = 0;
                break;
            }
        }
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => s.best + s.cps * CP_BONUS,
    over: () => false,

    view(s) {
        const r = Math.round;
        const cy = (y: number) => Math.max(-300, Math.min(1100, r(y * 100)));
        const e: number[] = [];
        for (const x of s.eff) e.push(x.k, Math.max(0, r(x.x * 100)), cy(x.y), Math.min(EFFECT_MS, r(x.t)));
        return {
            sd: s.seed >>> 0,
            x: r(s.x * 100),
            y: cy(s.y),
            r: r(s.rot) % 360,
            m: s.mode,
            f: s.g < 0,
            a: Math.min(1e6, s.attempts),
            b: s.best,
            s: s.best + s.cps * CP_BONUS,
            dt: Math.max(0, Math.min(DEATH_MS, r(s.dead))),
            c: r(s.cpX),
            tr: s.trail.map(cy),
            e,
        };
    },

    preview() {
        // Mid-air over the orb bridge, gate and checkpoint ahead.
        const seed = 2026;
        const c = courseFor(seed);
        extend(c, 400);
        let x = 24;
        for (let i = 1; i < c.ids.length; i++) {
            if (c.ids[i] === 9) {
                x = c.starts[i]! + 5.6;
                break;
            }
        }
        const X = Math.round(x * 100);
        return {
            sd: seed,
            x: X,
            y: 205,
            r: 60,
            m: 0,
            f: false,
            a: 7,
            b: Math.floor(x) + 31,
            s: Math.floor(x) + 31,
            dt: 0,
            c: 0,
            tr: [190, 165, 130, 85, 35, 0, 0, 0],
            e: [],
        };
    },

    render(ctx, v, { t, tile, av }) {
        const course = courseFor(clampN(v.sd, 0, 0xffffffff));
        const px = clampN(v.x, 0, XMAX * 100) / 100;
        const py = clampN(v.y, -300, 1100) / 100;
        extend(course, px);
        const cam = px - PX / U;
        const sx = (wx: number) => (wx - cam) * U;
        const sy = (wy: number) => FY - wy * U;
        const ci = chunkAt(course, px);
        const pal = SECTIONS[Math.floor(ci / CP_EVERY) % SECTIONS.length]!;
        const neon = pal[2];
        const beat = px / BEAT_BLOCKS;
        const pulse = Math.pow(1 - (beat - Math.floor(beat)), 3);

        // Sky
        if (tile) {
            ctx.fillStyle = pal[0];
            ctx.fillRect(0, 0, 1000, 1000);
        } else {
            const g = ctx.createLinearGradient(0, CY, 0, FY);
            g.addColorStop(0, pal[0]);
            g.addColorStop(1, pal[1]);
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 1000, 1000);
            ctx.globalAlpha = 0.1 * pulse;
            ctx.fillStyle = neon;
            ctx.fillRect(0, CY, 1000, FY - CY);
            ctx.globalAlpha = 1;
            // Parallax squares
            ctx.strokeStyle = neon;
            ctx.lineWidth = 3;
            for (let i = 0; i < DECO.length; i += 4) {
                const size = DECO[i + 2]! * (1 + 0.08 * pulse);
                let x = (DECO[i]! - cam * U * 0.25) % 2000;
                if (x < 0) x += 2000;
                x -= 300;
                ctx.save();
                ctx.globalAlpha = 0.18;
                ctx.translate(x, DECO[i + 1]!);
                ctx.rotate(((DECO[i + 3]! + beat * 9) * Math.PI) / 180);
                ctx.strokeRect(-size / 2, -size / 2, size, size);
                ctx.restore();
            }
        }

        // Ground and roof
        ctx.fillStyle = pal[3];
        ctx.fillRect(0, FY, 1000, 1000 - FY);
        ctx.fillRect(0, 0, 1000, CY);
        if (!tile) {
            ctx.strokeStyle = neon;
            ctx.globalAlpha = 0.25 + 0.25 * pulse;
            ctx.lineWidth = 2;
            const off = ((cam % 2) + 2) % 2;
            for (let i = -1; i < 8; i++) {
                const x = (i * 2 - off) * U;
                ctx.beginPath();
                ctx.moveTo(x, FY);
                ctx.lineTo(x - 60, 1000);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }

        // Visible chunks
        const first = chunkAt(course, cam - 1);
        const right = cam + 1000 / U + 1;
        let shown = 0;
        for (let i = first; i < course.ids.length && course.starts[i]! < right && shown < 6; i++, shown++) {
            const base = course.starts[i]!;
            for (const o of CHUNKS[course.ids[i]!]!.o) {
                if (o[0] === K.Pit) {
                    const x0 = sx(base + o[1]!);
                    ctx.fillStyle = "#000000";
                    ctx.fillRect(x0, FY - 2, o[3]! * U, 1000 - FY + 2);
                    if (!tile) {
                        ctx.fillStyle = neon;
                        ctx.globalAlpha = 0.25 + 0.3 * pulse;
                        ctx.fillRect(x0, 990, o[3]! * U, 10);
                        ctx.globalAlpha = 1;
                    }
                }
            }
            if (i > 0 && i % CP_EVERY === 0) {
                const x = sx(base) + U / 2;
                ctx.globalAlpha = 0.4;
                ctx.fillStyle = "#7dff4a";
                ctx.fillRect(x - 3, CY, 6, FY - CY);
                ctx.globalAlpha = 1;
                ctx.beginPath();
                ctx.moveTo(x, FY - 40);
                ctx.lineTo(x + 24, FY - 16);
                ctx.lineTo(x, FY + 8);
                ctx.lineTo(x - 24, FY - 16);
                ctx.closePath();
                ctx.fillStyle = "#7dff4a";
                ctx.fill();
            }
        }
        // Floor / roof neon lines (over pit edges)
        ctx.fillStyle = neon;
        ctx.globalAlpha = tile ? 1 : 0.7 + 0.3 * pulse;
        ctx.fillRect(0, FY - 3, 1000, tile ? 8 : 5 + 3 * pulse);
        ctx.fillRect(0, CY - 2, 1000, tile ? 8 : 5);
        ctx.globalAlpha = 1;
        shown = 0;
        for (let i = first; i < course.ids.length && course.starts[i]! < right && shown < 6; i++, shown++) {
            const base = course.starts[i]!;
            for (const o of CHUNKS[course.ids[i]!]!.o) {
                if (o[0] === K.Pit) {
                    ctx.fillStyle = "#000000";
                    ctx.fillRect(sx(base + o[1]!) + 2, FY - 4, o[3]! * U - 4, 12);
                }
            }
        }

        // Best-distance marker
        const best = clampN(v.b, 0, XMAX);
        if (best > px + 1.5 && best < right && !tile) {
            const x = sx(best + 1);
            ctx.globalAlpha = 0.5;
            ctx.fillStyle = "#ffffff";
            for (let y = CY; y < FY; y += 40) ctx.fillRect(x - 2, y, 4, 22);
            ctx.globalAlpha = 1;
            text(ctx, "BEST", x, CY + 30, 18, "#ffffff");
        }

        // Attempt counter, written into the world at the respawn point
        const cpx = clampN(v.c, 0, XMAX);
        if (cpx + 12 > cam && !tile) {
            ctx.globalAlpha = 0.85;
            text(ctx, `ATTEMPT ${Math.floor(clampN(v.a, 0, 1e6))}`, sx(cpx + 6), sy(5.5), 44, "#ffffff", "center", 14);
            ctx.globalAlpha = 1;
        }

        // Objects
        shown = 0;
        for (let i = first; i < course.ids.length && course.starts[i]! < right && shown < 6; i++, shown++) {
            const base = course.starts[i]!;
            for (const o of CHUNKS[course.ids[i]!]!.o) {
                const k = o[0]!;
                const x = sx(base + o[1]!);
                if (x < -U * 13 || x > 1000 + U) continue;
                const y = sy(o[2] ?? 0);
                switch (k) {
                    case K.Spike:
                        drawSpike(ctx, x, y, false, neon, tile);
                        break;
                    case K.Hang:
                        drawSpike(ctx, x, y, true, neon, tile);
                        break;
                    case K.Block:
                        drawBlock(ctx, x, y, o[3]!, o[4]!, neon, pal[3], tile);
                        break;
                    case K.Pad:
                        ctx.fillStyle = "#ffd23d";
                        ctx.beginPath();
                        ctx.ellipse(x + U / 2, y, U * 0.42, U * (0.18 + 0.06 * pulse), 0, Math.PI, 0);
                        ctx.fill();
                        break;
                    case K.Orb: {
                        const cx = x + U / 2;
                        const cy = y - U / 2;
                        ctx.strokeStyle = "#ffe94d";
                        ctx.lineWidth = tile ? 10 : 6;
                        ctx.beginPath();
                        ctx.arc(cx, cy, U * (0.36 + 0.06 * pulse), 0, Math.PI * 2);
                        ctx.stroke();
                        ctx.fillStyle = "#ffe94d";
                        ctx.beginPath();
                        ctx.arc(cx, cy, U * 0.2, 0, Math.PI * 2);
                        ctx.fill();
                        break;
                    }
                    case K.Flip:
                    case K.Norm:
                    case K.Ship:
                    case K.Cube: {
                        const col = GATE_COLS[k - K.Flip]!;
                        const gx = x + U / 2;
                        const gy = (CY + FY) / 2;
                        ctx.strokeStyle = col;
                        ctx.lineWidth = tile ? 14 : 8;
                        ctx.beginPath();
                        ctx.ellipse(gx, gy, U * 0.45, (FY - CY) / 2 - 10, 0, 0, Math.PI * 2);
                        ctx.stroke();
                        if (!tile) {
                            ctx.globalAlpha = 0.2 + 0.2 * pulse;
                            ctx.fillStyle = col;
                            ctx.fill();
                            ctx.globalAlpha = 1;
                            // Icon: arrow up / arrow down / wedge / square
                            ctx.fillStyle = col;
                            ctx.beginPath();
                            if (k === K.Flip || k === K.Norm) {
                                const d = k === K.Flip ? -1 : 1;
                                ctx.moveTo(gx - 18, gy - 10 * d);
                                ctx.lineTo(gx + 18, gy - 10 * d);
                                ctx.lineTo(gx, gy + 16 * d);
                            } else if (k === K.Ship) {
                                ctx.moveTo(gx - 18, gy - 14);
                                ctx.lineTo(gx + 20, gy);
                                ctx.lineTo(gx - 18, gy + 14);
                            } else ctx.rect(gx - 14, gy - 14, 28, 28);
                            ctx.fill();
                        }
                        break;
                    }
                }
            }
        }

        // Effects
        for (let i = 0; i + 3 < Math.min(v.e.length, 16); i += 4) {
            const k = Math.floor(clampN(v.e[i], 0, 3));
            const ex = sx(clampN(v.e[i + 1], 0, XMAX * 100) / 100);
            const ey = sy(clampN(v.e[i + 2], -300, 1100) / 100);
            const age = clampN(v.e[i + 3], 0, EFFECT_MS) / EFFECT_MS;
            ctx.globalAlpha = 1 - age;
            ctx.strokeStyle = EFFECT_COLS[k]!;
            ctx.lineWidth = tile ? 10 : 6;
            if (k === 2 || k === 3) {
                ctx.fillStyle = EFFECT_COLS[k]!;
                ctx.globalAlpha = (1 - age) * 0.3;
                ctx.fillRect(k === 3 ? 0 : ex - U, CY, k === 3 ? 1000 : 2 * U, FY - CY);
            } else {
                ctx.beginPath();
                ctx.arc(ex, ey, U * (0.4 + age * 1.2), 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }

        // Player
        const dead = clampN(v.dt, 0, DEATH_MS);
        const pcx = PX + U / 2;
        const pcy = sy(py + 0.5);
        const trCol = trailColor(av);
        if (!dead) {
            const tr = Array.isArray(v.tr) ? v.tr : [];
            const n = Math.min(TRAIL, tr.length);
            ctx.fillStyle = trCol;
            for (let i = 0; i < n; i++) {
                const ty = sy(clampN(tr[i], -300, 1100) / 100 + 0.5);
                const size = U * (0.42 - i * 0.045);
                ctx.globalAlpha = 0.55 - i * 0.06;
                ctx.fillRect(pcx - (i + 1) * TRAIL_GAP * U - size / 2, ty - size / 2, size, size);
            }
            ctx.globalAlpha = 1;
            const fill = av ? (tile ? (AVATAR_COLORS[av.bg] ?? CUBE_FACE) : avatarFill(ctx, av, 20)) : CUBE_FACE;
            const edge = av ? avatarAccent(av) : CUBE_EDGE;
            ctx.save();
            ctx.translate(pcx, pcy);
            ctx.rotate((clampN(v.r, 0, 359) * Math.PI) / 180);
            if (v.f && v.m === 1) ctx.scale(1, -1);
            if (!tile) {
                ctx.shadowColor = trCol;
                ctx.shadowBlur = 24;
            }
            if (v.m === 1) drawShip(ctx, fill, edge, tile, t);
            else drawCube(ctx, fill, edge, U, tile);
            ctx.restore();
        } else {
            // Burst: shards fly out from where the player was.
            const p = 1 - dead / DEATH_MS;
            ctx.fillStyle = trCol;
            for (let i = 0; i < 14; i++) {
                const ang = (i / 14) * Math.PI * 2 + i * 0.7;
                const d = p * U * (2 + (i % 4));
                const size = U * 0.28 * (1 - p);
                ctx.fillRect(pcx + Math.cos(ang) * d - size / 2, pcy + Math.sin(ang) * d - size / 2, size, size);
            }
            ctx.globalAlpha = Math.max(0, 0.5 - p);
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 8;
            ctx.beginPath();
            ctx.arc(pcx, pcy, U * (0.5 + p * 3), 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
        }

        // HUD (in the roof band)
        const dist = Math.floor(px);
        text(ctx, String(dist), 30, CY / 2, tile ? 64 : 40, "#ffffff", "left");
        text(ctx, `BEST ${Math.floor(best)}`, av ? 880 : 970, CY / 2, tile ? 44 : 28, neon, "right");
        if (!tile) {
            // Progress to the next checkpoint gate
            const cpi = Math.floor(ci / CP_EVERY) * CP_EVERY;
            const nxt = Math.min(course.ids.length - 1, cpi + CP_EVERY);
            const a = course.starts[cpi]!;
            const b = course.starts[nxt]! > a ? course.starts[nxt]! : a + 1;
            const p = Math.max(0, Math.min(1, (px - a) / (b - a)));
            ctx.fillStyle = "rgba(255,255,255,0.15)";
            ctx.fillRect(330, CY / 2 - 8, 340, 16);
            ctx.fillStyle = neon;
            ctx.fillRect(330, CY / 2 - 8, 340 * p, 16);
        }
        if (av) {
            if (tile) {
                ctx.fillStyle = AVATAR_COLORS[av.bg] ?? "#fff";
                ctx.beginPath();
                ctx.arc(945, CY / 2, 40, 0, Math.PI * 2);
                ctx.fill();
            } else drawAvatar(ctx, av, 945, CY / 2, 34);
        }
        if (!tile) scanlines(ctx, 0.06);
    },
};
