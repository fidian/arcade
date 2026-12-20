// One-tap flyer. A round puffball in the player's badge colors drifts right at a slowly
// rising speed. Gravity pulls it down; every tap gives it an upward puff. Fly through the
// gaps between crystal columns: one point per gap, +3 for a gem floating inside a gap.
// Touching a column, the ground or the sky ceiling ends the run after a short tumble.
// The course (gap heights, gap sizes, gems) comes from the seed, so everybody with the
// same seed flies the same course. Physics uses a fixed timestep with an accumulator.
import { AVATAR_COLORS, avatarAccent, avatarFill, type Avatar } from "../../avatar";
import { FONT, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";

// ------------------------------------------------------------------ tuning (world units = px)

export const STEP = 1 / 120; // fixed physics step, seconds
export const G = 2200; // gravity, px/s^2
export const FLAP_V = -720; // upward impulse (sets vertical speed)
export const FALL_MAX = 950;
export const R = 26; // puffball radius
const HIT_R = R - 4; // a little forgiveness on collisions
export const GY = 880; // ground line
export const START_Y = 430;
export const BX = 280; // the puffball's screen x
export const FIRST = 620; // world x of the first column's left edge
export const SP = 340; // column spacing (left edge to left edge)
export const W = 112; // column width
export const SPEED0 = 250; // px/s at the start
export const SPEED_MAX = 400;
const SPEED_UP = 0.006; // extra px/s per px travelled
export const GAP0 = 290; // first gap size
export const GAP_MIN = 205; // gap floor
const GAP_SHRINK = 3; // px smaller per column
const MARGIN = 70; // keep gaps this far from the ceiling and the ground
const MAXD = 160; // largest change of gap centre from one column to the next
export const GEM_R = 18;
export const GEM_PTS = 3;
const GEM_FROM = 3; // no gems in the first columns
const GEM_CHANCE = 0.22;
export const DEATH_MS = 900;
export const XMAX = 9_900_000;
export const MAX_COLS = 30_000; // the course repeats after this many columns (hours of play)
export const SCORE_MAX = 120_000; // above anything reachable before XMAX
const SKIP_ACT_MS = 400;

export const speedAt = (x: number) => Math.min(SPEED_MAX, SPEED0 + Math.max(0, x) * SPEED_UP);
export const gapAt = (i: number) => Math.max(GAP_MIN, GAP0 - GAP_SHRINK * i);
export const colX = (i: number) => FIRST + i * SP;

// ------------------------------------------------------------------ course

export interface Course {
    seed: number;
    rng: Rng;
    c: number[]; // gap centre y per column
    gem: number[]; // gem y per column, -1 = none
}

function newCourse(seed: number): Course {
    return { seed, rng: new Rng(seed ^ 0xf1a9b0b), c: [], gem: [] };
}

/** Grow the course to cover column i (cheap: two numbers per column). */
export function ensure(c: Course, i: number) {
    i = Math.min(MAX_COLS - 1, i);
    while (c.c.length <= i) {
        const k = c.c.length;
        const gap = gapAt(k);
        const lo = MARGIN + gap / 2;
        const hi = GY - MARGIN - gap / 2;
        const prev = k ? c.c[k - 1]! : (lo + hi) / 2;
        const d = Math.min(MAXD, 70 + 15 * k);
        const a = Math.max(lo, prev - d);
        const b = Math.min(hi, prev + d);
        const y = Math.round(c.rng.range(a, b));
        const roll = c.rng.next();
        const off = c.rng.range(-0.26, 0.26) * gap;
        c.c.push(y);
        c.gem.push(k >= GEM_FROM && roll < GEM_CHANCE ? Math.round(y + off) : -1);
    }
}

const wrap = (i: number) => ((i % MAX_COLS) + MAX_COLS) % MAX_COLS;
export function centerOf(c: Course, i: number): number {
    ensure(c, wrap(i));
    return c.c[wrap(i)]!;
}
export function gemOf(c: Course, i: number): number {
    ensure(c, wrap(i));
    return c.gem[wrap(i)]!;
}
export const gapOf = (i: number) => gapAt(wrap(i));

// Courses come from the seed only; render shares them (rebuilding per frame would be waste).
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

/** Columns whose centre the puffball has passed at world x. */
export const passedAt = (x: number) => Math.max(0, Math.floor((x - FIRST - W / 2) / SP) + 1);

// ------------------------------------------------------------------ state

export interface FlapState {
    seed: number;
    course: Course;
    started: boolean;
    x: number;
    y: number;
    vy: number;
    flap: boolean; // a press waiting for the next physics step
    acc: number; // seconds not yet simulated
    passed: number;
    gems: number;
    gc: number; // column of the last gem collected (-1 none)
    dead: number; // ms since the crash (0 = flying)
    skipAct: number; // ms during which an `act` is the end of a touch already used
    fx: string[];
}

export interface FlapView {
    sd: number; // seed (the course is rebuilt from it)
    x: number; // scroll: puffball world x, px
    y: number; // puffball centre y, px
    v: number; // vertical speed, px/s
    s: number; // score
    dt: number; // ms since the crash (0 = flying)
    gc: number; // column of the last gem collected (-1 none)
    gh: number[]; // tutorial ghost: world x of up to 3 upcoming flaps (empty in play)
}

export function score(s: FlapState) {
    return s.passed + s.gems * GEM_PTS;
}

function crash(s: FlapState) {
    if (s.dead) return;
    s.dead = 1;
    s.y = Math.max(R, Math.min(GY - R, s.y));
    s.vy = Math.min(s.vy, -260); // a little hop before the tumble
    s.flap = false;
    s.fx.push("hit");
}

/** Circle against an axis-aligned rectangle. */
function hits(cx: number, cy: number, r: number, x0: number, y0: number, x1: number, y1: number) {
    const dx = cx - Math.max(x0, Math.min(x1, cx));
    const dy = cy - Math.max(y0, Math.min(y1, cy));
    return dx * dx + dy * dy < r * r;
}

/** One fixed physics step. */
export function sub(s: FlapState) {
    if (s.dead) {
        s.vy = Math.min(FALL_MAX, s.vy + G * STEP);
        s.y += s.vy * STEP;
        if (s.y < R) {
            s.y = R;
            s.vy = 0;
        }
        if (s.y > GY - R) {
            s.y = GY - R;
            s.vy = 0;
        }
        return;
    }
    if (!s.started) return;
    if (s.flap) {
        s.vy = FLAP_V;
        s.flap = false;
        s.fx.push("flap");
    }
    s.vy = Math.min(FALL_MAX, s.vy + G * STEP);
    s.y += s.vy * STEP;
    s.x = Math.min(XMAX, s.x + speedAt(s.x) * STEP);

    // Points: one per column centre passed.
    const p = passedAt(s.x);
    if (p > s.passed) {
        s.passed = p;
        s.fx.push("point");
    }

    // Gems and columns near the puffball.
    const c = s.course;
    const i0 = Math.max(0, Math.floor((s.x - R - W - FIRST) / SP));
    for (let i = i0; i <= i0 + 1; i++) {
        const x0 = colX(i);
        if (x0 > s.x + R) break;
        const gy = gemOf(c, i);
        if (gy >= 0 && i > s.gc && Math.hypot(s.x - (x0 + W / 2), s.y - gy) < R + GEM_R) {
            s.gc = i;
            s.gems++;
            s.fx.push("gem");
        }
        const cy = centerOf(c, i);
        const h = gapOf(i) / 2;
        if (hits(s.x, s.y, HIT_R, x0, -1000, x0 + W, cy - h) || hits(s.x, s.y, HIT_R, x0, cy + h, x0 + W, 2000)) return crash(s);
    }
    if (s.y + R >= GY) {
        s.y = GY - R;
        return crash(s);
    }
    if (s.y - R <= 0) {
        s.y = R;
        return crash(s);
    }
}

export function initState(seed: number): FlapState {
    return {
        seed: seed >>> 0,
        course: courseFor(seed),
        started: false,
        x: 0,
        y: START_Y,
        vy: 0,
        flap: false,
        acc: 0,
        passed: 0,
        gems: 0,
        gc: -1,
        dead: 0,
        skipAct: 0,
        fx: [],
    };
}

export function press(s: FlapState) {
    if (s.dead) return;
    s.started = true;
    s.flap = true;
}

/**
 * A simple autopilot: puff whenever the puffball sinks below a point a little under the
 * middle of the gap ahead. Used for the tutorial ghost and the preview, not for scoring.
 */
export function autoWants(s: FlapState): boolean {
    const i = Math.max(0, Math.floor((s.x - R - W - FIRST) / SP) + 1);
    const target = centerOf(s.course, i) + gapOf(i) * 0.16;
    return s.vy > -60 && s.y > target;
}

/** World x of the next `n` autopilot flaps from state s (s is not changed). */
export function planFlaps(s: FlapState, n: number, firstNow = false): number[] {
    const c: FlapState = { ...s, fx: [], started: true };
    const out: number[] = [];
    if (firstNow) {
        out.push(Math.round(c.x));
        c.flap = true;
    }
    for (let k = 0; k < 600 && out.length < n && !c.dead; k++) {
        if (!c.flap && autoWants(c)) {
            c.flap = true;
            out.push(Math.round(c.x));
        }
        sub(c);
    }
    return out;
}

// Tutorial flaps from the start of each seed (shown while waiting for the first tap).
const starts = new Map<number, number[]>();
function startGhost(seed: number): number[] {
    let g = starts.get(seed);
    if (!g) {
        if (starts.size >= 8) starts.clear();
        g = planFlaps(initState(seed), 3, true);
        starts.set(seed, g);
    }
    return g;
}

// ------------------------------------------------------------------ sounds

const sounds: SoundTable = {
    flap: [
        { f: 520, to: 880, d: 0.06, w: "triangle", v: 0.14 },
        { f: 900, to: 1400, d: 0.04, noise: true, v: 0.04, at: 0.01 },
    ],
    point: [
        { f: 988, d: 0.05, w: "square", v: 0.08 },
        { f: 1319, d: 0.08, w: "square", v: 0.08, at: 0.05 },
    ],
    gem: [
        { f: 1046, to: 1568, d: 0.07, w: "sine", v: 0.18 },
        { f: 1568, d: 0.06, w: "triangle", v: 0.12, at: 0.07 },
        { f: 2093, d: 0.1, w: "sine", v: 0.1, at: 0.13 },
    ],
    hit: [
        { f: 1800, to: 150, d: 0.25, noise: true, v: 0.3 },
        { f: 260, to: 60, d: 0.35, w: "sawtooth", v: 0.14 },
    ],
};

// ------------------------------------------------------------------ drawing

const DAY_LEN = 18000; // px of travel from day to dusk and back

// Day and dusk palettes: sky top, sky bottom, far peaks, near hills, ground, ground stripe.
const DAY = ["#4fb4ff", "#c4ecff", "#8fb7e6", "#58c27a", "#e8c77a", "#d6ae5c"];
const DUSK = ["#2a1b5c", "#ff8a5c", "#5a3f7a", "#2f5a5a", "#8a5a4a", "#734638"];
const CRYSTAL = ["#c79bff", "#9a5cf0", "#5b2aa8", "#f6ecff"]; // amethyst: light, mid, dark, shine
const BODY = "#ff7a8a"; // coral puffball when there is no badge
const EDGE = "#4a2a10";
const GEM_COL = "#ff5fd2";

function hex(c: string): number[] {
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const DAY_RGB = DAY.map(hex);
const DUSK_RGB = DUSK.map(hex);
function mix(i: number, p: number): string {
    const a = DAY_RGB[i]!;
    const b = DUSK_RGB[i]!;
    const ch = (k: number) => Math.round(a[k]! + (b[k]! - a[k]!) * p);
    return `rgb(${ch(0)},${ch(1)},${ch(2)})`;
}

// Fixed scenery tables (repeat across the parallax period).
const PEAKS: number[] = []; // x, height pairs over 1600 px
const CLOUDS: number[] = []; // x, y, size over 1800 px
const HILLS: number[] = []; // x, radius over 1400 px
const STARS: number[] = []; // x, y
{
    const r = new Rng(7071);
    for (let x = 0; x < 1600; x += 160) PEAKS.push(x, r.range(120, 260));
    for (let i = 0; i < 5; i++) CLOUDS.push(i * 360 + r.range(0, 160), r.range(110, 420), r.range(40, 75));
    for (let x = 0; x < 1400; x += 200) HILLS.push(x + r.range(-30, 30), r.range(110, 170));
    for (let i = 0; i < 40; i++) STARS.push(r.range(0, 1000), r.range(0, 520));
}

function clampN(v: unknown, lo: number, hi: number, d = 0): number {
    return typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

function drawSky(ctx: CanvasRenderingContext2D, x: number, p: number, tile: boolean, t: number) {
    if (tile) {
        ctx.fillStyle = mix(0, p * 0.8);
        ctx.fillRect(0, 0, 1000, GY);
    } else {
        const g = ctx.createLinearGradient(0, 0, 0, GY);
        g.addColorStop(0, mix(0, p));
        g.addColorStop(1, mix(1, p));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 1000, GY);
        // Stars come out at dusk.
        if (p > 0.4) {
            ctx.fillStyle = "#ffffff";
            for (let i = 0; i < STARS.length; i += 2) {
                ctx.globalAlpha = (p - 0.4) * 1.6 * (0.5 + 0.5 * Math.sin(t / 400 + i));
                ctx.fillRect(mod(STARS[i]! - x * 0.02, 1000), STARS[i + 1]!, 3, 3);
            }
            ctx.globalAlpha = 1;
        }
    }
    // Sun sinking (and reddening) toward dusk.
    const sy = 170 + p * 420;
    ctx.fillStyle = p < 0.5 ? "#fff3b0" : "#ffb070";
    if (!tile) {
        ctx.globalAlpha = 0.25;
        ctx.beginPath();
        ctx.arc(760, sy, 95, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(760, sy, 62, 0, Math.PI * 2);
    ctx.fill();

    // Far peaks (slowest layer).
    ctx.fillStyle = mix(2, p);
    ctx.beginPath();
    ctx.moveTo(0, GY);
    const off = mod(x * 0.1, 1600);
    for (let k = -1; k < 9; k++) {
        const j = mod(k + Math.floor(off / 160), 10);
        const px = k * 160 - mod(off, 160);
        ctx.lineTo(px, GY - 140 - PEAKS[j * 2 + 1]!);
        ctx.lineTo(px + 80, GY - 110 - PEAKS[j * 2 + 1]! * 0.5);
    }
    ctx.lineTo(1100, GY);
    ctx.closePath();
    ctx.fill();

    // Clouds.
    if (!tile) {
        ctx.fillStyle = p < 0.5 ? "#ffffff" : "#ffd2c2";
        ctx.globalAlpha = 0.85;
        for (let i = 0; i < CLOUDS.length; i += 3) {
            const cx = mod(CLOUDS[i]! - x * 0.25, 1800) - 200;
            const cy = CLOUDS[i + 1]!;
            const s = CLOUDS[i + 2]!;
            ctx.beginPath();
            ctx.ellipse(cx, cy, s * 1.6, s * 0.55, 0, 0, Math.PI * 2);
            ctx.ellipse(cx - s * 0.6, cy - s * 0.25, s * 0.7, s * 0.6, 0, 0, Math.PI * 2);
            ctx.ellipse(cx + s * 0.5, cy - s * 0.35, s * 0.8, s * 0.7, 0, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    // Near hills with round trees.
    ctx.fillStyle = mix(3, p);
    const ho = mod(x * 0.5, 1400);
    for (let k = 0; k < 8; k++) {
        const j = mod(k + Math.floor(ho / 200), 7);
        const hx = k * 200 - mod(ho, 200) + (HILLS[j * 2]! - j * 200);
        const r = HILLS[j * 2 + 1]!;
        ctx.beginPath();
        ctx.ellipse(hx, GY, r * 1.4, r, 0, Math.PI, 0);
        ctx.fill();
        if (!tile && j % 2 === 0) {
            ctx.fillRect(hx - 4, GY - r - 30, 8, 30);
            ctx.beginPath();
            ctx.arc(hx, GY - r - 40, 22, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

function drawGround(ctx: CanvasRenderingContext2D, x: number, p: number, tile: boolean) {
    ctx.fillStyle = mix(4, p);
    ctx.fillRect(0, GY, 1000, 1000 - GY);
    ctx.fillStyle = mix(3, p * 0.7);
    ctx.fillRect(0, GY, 1000, 16);
    if (tile) return;
    // Pebbles and grass tufts scrolling with the world (from a hash of their slot, so they don't flicker).
    const off = mod(x, 90);
    const slot0 = Math.floor(x / 90);
    for (let k = -1; k < 13; k++) {
        const hh = (((slot0 + k) * 2654435761) >>> 0) % 1000;
        const sx = k * 90 - off + (hh % 50);
        ctx.fillStyle = mix(5, p);
        ctx.beginPath();
        ctx.ellipse(sx, GY + 44 + (hh % 60), 10 + (hh % 9), 6 + (hh % 5), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = mix(3, p * 0.7);
        for (let b = 0; b < 3; b++) {
            ctx.beginPath();
            ctx.moveTo(sx + 30 + b * 7, GY + 16);
            ctx.lineTo(sx + 33 + b * 7 + (b - 1) * 5, GY + 2 - (hh % 7));
            ctx.lineTo(sx + 36 + b * 7, GY + 16);
            ctx.fill();
        }
    }
}

/**
 * An amethyst spire from y0 to y1 (screen): a cluster of faceted crystal shards that ends in
 * jagged points at the gap end (no flat cap). The shape stays inside the W-wide hit box and
 * fills it to within a few px of the gap, so what you see is what you hit.
 */
function drawColumn(ctx: CanvasRenderingContext2D, sx: number, y0: number, y1: number, capAtBottom: boolean, tile: boolean, seed: number) {
    if (y1 - y0 < 1) return;
    const tipY = capAtBottom ? y1 : y0; // the gap end
    const dir = capAtBottom ? 1 : -1; // toward the gap
    const h = (k: number) => ((seed * 2654435761 + k * 40503) >>> 0) % 1000;
    // Three shards side by side; each ends in a point at a slightly different height.
    const shards = [
        { x: sx, w: W * 0.38, back: 10 + (h(1) % 26) },
        { x: sx + W * 0.3, w: W * 0.42, back: 0 },
        { x: sx + W * 0.64, w: W * 0.36, back: 14 + (h(2) % 30) },
    ];
    for (const [i, sh] of shards.entries()) {
        const end = tipY - dir * sh.back; // where this shard's point is
        const shoulder = end - dir * (26 + (h(3 + i) % 14)); // where its facets begin
        const base = capAtBottom ? y0 : y1;
        const mid = sh.x + sh.w * (0.42 + (h(6 + i) % 16) / 100);
        ctx.fillStyle = CRYSTAL[i === 1 ? 1 : i === 0 ? 0 : 2]!;
        ctx.beginPath();
        ctx.moveTo(sh.x, base);
        ctx.lineTo(sh.x, shoulder);
        ctx.lineTo(mid, end);
        ctx.lineTo(sh.x + sh.w, shoulder);
        ctx.lineTo(sh.x + sh.w, base);
        ctx.closePath();
        ctx.fill();
        if (tile) continue;
        // Facet: the lit face of the point and a long shine line.
        ctx.fillStyle = CRYSTAL[3]!;
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.moveTo(sh.x + sh.w * 0.18, shoulder);
        ctx.lineTo(mid, end);
        ctx.lineTo(mid, shoulder);
        ctx.closePath();
        ctx.fill();
        ctx.fillRect(sh.x + sh.w * 0.22, Math.min(base, shoulder), 5, Math.abs(shoulder - base));
        ctx.globalAlpha = 1;
        ctx.strokeStyle = CRYSTAL[2]!;
        ctx.lineWidth = 3;
        ctx.stroke();
    }
}

function drawGem(ctx: CanvasRenderingContext2D, cx: number, cy: number, t: number, tile: boolean) {
    const s = GEM_R * (1 + 0.08 * Math.sin(t / 150));
    if (!tile) {
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = GEM_COL;
        ctx.beginPath();
        ctx.arc(cx, cy, s * 1.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
    }
    ctx.fillStyle = GEM_COL;
    ctx.beginPath();
    ctx.moveTo(cx, cy - s * 1.25);
    ctx.lineTo(cx + s, cy - s * 0.2);
    ctx.lineTo(cx, cy + s * 1.25);
    ctx.lineTo(cx - s, cy - s * 0.2);
    ctx.closePath();
    ctx.fill();
    if (!tile) {
        ctx.fillStyle = "#ffd6f4";
        ctx.beginPath();
        ctx.moveTo(cx, cy - s * 1.25);
        ctx.lineTo(cx + s * 0.45, cy - s * 0.2);
        ctx.lineTo(cx - s * 0.45, cy - s * 0.2);
        ctx.closePath();
        ctx.fill();
    }
}

/** The puffball at the origin, facing right. */
function drawPuff(ctx: CanvasRenderingContext2D, fill: string | CanvasPattern, edge: string, wing: number, dead: boolean, tile: boolean) {
    // Tail tuft
    ctx.fillStyle = edge;
    ctx.beginPath();
    ctx.moveTo(-R + 4, -6);
    ctx.lineTo(-R - 14, -14);
    ctx.lineTo(-R - 8, 0);
    ctx.lineTo(-R - 14, 12);
    ctx.lineTo(-R + 4, 6);
    ctx.closePath();
    ctx.fill();
    // Body
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = tile ? 7 : 4;
    ctx.stroke();
    // Beak
    ctx.fillStyle = "#ff8a1f";
    ctx.beginPath();
    ctx.moveTo(R - 4, -2);
    ctx.lineTo(R + 16, 5);
    ctx.lineTo(R - 4, 12);
    ctx.closePath();
    ctx.fill();
    // Eye
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(9, -8, 10, 0, Math.PI * 2);
    ctx.fill();
    if (dead) {
        ctx.strokeStyle = "#1a0a20";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(4, -13);
        ctx.lineTo(14, -3);
        ctx.moveTo(14, -13);
        ctx.lineTo(4, -3);
        ctx.stroke();
    } else {
        ctx.fillStyle = "#1a0a20";
        ctx.beginPath();
        ctx.arc(12, -8, 4.5, 0, Math.PI * 2);
        ctx.fill();
    }
    // Wing (flaps with `wing` in -1..1)
    ctx.save();
    ctx.translate(-6, 4);
    ctx.rotate(wing * 0.9);
    ctx.fillStyle = "#ffffff";
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.ellipse(-6, 0, 15, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
}

function bigScore(ctx: CanvasRenderingContext2D, n: number, tile: boolean) {
    const s = String(Math.floor(n));
    ctx.save();
    ctx.font = `bold ${tile ? 170 : 110}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = tile ? 22 : 16;
    ctx.strokeStyle = "#2a1340";
    ctx.strokeText(s, 500, tile ? 130 : 110);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(s, 500, tile ? 130 : 110);
    ctx.restore();
}

// ------------------------------------------------------------------ game

export const flap: SoloGame<FlapState, FlapView> = {
    id: "flap",
    label: "Puff flyer",
    kind: "solo",
    timeLimitSec: 120,
    help: "Tap / Space / Up: puff upward · fly through the gaps · gems +3",
    sounds,

    init: initState,

    input(s, ev: Input) {
        switch (ev.k) {
            case "trace":
                // Puff the moment a finger touches; the tap + act that follow on release are the same touch.
                if (ev.s === 0) press(s);
                else if (ev.s === 2) s.skipAct = SKIP_ACT_MS;
                break;
            case "act":
                if (s.skipAct > 0) s.skipAct = 0;
                else press(s);
                break;
            case "act2":
                press(s);
                break;
            case "dir":
                if (ev.d === "up" && ev.src === "key") press(s);
                break;
        }
    },

    step(s, dt) {
        dt = Math.max(0, Math.min(50, Number.isFinite(dt) ? dt : 0));
        if (s.skipAct > 0) s.skipAct = Math.max(0, s.skipAct - dt);
        if (s.dead) s.dead = Math.min(DEATH_MS, s.dead + dt);
        if (!s.started && !s.dead) return;
        s.acc += dt / 1000;
        let n = 0;
        while (s.acc >= STEP && n++ < 20) {
            s.acc -= STEP;
            sub(s);
        }
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score,
    over: (s) => s.dead >= DEATH_MS,

    view(s) {
        const r = Math.round;
        return {
            sd: s.seed >>> 0,
            x: Math.max(0, Math.min(XMAX, r(s.x))),
            y: Math.max(R, Math.min(GY - R, r(s.y))),
            v: Math.max(FLAP_V, Math.min(FALL_MAX, r(s.vy))),
            s: Math.min(SCORE_MAX, score(s)),
            dt: Math.max(0, Math.min(DEATH_MS, r(s.dead))),
            gc: Math.max(-1, Math.min(MAX_COLS - 1, s.gc)),
            gh: !s.started && !s.dead ? startGhost(s.seed).slice(0, 3) : [],
        };
    },

    preview() {
        // Mid-flight a few columns in, with the ghost showing the next three puffs.
        const seed = 2026;
        const s = initState(seed);
        press(s);
        for (let k = 0; k < 20000 && !s.dead; k++) {
            if (!s.flap && autoWants(s)) s.flap = true;
            sub(s);
            // Stop just after a puff, with a gem coming up.
            const gemAhead = gemOf(s.course, s.passed) >= 0 || gemOf(s.course, s.passed + 1) >= 0;
            if (s.passed >= 5 && s.vy > -700 && s.vy < -600 && (gemAhead || s.passed >= 14)) break;
        }
        s.fx = [];
        const v = flap.view(s);
        v.gh = s.dead ? [] : planFlaps(s, 3);
        return v;
    },

    render(ctx, v, { t, tile, av }) {
        const seed = clampN(v.sd, 0, 0xffffffff) >>> 0;
        const course = courseFor(seed);
        const x = clampN(v.x, 0, XMAX);
        const dt = clampN(v.dt, 0, DEATH_MS);
        const waiting = x === 0 && dt === 0;
        const py = clampN(v.y, R, GY - R) + (waiting ? Math.sin(t / 220) * 8 : 0);
        const vy = clampN(v.v, FLAP_V, FALL_MAX);
        const p = 0.5 - 0.5 * Math.cos((x / DAY_LEN) * Math.PI * 2);

        ctx.save();
        // Shake right after a crash.
        if (dt > 0 && dt < 260 && !tile) {
            const k = (1 - dt / 260) * 14;
            ctx.translate(Math.sin(dt * 0.9) * k, Math.cos(dt * 1.3) * k);
        }
        drawSky(ctx, x, p, tile, t);

        const sx = (wx: number) => BX + (wx - x);
        const gcol = Math.floor(clampN(v.gc, -1, MAX_COLS - 1));
        const first = Math.max(0, Math.floor((x - BX - W - 20 - FIRST) / SP));
        for (let i = first; i < first + 5; i++) {
            const cx = sx(colX(i));
            if (cx > 1020) break;
            const c = centerOf(course, i);
            const h = gapOf(i) / 2;
            drawColumn(ctx, cx, -20, c - h, true, tile, i);
            drawColumn(ctx, cx, c + h, GY, false, tile, i + 7);
            const gy = gemOf(course, i);
            if (gy >= 0) {
                const gx = cx + W / 2;
                if (i > gcol && colX(i) + W / 2 > x - R) drawGem(ctx, gx, gy, t + i * 97, tile);
                else if (i === gcol) {
                    // Burst where the gem was, growing as we fly on.
                    const a = Math.max(0, Math.min(1, (x - colX(i) - W / 2 + R + GEM_R) / 160));
                    if (a < 1) {
                        ctx.globalAlpha = 1 - a;
                        ctx.strokeStyle = GEM_COL;
                        ctx.lineWidth = tile ? 10 : 6;
                        ctx.beginPath();
                        ctx.arc(gx, gy, GEM_R + a * 60, 0, Math.PI * 2);
                        ctx.stroke();
                        if (!tile) text(ctx, "+3", gx, gy - 40 - a * 50, 34, "#ffffff");
                        ctx.globalAlpha = 1;
                    }
                }
            }
        }
        drawGround(ctx, x, p, tile);

        // Tutorial ghost: replay the planned puffs from the current state.
        const gh = Array.isArray(v.gh) ? v.gh : [];
        if (gh.length && !dt) {
            const flaps: number[] = [];
            for (let k = 0; k < Math.min(3, gh.length); k++) flaps.push(clampN(gh[k], 0, XMAX));
            const g: FlapState = { ...initState(seed), started: true, x, y: clampN(v.y, R, GY - R), vy };
            const pts: number[] = [];
            const marks: number[] = [];
            let fi = 0;
            for (let k = 0; k < 420 && !g.dead; k++) {
                if (fi < flaps.length && g.x >= flaps[fi]! - 0.5) {
                    g.flap = true;
                    marks.push(g.x, g.y);
                    fi++;
                }
                sub(g);
                if (k % 4 === 0) pts.push(g.x, g.y);
                if (fi >= flaps.length && g.vy > 250) break;
            }
            g.fx = [];
            ctx.fillStyle = "#ffffff";
            ctx.globalAlpha = 0.55;
            for (let k = 0; k < pts.length; k += 6) {
                ctx.beginPath();
                ctx.arc(sx(pts[k]!), pts[k + 1]!, tile ? 7 : 4, 0, Math.PI * 2);
                ctx.fill();
            }
            for (let k = 0; k < marks.length; k += 2) {
                const mx = sx(marks[k]!);
                const my = marks[k + 1]!;
                ctx.globalAlpha = 0.85;
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = tile ? 8 : 4;
                ctx.beginPath();
                ctx.arc(mx, my, R + 6 + 4 * Math.sin(t / 160), 0, Math.PI * 2);
                ctx.stroke();
                if (!tile) text(ctx, "TAP", mx, my + R + 26, 18, "#ffffff");
            }
            // A see-through puffball gliding along the path, on a loop.
            const n = pts.length / 2;
            if (n > 1) {
                const k = Math.floor((t / 16) % (n + 20));
                if (k < n) {
                    ctx.globalAlpha = 0.4;
                    ctx.save();
                    ctx.translate(sx(pts[k * 2]!), pts[k * 2 + 1]!);
                    drawPuff(ctx, "#ffffff", "#ffffff", 0, false, true);
                    ctx.restore();
                }
            }
            ctx.globalAlpha = 1;
        }

        // The puffball.
        const fill = av ? (tile ? (AVATAR_COLORS[av.bg] ?? BODY) : avatarFill(ctx, av, 12)) : BODY;
        let edge = av ? avatarAccent(av) : EDGE;
        if (av && edge === "#000000") edge = "#1a1020";
        const bodyY = py;
        ctx.save();
        ctx.translate(BX, bodyY);
        const ang = dt ? Math.min(Math.PI * 1.2, 0.4 + (dt / 300) * Math.PI) : Math.max(-0.5, Math.min(1.2, vy / 800));
        ctx.rotate(ang);
        if (tile) ctx.scale(1.35, 1.35); // easier to spot on the host's small tiles
        if (!tile && !dt) {
            ctx.shadowColor = "rgba(0,0,0,0.35)";
            ctx.shadowBlur = 10;
        }
        const wing = dt ? 0.8 : waiting ? Math.sin(t / 90) : vy < 0 ? -1 + (vy + 720) / 720 : Math.sin(t / 70) * 0.4;
        drawPuff(ctx, fill, edge, wing, dt > 0, tile);
        ctx.restore();

        if (dt > 0) {
            // Feathers and a ring burst from the crash.
            const q = dt / DEATH_MS;
            ctx.fillStyle = "#ffffff";
            for (let k = 0; k < (tile ? 5 : 10); k++) {
                const a = k * 2.4;
                const d = q * (70 + (k % 3) * 40);
                ctx.globalAlpha = Math.max(0, 1 - q);
                ctx.beginPath();
                ctx.ellipse(BX + Math.cos(a) * d, bodyY + Math.sin(a) * d + q * q * 60, 9, 4, a + q * 6, 0, Math.PI * 2);
                ctx.fill();
            }
            if (!tile && dt < 160) {
                ctx.globalAlpha = 0.5 * (1 - dt / 160);
                ctx.fillRect(-50, -50, 1100, 1100);
            }
            ctx.globalAlpha = 1;
        }
        ctx.restore();

        bigScore(ctx, clampN(v.s, 0, SCORE_MAX), tile);
        if (waiting && !tile) {
            ctx.globalAlpha = 0.75 + 0.25 * Math.sin(t / 200);
            text(ctx, "TAP TO PUFF", 500, 940, 34, "#ffffff");
            ctx.globalAlpha = 1;
        }
        if (dt >= DEATH_MS && !tile) text(ctx, "BONK!", 500, 260, 60, "#ffffff", "center", 18);
        if (!tile) scanlines(ctx, 0.05);
    },
};
