// Endless desert side-runner. A little long-eared sand hopper (in the player's badge
// colors) runs right on its own, faster and faster. Jump cactus clumps, duck under
// low-flying dune moths, hop the ones skimming the sand, and keep running under the
// high ones. Day turns to night (the palette inverts) every so often. Score = distance.
// The course comes only from the seed, so everyone with the same seed runs the same desert,
// and render() rebuilds it from the seed and the distance in the view.
import { AVATAR_COLORS, avatarFill, type Avatar } from "../../avatar";
import { text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";

// ------------------------------------------------------------------ tuning (world units = screen px)

const STEP = 1 / 120; // fixed physics step, seconds
export const V0 = 460; // starting speed, px/s
export const VMAX = 900; // top speed
export const RAMP = 100000; // distance over which speed rises to VMAX
export const G = 3800; // gravity px/s^2
export const G_HOLD = 1300; // gravity while the jump is held and rising
export const HOLD_MAX = 0.22; // s: holding longer than this adds nothing
export const JUMP_V = 950;
export const FAST_V = 800; // fast-fall speed (down mid-air)
const FAST_G = 2.2; // gravity multiplier while fast-falling
const BUFFER = 0.1; // a jump press stays live this long (s)
const ACT_HOLD = 0.12; // jumps from Space / swipes (no release event) hold this long
const TAP_HOLD = 0.06; // quick touch taps
const PRESS_DELAY = 0.06; // a touch waits this long to see if it becomes a swipe down
const DRAG = 40; // logical px of finger travel that counts as a swipe (trace)
export const SWIPE_DUCK = 0.45; // s a swipe-down duck lasts without a finger on the screen
export const DEATH_MS = 1000; // crash animation before game over
export const PER_POINT = 40; // px per point
export const XMAX = 4_000_000; // distance cap (score 100000)
export const YMAX = 400;
export const MAX_OBS = 12000;

/** Speed at a given distance (rises with distance, i.e. over time). */
export function speedAt(d: number): number {
    return V0 + (VMAX - V0) * Math.min(1, Math.max(0, d) / RAMP);
}

/** Fastest the course ever gets the player into the next obstacle: minimum clear gap. */
export function minGap(v: number): number {
    return v * 0.6 + 170;
}

// ------------------------------------------------------------------ obstacles

/** Obstacle kinds. Cacti come in clumps of n; moths fly at three heights. */
export const O = { Small: 0, Big: 1, MothLow: 2, MothMid: 3, MothHigh: 4 } as const;
const SMALL_W = 26;
const SMALL_H = 58;
const BIG_W = 38;
const BIG_H = 92;
const CLUMP_GAP = 6;
const MOTH_W = 70;
/** Bottom of the moth's body for low / mid / high. */
export const MOTH_B = [6, 50, 104];
const FIRST = 1000; // first obstacle position
const AHEAD = 2600; // how far past the player the course is generated

export function widthOf(k: number, n: number): number {
    if (k === O.Small) return n * SMALL_W + (n - 1) * CLUMP_GAP;
    if (k === O.Big) return n * BIG_W + (n - 1) * CLUMP_GAP;
    return MOTH_W;
}

/** Hitbox of obstacle (kind, n) placed at x: [x0, y0, x1, y1]. */
export function obstacleBox(k: number, n: number, x: number): [number, number, number, number] {
    if (k === O.Small || k === O.Big) return [x + 4, 0, x + widthOf(k, n) - 4, (k === O.Small ? SMALL_H : BIG_H) - 6];
    const b = MOTH_B[k - O.MothLow]!;
    return [x + 8, b + 6, x + MOTH_W - 8, b + 34];
}

export interface Course {
    seed: number;
    rng: Rng;
    x: number[];
    k: number[];
    n: number[];
    next: number;
}

function newCourse(seed: number): Course {
    return { seed, rng: new Rng(seed ^ 0xd35e47), x: [], k: [], n: [], next: FIRST };
}

/** Grow the course until it reaches past d + AHEAD. */
export function extend(c: Course, d: number) {
    const r = c.rng;
    while (c.x.length < MAX_OBS && c.next < d + AHEAD) {
        const x = c.next;
        const v = speedAt(x);
        let k: number;
        let n = 1;
        const roll = r.next();
        if (x > 6000 && roll < 0.22) {
            // Moths: low ones need a jump, mid ones a duck, high ones nothing.
            const h = r.next();
            k = h < 0.35 ? O.MothLow : h < 0.75 ? O.MothMid : O.MothHigh;
        } else if (r.next() < 0.55) {
            k = O.Small;
            n = 1 + r.int(v > 520 ? 3 : 2);
        } else {
            k = O.Big;
            n = 1 + r.int(v > 640 ? 3 : v > 500 ? 2 : 1);
        }
        c.x.push(x);
        c.k.push(k);
        c.n.push(n);
        const vn = speedAt(x + 1000);
        let gap = minGap(vn) + r.next() * (vn * 0.5 + 180);
        if (r.next() < 0.12) gap += vn * 0.6;
        c.next = x + widthOf(k, n) + gap;
    }
}

const courses = new Map<number, Course>();
/** Shared per-seed course (state and render use the same one; it only ever grows). */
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

/** Index of the last obstacle starting at or before x (0 if none). */
export function obsAt(c: Course, x: number): number {
    let lo = 0;
    let hi = c.x.length - 1;
    if (hi < 0) return 0;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (c.x[mid]! <= x) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

// ------------------------------------------------------------------ state

export interface DesertState {
    seed: number;
    course: Course;
    d: number; // distance (player's left edge), px
    y: number; // feet height, px
    vy: number;
    ground: boolean;
    duck: boolean; // ducking on the ground (for the view)
    air: number; // seconds since the jump started
    buf: number; // jump press still live (s)
    bufHold: number; // auto-hold for the buffered press (s)
    autoHold: number; // auto-hold left for the current jump (s)
    upKey: boolean;
    downKey: boolean;
    duckT: number; // swipe duck time left (s)
    tDown: boolean; // finger / mouse is down (trace)
    tY0: number;
    tPend: number; // touch press waiting to become a jump (s)
    tJump: boolean; // this touch made a jump (holding it holds the jump)
    tDuck: boolean; // this touch became a swipe down
    eatAct: boolean; // swallow the act a tap sends after its trace release
    acc: number;
    dead: number; // ms since the crash (0 = alive)
    fx: string[];
}

export interface DesertView {
    sd: number; // seed
    d: number; // distance px
    y: number; // feet height px
    k: boolean; // ducking
    v: number; // speed px/s
    s: number; // score
    dt: number; // ms since the crash (0 = running)
}

export const scoreOf = (d: number) => Math.floor(Math.min(XMAX, Math.max(0, d)) / PER_POINT);

/** Player hitbox [x0, y0, x1, y1]. */
export function playerBox(s: { d: number; y: number; duck: boolean }): [number, number, number, number] {
    return s.duck ? [s.d + 4, s.y, s.d + 74, s.y + 38] : [s.d + 10, s.y, s.d + 50, s.y + 74];
}

function press(s: DesertState, hold: number) {
    if (s.dead) return;
    s.buf = BUFFER;
    s.bufHold = hold;
    s.downKey = false;
    s.duckT = 0;
}

function crash(s: DesertState) {
    if (s.dead) return;
    s.dead = 1;
    s.fx.push("crash");
}

/** One fixed physics step. */
function sub(s: DesertState) {
    const c = s.course;
    if (s.tPend > 0) {
        s.tPend -= STEP;
        if (s.tPend <= 0) {
            s.tPend = 0;
            s.tJump = true;
            press(s, 0);
        }
    }
    if (s.duckT > 0) s.duckT = Math.max(0, s.duckT - STEP);
    if (s.buf > 0) s.buf = Math.max(0, s.buf - STEP);
    if (s.autoHold > 0) s.autoHold = Math.max(0, s.autoHold - STEP);

    const prevScore = scoreOf(s.d);
    s.d = Math.min(XMAX, s.d + speedAt(s.d) * STEP);
    extend(c, s.d);
    const wantDuck = s.downKey || s.duckT > 0 || (s.tDown && s.tDuck);
    const held = s.upKey || s.autoHold > 0 || (s.tDown && s.tJump && !s.tDuck);

    if (s.ground && s.buf > 0) {
        s.vy = JUMP_V;
        s.ground = false;
        s.air = 0;
        s.buf = 0;
        s.autoHold = s.bufHold;
        s.fx.push("jump");
    }
    if (!s.ground) {
        s.air += STEP;
        let g = G;
        if (wantDuck) {
            g = G * FAST_G;
            if (s.vy > -FAST_V) s.vy = -FAST_V;
        } else if (held && s.air < HOLD_MAX && s.vy > 0) g = G_HOLD;
        s.vy -= g * STEP;
        s.y += s.vy * STEP;
        if (s.y <= 0) {
            s.y = 0;
            s.vy = 0;
            s.ground = true;
        }
        s.y = Math.min(YMAX, s.y);
    }
    s.duck = s.ground && wantDuck;

    // Collisions with the obstacles near the player.
    const p = playerBox(s);
    const i0 = obsAt(c, s.d - 300);
    for (let i = i0; i < c.x.length && i < i0 + 4; i++) {
        const x = c.x[i]!;
        if (x > p[2]) break;
        const o = obstacleBox(c.k[i]!, c.n[i]!, x);
        if (p[0] < o[2] && p[2] > o[0] && p[1] < o[3] && p[3] > o[1]) return crash(s);
    }

    const sc = scoreOf(s.d);
    if (Math.floor(sc / 100) > Math.floor(prevScore / 100)) s.fx.push("chime");
}

/** A course of exactly these obstacles [x, kind, n] and nothing after (tests). */
export function fixedCourse(list: [number, number, number][]): Course {
    const c = newCourse(0);
    for (const [x, k, n] of list) {
        c.x.push(x);
        c.k.push(k);
        c.n.push(n);
    }
    c.next = Infinity;
    return c;
}

export function initState(seed: number): DesertState {
    return initOn(courseFor(seed));
}

/** Start a run on a given course (tests use fixed courses). */
export function initOn(course: Course): DesertState {
    extend(course, 0);
    return {
        seed: course.seed >>> 0,
        course,
        d: 0,
        y: 0,
        vy: 0,
        ground: true,
        duck: false,
        air: 0,
        buf: 0,
        bufHold: 0,
        autoHold: 0,
        upKey: false,
        downKey: false,
        duckT: 0,
        tDown: false,
        tY0: 0,
        tPend: 0,
        tJump: false,
        tDuck: false,
        eatAct: false,
        acc: 0,
        dead: 0,
        fx: [],
    };
}

// ------------------------------------------------------------------ sounds

const sounds: SoundTable = {
    jump: [{ f: 520, to: 980, d: 0.06, w: "square", v: 0.08 }],
    chime: [
        { f: 1047, d: 0.07, w: "triangle", v: 0.16 },
        { f: 1568, d: 0.12, w: "triangle", v: 0.14, at: 0.07 },
    ],
    crash: [
        { f: 1800, to: 120, d: 0.25, noise: true, v: 0.22 },
        { f: 300, to: 70, d: 0.3, w: "sawtooth", v: 0.12 },
    ],
};

// ------------------------------------------------------------------ drawing

// The world is drawn zoomed in by Z: W world px are visible, the player at PX, ground at GY
// (world-screen units); the ground lands at GYS on the real screen.
const Z = 1.25;
const W = 1000 / Z;
const PX = 90;
const GY = 720;
const GYS = 770;
const DAY_BG = [243, 236, 220];
const DAY_INK = [70, 62, 54];
const NIGHT_BG = [20, 22, 33];
const NIGHT_INK = [226, 219, 202];
const ACCENT = "#ff7a3d";
export const CYCLE = 800; // points per day + night
export const NIGHT_AT = 560; // night from here to the end of the cycle
const FADE = 25; // points of fade either side

function clampN(v: unknown, lo: number, hi: number, d = 0): number {
    return typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
}

function mix(a: number[], b: number[], f: number): string {
    const c = (i: number) => Math.round(a[i]! + (b[i]! - a[i]!) * f);
    return `rgb(${c(0)},${c(1)},${c(2)})`;
}

/** 0 = full day, 1 = full night, for a score. */
export function nightness(score: number): number {
    const p = score % CYCLE;
    if (p < FADE) return score >= CYCLE ? 1 - (p + FADE) / (2 * FADE) : 0;
    if (p >= CYCLE - FADE) return 1 - (p - (CYCLE - FADE)) / (2 * FADE);
    if (p < NIGHT_AT - FADE) return 0;
    if (p < NIGHT_AT + FADE) return (p - (NIGHT_AT - FADE)) / (2 * FADE);
    return 1;
}

/** Small integer hash -> [0, 1). */
function hash(i: number): number {
    let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

const STARS: number[] = [];
{
    const r = new Rng(777);
    for (let i = 0; i < 28; i++) STARS.push(r.range(0, 1000), r.range(40, 440), r.range(1.5, 3.5));
}

function dune(x: number, amp: number, period: number, seed: number): number {
    return amp * (0.6 * Math.sin(x / period + seed) + 0.4 * Math.sin(x / (period * 0.43) + seed * 2.1));
}

function drawCactus(ctx: CanvasRenderingContext2D, x: number, w: number, h: number, v: number, ink: string, tile: boolean) {
    const top = GY - h;
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.roundRect(x + w * 0.22, top, w * 0.56, h + 2, [w * 0.28, w * 0.28, 0, 0]);
    ctx.fill();
    const arm = w * 0.24;
    // Left arm
    const ly = top + h * (0.35 + 0.2 * v);
    ctx.beginPath();
    ctx.roundRect(x, ly - h * 0.2, arm, h * 0.28, arm / 2);
    ctx.fill();
    ctx.fillRect(x + arm / 2, ly + h * 0.02, w * 0.3, arm);
    // Right arm (some cacti have only one)
    if (v < 0.75) {
        const ry = top + h * (0.25 + 0.25 * (1 - v));
        ctx.beginPath();
        ctx.roundRect(x + w - arm, ry - h * 0.18, arm, h * 0.25, arm / 2);
        ctx.fill();
        ctx.fillRect(x + w * 0.6, ry + h * 0.03, w * 0.4 - arm / 2, arm);
    }
    if (!tile && v > 0.5) {
        // a flower on top
        ctx.fillRect(x + w * 0.42, top - 6, w * 0.16, 6);
    }
}

function drawMoth(ctx: CanvasRenderingContext2D, x: number, b: number, ink: string, bg: string, t: number, ph: number) {
    const cx = x + MOTH_W / 2;
    const cy = GY - b - 20;
    const h = 8 + 30 * Math.sin(t / 85 + ph * 6.28); // wing tip height (negative = downstroke)
    const wing = (dx: number, k: number) => {
        ctx.beginPath();
        ctx.moveTo(cx - 8 + dx, cy - 4);
        ctx.lineTo(cx + 16 + dx, cy - 4);
        ctx.lineTo(cx + 24 + dx, cy - 4 - h * k);
        ctx.lineTo(cx + 2 + dx, cy - 4 - h * k * 0.85);
        ctx.closePath();
        ctx.fill();
    };
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.55;
    wing(6, 0.8); // far wing
    ctx.globalAlpha = 1;
    // Body
    ctx.beginPath();
    ctx.ellipse(cx + 2, cy, 26, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    // Head with antennae (faces left, toward the player)
    ctx.beginPath();
    ctx.arc(cx - 24, cy - 2, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx - 27, cy - 9);
    ctx.lineTo(cx - 36, cy - 20);
    ctx.moveTo(cx - 22, cy - 10);
    ctx.lineTo(cx - 26, cy - 22);
    ctx.stroke();
    // Tail fork
    ctx.beginPath();
    ctx.moveTo(cx + 24, cy);
    ctx.lineTo(cx + 36, cy - 8);
    ctx.lineTo(cx + 36, cy + 6);
    ctx.closePath();
    ctx.fill();
    wing(-4, 1); // near wing
    // Eye
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx - 26, cy - 4, 2.6, 0, Math.PI * 2);
    ctx.fill();
}

/** The sand hopper. (fx, fy) = left edge / feet on screen. */
function drawHopper(
    ctx: CanvasRenderingContext2D,
    fx: number,
    fy: number,
    duck: boolean,
    air: boolean,
    step: number,
    fill: string | CanvasPattern,
    accent: string,
    ink: string,
    bg: string,
    dead: boolean,
    tile: boolean,
) {
    ctx.lineWidth = tile ? 6 : 4;
    ctx.strokeStyle = ink;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const cx = fx + 30;
    // Tail
    ctx.beginPath();
    if (duck) {
        ctx.moveTo(cx - 30, fy - 18);
        ctx.quadraticCurveTo(cx - 52, fy - 16, cx - 66, fy - 26);
    } else {
        ctx.moveTo(cx - 24, fy - 34);
        ctx.quadraticCurveTo(cx - 46, fy - 30, cx - 58, fy - 56 - (air ? 6 : 0));
    }
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.beginPath();
    if (duck) ctx.ellipse(cx - 68, fy - 28, 9, 6, -0.5, 0, Math.PI * 2);
    else ctx.ellipse(cx - 60, fy - 60 - (air ? 6 : 0), 6, 10, -0.3, 0, Math.PI * 2);
    ctx.fill();

    // Legs
    ctx.beginPath();
    if (duck) {
        ctx.moveTo(cx - 10, fy - 6);
        ctx.lineTo(cx - 18 + step * 10, fy);
        ctx.moveTo(cx + 18, fy - 6);
        ctx.lineTo(cx + 12 + (1 - step) * 10, fy);
    } else if (air) {
        ctx.moveTo(cx - 8, fy - 18);
        ctx.lineTo(cx - 20, fy - 6);
        ctx.moveTo(cx + 10, fy - 18);
        ctx.lineTo(cx + 2, fy - 4);
    } else {
        ctx.moveTo(cx - 8, fy - 18);
        ctx.lineTo(cx - 14 + step * 14, fy);
        ctx.moveTo(cx + 10, fy - 18);
        ctx.lineTo(cx + 4 + (1 - step) * 14, fy);
    }
    ctx.stroke();

    // Ears (accent inside, ink outline)
    const ear = (ex: number, ey: number, rx: number, ry: number, rot: number) => {
        ctx.beginPath();
        ctx.ellipse(ex, ey, rx, ry, rot, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.stroke();
        if (!tile) {
            ctx.beginPath();
            ctx.ellipse(ex, ey, rx * 0.4, ry * 0.65, rot, 0, Math.PI * 2);
            ctx.fillStyle = accent;
            ctx.fill();
        }
    };
    if (duck) {
        ear(cx + 22, fy - 40, 7, 22, -1.25);
    } else {
        ear(cx + 14, fy - 86, 7, 22, -0.35);
        ear(cx + 28, fy - 84, 7, 21, 0.15);
    }

    // Body + head
    ctx.fillStyle = fill;
    ctx.beginPath();
    if (duck) ctx.ellipse(cx + 4, fy - 20, 38, 16, 0, 0, Math.PI * 2);
    else ctx.ellipse(cx - 2, fy - 36, 28, 22, -0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const hx = duck ? cx + 40 : cx + 22;
    const hy = duck ? fy - 24 : fy - 58;
    const hr = duck ? 15 : 18;
    ctx.beginPath();
    ctx.arc(hx, hy, hr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Face: a white eye patch so the eye reads on any badge color
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(hx + 6, hy - 3, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink;
    if (dead) {
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(hx + 2, hy - 7);
        ctx.lineTo(hx + 10, hy + 1);
        ctx.moveTo(hx + 10, hy - 7);
        ctx.lineTo(hx + 2, hy + 1);
        ctx.stroke();
    } else {
        ctx.beginPath();
        ctx.arc(hx + 8, hy - 3, 3.5, 0, Math.PI * 2);
        ctx.fill();
    }
    // Nose
    ctx.beginPath();
    ctx.arc(hx + hr - 1, hy + 4, 3, 0, Math.PI * 2);
    ctx.fill();
}

// ------------------------------------------------------------------ game

export const desert: SoloGame<DesertState, DesertView> = {
    id: "desert",
    label: "Desert run",
    kind: "solo",
    timeLimitSec: 180,
    help: "Tap / Space / ↑ / swipe up: jump (hold = higher) · ↓ / swipe down: duck, or drop fast mid-air",
    sounds,

    init(seed) {
        return initState(seed);
    },

    input(s, ev: Input) {
        if (s.dead) return;
        switch (ev.k) {
            case "act":
                if (s.eatAct) {
                    s.eatAct = false;
                    break;
                }
                press(s, ACT_HOLD);
                break;
            case "dir":
                if (ev.src === "swipe" && s.tDown) break; // the trace already handles this finger
                if (ev.d === "up") {
                    if (ev.src === "key") {
                        s.upKey = true;
                        press(s, 0);
                    } else press(s, ACT_HOLD);
                } else if (ev.d === "down") {
                    s.buf = 0;
                    if (ev.src === "key") s.downKey = true;
                    else s.duckT = SWIPE_DUCK;
                }
                break;
            case "dirUp":
                if (ev.d === "up") s.upKey = false;
                else if (ev.d === "down") s.downKey = false;
                break;
            case "trace": {
                const y = clampN(ev.y, -500, 1500);
                if (ev.s === 0) {
                    s.tDown = true;
                    s.tY0 = y;
                    s.tPend = PRESS_DELAY;
                    s.tJump = false;
                    s.tDuck = false;
                } else if (!s.tDown) break;
                else if (ev.s === 1) {
                    const dy = y - s.tY0;
                    if (dy > DRAG && !s.tDuck) {
                        // Became a swipe down: duck (or drop) until the finger lifts.
                        s.tDuck = true;
                        s.tPend = 0;
                        s.tJump = false;
                        s.buf = 0;
                    } else if (dy < -DRAG && (s.tPend > 0 || s.tDuck)) {
                        // Swipe up: jump now (also from a duck), holding while the finger stays down.
                        s.tPend = 0;
                        s.tDuck = false;
                        s.tJump = true;
                        s.tY0 = y;
                        press(s, 0);
                    }
                } else {
                    if (s.tPend > 0) {
                        s.tPend = 0;
                        press(s, TAP_HOLD);
                    }
                    if (s.tDuck) s.duckT = Math.min(0.1, Math.max(s.duckT, 0.1));
                    s.tDown = false;
                    s.tJump = false;
                    s.tDuck = false;
                    s.eatAct = true;
                }
                break;
            }
        }
    },

    step(s, dt) {
        dt = Math.max(0, Math.min(50, Number.isFinite(dt) ? dt : 0));
        s.eatAct = false;
        if (s.dead) {
            s.dead = Math.min(DEATH_MS, s.dead + dt);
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

    score: (s) => scoreOf(s.d),
    over: (s) => s.dead >= DEATH_MS,

    view(s) {
        const r = Math.round;
        return {
            sd: s.seed >>> 0,
            d: Math.max(0, Math.min(XMAX, r(s.d))),
            y: Math.max(0, Math.min(YMAX, r(s.y))),
            k: s.duck,
            v: Math.max(V0, Math.min(VMAX, r(speedAt(s.d)))),
            s: scoreOf(s.d),
            dt: Math.max(0, Math.min(DEATH_MS, r(s.dead))),
        };
    },

    preview() {
        // Mid-jump over a cactus clump, at dusk-ish distance, a moth ahead.
        const seed = 2026;
        const c = courseFor(seed);
        extend(c, 30000);
        let d = 18000;
        for (let i = 5; i < c.x.length; i++) {
            if (c.k[i]! <= O.Big && c.k[i + 1]! >= O.MothLow && nightness(scoreOf(c.x[i]!)) === 0) {
                d = c.x[i]! - 30;
                break;
            }
        }
        d = Math.round(d);
        return { sd: seed, d, y: 135, k: false, v: Math.round(speedAt(d)), s: scoreOf(d), dt: 0 };
    },

    render(ctx, v, { t, tile, av }) {
        const sd = Math.floor(clampN(v.sd, 0, 0xffffffff));
        const d = clampN(v.d, 0, XMAX);
        const py = clampN(v.y, 0, YMAX);
        const duck = v.k === true;
        const dead = clampN(v.dt, 0, DEATH_MS);
        const score = Math.floor(clampN(v.s, 0, XMAX / PER_POINT));
        const tt = clampN(t, 0, 1e12);
        const course = courseFor(sd);
        extend(course, d);

        const nf = nightness(score);
        const bg = mix(DAY_BG, NIGHT_BG, nf);
        const ink = mix(DAY_INK, NIGHT_INK, nf);
        const faint = mix(DAY_BG.map((c, i) => c + (DAY_INK[i]! - c) * 0.12), NIGHT_BG.map((c, i) => c + (NIGHT_INK[i]! - c) * 0.14), nf);
        const soft = mix(DAY_BG.map((c, i) => c + (DAY_INK[i]! - c) * 0.22), NIGHT_BG.map((c, i) => c + (NIGHT_INK[i]! - c) * 0.24), nf);
        const accent = av ? (AVATAR_COLORS[av.bg] ?? ACCENT) : ACCENT;
        const cam = d - PX;

        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, 1000, 1000);

        // Sun by day, moon and stars by night, arcing across the sky over the cycle.
        const p = (score % CYCLE) / CYCLE;
        const night = p >= NIGHT_AT / CYCLE;
        const arc = night ? (p - NIGHT_AT / CYCLE) / (1 - NIGHT_AT / CYCLE) : p / (NIGHT_AT / CYCLE);
        const bx = 900 - arc * 800;
        const by = 300 - Math.sin(arc * Math.PI) * 190;
        if (nf > 0.5 && !tile) {
            ctx.fillStyle = ink;
            const tw = Math.floor(tt / 400);
            for (let i = 0; i < STARS.length; i += 3) {
                const sx = (((STARS[i]! - cam * 0.02) % 1000) + 1000) % 1000;
                ctx.globalAlpha = (nf - 0.5) * 2 * ((i / 3 + tw) % 5 === 0 ? 0.35 : 0.8);
                ctx.fillRect(sx, STARS[i + 1]!, STARS[i + 2]!, STARS[i + 2]!);
            }
            ctx.globalAlpha = 1;
        }
        if (nf < 0.5 && !tile) {
            // A few lazy clouds by day.
            ctx.strokeStyle = ink;
            ctx.lineWidth = 3;
            ctx.globalAlpha = 0.35 * (1 - nf * 2);
            for (let i = 0; i < 4; i++) {
                const w = 120 + 80 * hash(i + 50);
                const cx = ((((hash(i + 60) * 1400 - cam * 0.08) % 1400) + 1400) % 1400) - 200;
                const cy = 120 + 260 * hash(i + 70);
                ctx.beginPath();
                ctx.moveTo(cx - w / 2, cy);
                ctx.arc(cx - w / 4, cy, w / 4, Math.PI, Math.PI * 1.75);
                ctx.arc(cx + w / 10, cy - w / 8, w / 4.5, Math.PI * 1.2, Math.PI * 1.95);
                ctx.arc(cx + w / 3, cy, w / 6, Math.PI * 1.3, 0);
                ctx.closePath();
                ctx.fillStyle = bg;
                ctx.fill();
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }
        if (night) {
            ctx.fillStyle = ink;
            ctx.beginPath();
            ctx.arc(bx, by, 34, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = bg;
            ctx.beginPath();
            ctx.arc(bx + 16, by - 9, 30, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.strokeStyle = ink;
            ctx.lineWidth = tile ? 8 : 5;
            ctx.beginPath();
            ctx.arc(bx, by, 32, 0, Math.PI * 2);
            ctx.fillStyle = bg;
            ctx.fill();
            ctx.stroke();
            if (!tile) {
                ctx.lineWidth = 4;
                const rot = tt / 4000;
                ctx.beginPath();
                for (let i = 0; i < 8; i++) {
                    const a = rot + (i * Math.PI) / 4;
                    ctx.moveTo(bx + Math.cos(a) * 44, by + Math.sin(a) * 44);
                    ctx.lineTo(bx + Math.cos(a) * 56, by + Math.sin(a) * 56);
                }
                ctx.stroke();
            }
        }

        ctx.save();
        ctx.translate(0, GYS - GY * Z);
        ctx.scale(Z, Z);

        // Rolling dunes (two parallax layers).
        const layers: [number, string, number, number, number][] = tile
            ? [[0.35, soft, GY - 30, 30, 2]]
            : [
                  [0.12, faint, GY - 80, 55, 1],
                  [0.35, soft, GY - 26, 30, 2],
              ];
        const segs = tile ? 16 : 40;
        for (const [par, col, base, amp, sdn] of layers) {
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.moveTo(0, GY + 1);
            for (let i = 0; i <= segs; i++) {
                const x = (i * W) / segs;
                ctx.lineTo(x, base - Math.abs(dune(x + cam * par, amp, 140, sdn + (sd % 7))));
            }
            ctx.lineTo(W, GY + 1);
            ctx.closePath();
            ctx.fill();
        }

        // Ground line and pebbles.
        ctx.fillStyle = ink;
        ctx.fillRect(0, GY - 2, W, tile ? 6 : 4);
        if (!tile) {
            const c0 = Math.floor(cam / 37);
            for (let i = c0; i < c0 + 30; i++) {
                const h = hash(i);
                if (h > 0.6) continue;
                const x = i * 37 - cam + h * 30;
                const y = GY + 12 + hash(i + 999) * 60;
                ctx.globalAlpha = 0.6;
                ctx.fillRect(x, y, 3 + h * 10, 3);
            }
            ctx.globalAlpha = 1;
        }

        // Obstacles.
        const i0 = obsAt(course, cam - 200);
        for (let i = i0, n = 0; i < course.x.length && n < 14; i++, n++) {
            const ox = course.x[i]! - cam;
            if (ox > W + 50) break;
            const k = course.k[i]!;
            const cnt = course.n[i]!;
            if (ox + widthOf(k, cnt) < -50) continue;
            if (k === O.Small || k === O.Big) {
                const w = k === O.Small ? SMALL_W : BIG_W;
                const h = k === O.Small ? SMALL_H : BIG_H;
                for (let j = 0; j < Math.min(3, cnt); j++) {
                    const hv = hash(i * 4 + j);
                    drawCactus(ctx, ox + j * (w + CLUMP_GAP), w, h - (cnt > 1 && j === 1 ? 0 : Math.floor(hv * 10)), hv, ink, tile);
                }
            } else drawMoth(ctx, ox, MOTH_B[k - O.MothLow]!, ink, bg, tt, hash(i));
        }

        // The player.
        const fy = GY - py;
        const air = py > 0.5;
        const step = air || dead ? 0 : Math.floor(d / 32) % 2;
        const fill = av ? (tile ? accent : avatarFill(ctx, av, 18)) : ACCENT;
        const eye = "#ffffff";
        if (dead) {
            const f = dead / DEATH_MS;
            ctx.fillStyle = soft;
            for (let i = 0; i < (tile ? 5 : 10); i++) {
                const a = -Math.PI * (0.1 + 0.8 * hash(i + 31));
                const r = 20 + f * (60 + 60 * hash(i + 7));
                ctx.globalAlpha = 1 - f;
                ctx.beginPath();
                ctx.arc(PX + 40 + Math.cos(a) * r, fy - 30 + Math.sin(a) * r, 8 + 8 * hash(i), 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 1;
        }
        drawHopper(ctx, PX, fy, duck && !air, air, step, fill, av && av.pat !== 0 ? (AVATAR_COLORS[av.fg] ?? accent) : accent, ink, eye, dead > 0, tile);
        ctx.restore();

        // Score (flashes every 100).
        const flash = score >= 100 && score % 100 < 6 && Math.floor(tt / 110) % 2 === 0;
        const label = String(score).padStart(5, "0");
        if (!(score >= 100 && score % 100 < 6) || flash) text(ctx, label, 960, 60, tile ? 60 : 40, flash ? accent : ink, "right");
        if (dead) {
            const a = Math.min(1, dead / 250);
            ctx.globalAlpha = a;
            text(ctx, "OUCH!", 500, 380, tile ? 110 : 80, ink);
            if (!tile) text(ctx, `${score} POINTS`, 500, 470, 34, ink);
            ctx.globalAlpha = 1;
        }
    },
};
