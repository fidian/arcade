// Kart racer: everyone drives three laps of a twisty loop seen from above. Grab item
// boxes for boosts, oil slicks, bouncing stars and shields; boost pads and grass change
// your speed and the barriers bounce you back. Finishing order scores the round.
import { circle, clear, roundRect, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";
import { CPS, TRACKS, geo, locate, type Geo, type Loc } from "./tracks";

export const LAPS = 3;
const KR = 17; // kart collision radius
const SUB = 2; // physics substeps per tick
const COUNT_MS = 3000; // countdown before the start
const AFTER_FIRST_MS = 25000; // round ends this long after the first finisher
const ACC = 400; // forward acceleration, units/s²
const BRAKE = 950;
const REV = 150; // top reverse speed
const VMAX = 440;
const VGRASS = 190;
const VBOOST = 650;
const TURN = 2.9; // rad/s at speed
const GRIP = 7.5; // lateral grip (1/s)
const DRIFT_GRIP = 3.2;
const GRASS_GRIP = 5;
const WALL_E = 0.45; // barrier bounce
const BUMP_E = 0.7; // kart-kart bounce
const SPIN_MS = 1100;
const SHIELD_MS = 3500;
const PAD_MS = 700;
const ROLL_MS = 900;
const BOX_MS = 2500;
const SHOT_MS = 3600;
const SHOT_V = 720;
const SHOT_R = 13;
const SLICK_R = 22;
const SLICK_MS = 22000;
const MAX_SHOTS = 30;
const MAX_SLICKS = 30;
const CELL = 64;

/** Item ids. 0 = none. */
export const IT_BOOST = 1;
export const IT_OIL = 2;
export const IT_STAR = 3;
export const IT_SHIELD = 4;

// Kart flags in the view.
export const F_SPIN = 1;
export const F_SHIELD = 2;
export const F_BOOST = 4;
export const F_GRASS = 8;
export const F_DONE = 16;
export const F_ROLL = 32;

const K_LEFT = 1;
const K_RIGHT = 2;
const K_UP = 4;
const K_DOWN = 8;

export interface Kart {
    id: string;
    av: Avatar;
    x: number;
    y: number;
    vx: number;
    vy: number;
    h: number; // heading (radians)
    keys: number; // held arrow keys (bitmask)
    sa: number; // drag stick angle
    sm: number; // drag stick magnitude
    loc: Loc;
    lap: number; // laps completed
    cp: number; // checkpoints passed this lap
    rel: number; // progress within the lap (samples, capped at the next checkpoint)
    item: number;
    roll: number; // ms until the rolled item is ready
    rollItem: number;
    boost: number;
    spin: number;
    spinDir: number;
    shield: number;
    fin: number; // finishing order, -1 = racing
    ft: number; // finish time ms
    lapT: number; // race time at the start of this lap
    best: number; // best lap ms (practice)
    bumpCd: number;
    grass: boolean;
    place: number;
}

interface Shot {
    x: number;
    y: number;
    vx: number;
    vy: number;
    loc: Loc;
    age: number;
    own: string;
}

interface Slick {
    x: number;
    y: number;
    age: number;
    own: string;
}

interface Eff {
    k: number; // 0 spin burst, 1 box pop, 2 bump spark
    x: number;
    y: number;
    t: number;
}

export interface RacerState {
    rng: Rng;
    demo: boolean;
    tr: number;
    ks: Kart[];
    ph: 0 | 1; // countdown, racing
    phT: number;
    raceT: number; // ms since the start light
    firstFin: number; // race time of the first finisher, -1 none
    finN: number;
    boxes: number[]; // ms until each box is back (0 = there)
    shots: Shot[];
    slicks: Slick[];
    effs: Eff[];
    ver: number;
    fx: { p?: string; s: string }[];
    lastBeep: number;
    // spatial grid (reused)
    head: Int32Array;
    next: Int32Array;
    gw: number;
    gh: number;
}

/** Per kart: [x, y, angle deg, laps done, progress (units), place, flags, item, time tenths]. */
export type KartRow = number[];

export interface RacerStatic {
    tr: number;
    /** Laps to finish; 0 = practice. */
    L: number;
    n: [string, Badge][];
}

export interface RacerView {
    ph: number;
    c: number; // countdown seconds
    tm: number; // race seconds
    fl: number; // seconds until the forced finish, -1 none
    b: number; // item boxes present (bitmask)
    o: number[]; // objects [type 0 slick / 1 star, x, y, ...]
    e: number[]; // effects [kind, x, y, age tenths, ...]
    k: KartRow[];
    staticData?: RacerStatic;
    fx?: unknown;
}

const sounds: SoundTable = {
    beep: [{ f: 520, d: 0.14, w: "square", v: 0.18 }],
    go: [
        { f: 784, d: 0.1, w: "square", v: 0.2 },
        { f: 1568, d: 0.3, w: "square", v: 0.18, at: 0.1 },
    ],
    box: [
        { f: 900, to: 1400, d: 0.06, w: "triangle", v: 0.15 },
        { f: 1400, to: 2000, d: 0.06, w: "triangle", v: 0.12, at: 0.06 },
    ],
    got: [{ f: 1047, d: 0.08, w: "triangle", v: 0.15 }],
    boost: [{ f: 220, to: 880, d: 0.3, w: "sawtooth", v: 0.12 }],
    pad: [{ f: 330, to: 990, d: 0.15, w: "sawtooth", v: 0.1 }],
    oil: [{ f: 160, to: 60, d: 0.2, noise: true, v: 0.15 }],
    throw: [{ f: 1200, to: 500, d: 0.15, w: "triangle", v: 0.15 }],
    shield: [
        { f: 600, to: 900, d: 0.12, w: "sine", v: 0.2 },
        { f: 900, to: 1200, d: 0.12, w: "sine", v: 0.15, at: 0.1 },
    ],
    spin: [
        { f: 700, to: 200, d: 0.35, w: "square", v: 0.15 },
        { f: 400, d: 0.15, noise: true, v: 0.1, at: 0.05 },
    ],
    bump: [{ f: 150, to: 80, d: 0.07, w: "triangle", v: 0.25 }],
    lap: [
        { f: 660, d: 0.08, w: "square", v: 0.15 },
        { f: 880, d: 0.12, w: "square", v: 0.15, at: 0.08 },
    ],
    final: [
        { f: 660, d: 0.08, w: "square", v: 0.15 },
        { f: 880, d: 0.08, w: "square", v: 0.15, at: 0.09 },
        { f: 1175, d: 0.2, w: "square", v: 0.15, at: 0.18 },
    ],
    finish: [
        { f: 523, d: 0.1, w: "triangle", v: 0.2 },
        { f: 659, d: 0.1, w: "triangle", v: 0.2, at: 0.1 },
        { f: 784, d: 0.1, w: "triangle", v: 0.2, at: 0.2 },
        { f: 1047, d: 0.35, w: "triangle", v: 0.2, at: 0.3 },
    ],
};

// ---------------------------------------------------------------- helpers

function wrapA(a: number) {
    return Math.atan2(Math.sin(a), Math.cos(a));
}

function clampN(v: unknown, lo: number, hi: number, def = lo): number {
    return typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def;
}

function emptyLoc(): Loc {
    return { i: 0, f: 0, lat: 0 };
}

/** Grid slot k on the start line: [x, y, heading, sample]. */
function gridSlot(g: Geo, k: number): [number, number, number, number] {
    const row = Math.floor(k / 4);
    const col = k % 4;
    const back = 46 + row * 54 + (col % 2) * 18;
    const i = (((g.n - Math.round(back / g.sp)) % g.n) + g.n) % g.n;
    const lat = (col - 1.5) * 42;
    return [g.x[i]! - g.ty[i]! * lat, g.y[i]! + g.tx[i]! * lat, Math.atan2(g.ty[i]!, g.tx[i]!), i];
}

function newKart(p: ArenaPlayer): Kart {
    return {
        id: p.id,
        av: p.av,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        h: 0,
        keys: 0,
        sa: 0,
        sm: 0,
        loc: emptyLoc(),
        lap: 0,
        cp: 0,
        rel: 0,
        item: 0,
        roll: 0,
        rollItem: 0,
        boost: 0,
        spin: 0,
        spinDir: 1,
        shield: 0,
        fin: -1,
        ft: 0,
        lapT: 0,
        best: 0,
        bumpCd: 0,
        grass: false,
        place: 1,
    };
}

function placeOnGrid(s: RacerState, k: Kart, slot: number) {
    const g = geo(s.tr);
    const [x, y, h, i] = gridSlot(g, slot);
    k.x = x;
    k.y = y;
    k.h = h;
    k.vx = k.vy = 0;
    locate(g, x, y, i, k.loc);
    k.lap = 0;
    k.cp = 0;
    updateRel(g, k);
}

function updateRel(g: Geo, k: Kart) {
    const n = g.n;
    const f = k.loc.f;
    let rel = f;
    if (k.cp === 0 && f > n / 2) rel = f - n;
    else if (k.cp === CPS - 1 && f < n / 2) rel = f + n;
    const cap = k.cp < CPS - 1 ? g.cps[k.cp + 1]! : n;
    k.rel = Math.min(rel, cap);
}

function total(s: RacerState, k: Kart) {
    return k.lap * geo(s.tr).n + k.rel;
}

function rankAll(s: RacerState) {
    const order = s.ks.slice();
    const tot = new Map(order.map((k) => [k, total(s, k)]));
    order.sort((a, b) => {
        const fa = a.fin >= 0 ? 0 : 1;
        const fb = b.fin >= 0 ? 0 : 1;
        if (fa !== fb) return fa - fb;
        if (fa === 0) return a.fin - b.fin;
        return tot.get(b)! - tot.get(a)!;
    });
    order.forEach((k, i) => (k.place = i + 1));
}

function push(s: RacerState, f: { p?: string; s: string }) {
    if (s.fx.length < 60) s.fx.push(f);
}

function eff(s: RacerState, k: number, x: number, y: number) {
    if (s.effs.length >= 14) s.effs.shift();
    s.effs.push({ k, x, y, t: 0 });
}

/** Pick an item: karts further back get better odds of boosts and stars. */
function rollItem(s: RacerState, k: Kart): number {
    const n = s.ks.length;
    const f = n > 1 ? (k.place - 1) / (n - 1) : 0.5;
    const w = [1 + 3 * f, 3 - 2.2 * f, 1.2 + 1.8 * f, 2.2 - 1.4 * f];
    let r = s.rng.next() * (w[0]! + w[1]! + w[2]! + w[3]!);
    for (let i = 0; i < 4; i++) {
        r -= w[i]!;
        if (r < 0) return i + 1;
    }
    return IT_BOOST;
}

function racing(s: RacerState, k: Kart) {
    return s.demo || k.fin < 0;
}

function spinOut(s: RacerState, k: Kart): boolean {
    if (k.shield > 0 || k.spin > 0 || !racing(s, k)) return false;
    k.spin = SPIN_MS;
    k.spinDir = s.rng.next() < 0.5 ? -1 : 1;
    k.vx *= 0.3;
    k.vy *= 0.3;
    k.boost = 0;
    eff(s, 0, k.x, k.y);
    push(s, { p: k.id, s: "spin" });
    return true;
}

function useItem(s: RacerState, k: Kart) {
    if (s.ph !== 1 || k.item === 0 || k.roll > 0 || k.spin > 0 || !racing(s, k)) return;
    const c = Math.cos(k.h);
    const sn = Math.sin(k.h);
    switch (k.item) {
        case IT_BOOST: {
            const n = s.ks.length;
            const f = n > 1 ? (k.place - 1) / (n - 1) : 0.5;
            k.boost = 1100 + 900 * f;
            const vf = k.vx * c + k.vy * sn;
            if (vf < 520) {
                k.vx += c * (520 - vf);
                k.vy += sn * (520 - vf);
            }
            push(s, { p: k.id, s: "boost" });
            break;
        }
        case IT_OIL:
            if (s.slicks.length >= MAX_SLICKS) s.slicks.shift();
            s.slicks.push({ x: k.x - c * 34, y: k.y - sn * 34, age: 0, own: k.id });
            push(s, { p: k.id, s: "oil" });
            break;
        case IT_STAR: {
            if (s.shots.length >= MAX_SHOTS) s.shots.shift();
            const vf = Math.max(0, k.vx * c + k.vy * sn);
            const v = SHOT_V + vf * 0.6;
            const loc = emptyLoc();
            locate(geo(s.tr), k.x, k.y, k.loc.i, loc);
            s.shots.push({ x: k.x + c * 26, y: k.y + sn * 26, vx: c * v, vy: sn * v, loc, age: 0, own: k.id });
            push(s, { p: k.id, s: "throw" });
            break;
        }
        case IT_SHIELD:
            k.shield = SHIELD_MS;
            push(s, { p: k.id, s: "shield" });
            break;
    }
    k.item = 0;
}

// ---------------------------------------------------------------- physics

function drive(s: RacerState, g: Geo, k: Kart, sd: number) {
    const c = Math.cos(k.h);
    const sn = Math.sin(k.h);
    let vf = k.vx * c + k.vy * sn;
    let vl = -k.vx * sn + k.vy * c;
    let throttle = 0;
    let omega = 0;
    let steerAbs = 0;
    if (k.spin <= 0) {
        const turnF = Math.max(0.3, Math.min(1, Math.abs(vf) / 140));
        if (k.keys) {
            const steer = (k.keys & K_RIGHT ? 1 : 0) - (k.keys & K_LEFT ? 1 : 0);
            throttle = k.keys & K_DOWN ? -1 : 1;
            omega = steer * TURN * turnF * (vf < -5 ? -1 : 1);
            steerAbs = Math.abs(steer);
        } else if (k.sm > 0.15) {
            // Drag stick: point where you want to go (the camera doesn't rotate).
            const diff = wrapA(k.sa - k.h);
            throttle = Math.abs(diff) > 2.4 && k.sm > 0.6 ? -1 : 1;
            const steer = Math.max(-1, Math.min(1, diff * 2.5)) * Math.min(1, k.sm * 1.4);
            omega = steer * TURN * turnF;
            steerAbs = Math.abs(steer);
        } else throttle = 1;
    }
    const boosting = k.boost > 0;
    const cap = boosting ? (k.grass ? 460 : VBOOST) : k.grass ? VGRASS : VMAX;
    if (throttle > 0) {
        if (vf < 0) vf = Math.min(0, vf + BRAKE * sd);
        else if (vf < cap) vf = Math.min(cap, vf + (boosting ? ACC * 2.5 : ACC) * sd);
    } else if (throttle < 0) {
        if (vf > 0) vf = Math.max(0, vf - BRAKE * sd);
        else vf = Math.max(-REV, vf - 320 * sd);
    } else vf *= Math.exp(-2.2 * sd);
    if (vf > cap) vf -= (vf - cap) * Math.min(1, 3.5 * sd);
    const grip = k.spin > 0 ? 2 : k.grass ? GRASS_GRIP : steerAbs > 0.6 && vf > 300 ? DRIFT_GRIP : GRIP;
    vl *= Math.exp(-grip * sd);
    k.vx = c * vf - sn * vl;
    k.vy = sn * vf + c * vl;
    k.h = wrapA(k.h + omega * sd);
    k.x += k.vx * sd;
    k.y += k.vy * sd;
    locate(g, k.x, k.y, k.loc.i, k.loc);
    // Barrier.
    const lim = g.wall - KR;
    const lat = k.loc.lat;
    if (Math.abs(lat) > lim) {
        const i = k.loc.i;
        const sg = lat > 0 ? 1 : -1;
        const nx = -g.ty[i]! * sg;
        const ny = g.tx[i]! * sg;
        const over = Math.abs(lat) - lim;
        k.x -= nx * over;
        k.y -= ny * over;
        const vn = k.vx * nx + k.vy * ny;
        if (vn > 0) {
            k.vx -= nx * vn * (1 + WALL_E);
            k.vy -= ny * vn * (1 + WALL_E);
            k.vx *= 0.9;
            k.vy *= 0.9;
            if (vn > 220 && k.bumpCd <= 0) {
                k.bumpCd = 400;
                push(s, { p: k.id, s: "bump" });
                eff(s, 2, k.x + nx * KR, k.y + ny * KR);
            }
        }
        k.loc.lat = sg * lim;
    }
    k.grass = Math.abs(k.loc.lat) > g.hw;
    if (s.ph !== 1) return;
    // Boost pads.
    for (const p of g.pads) {
        let d = k.loc.f - p.i;
        if (d > g.n / 2) d -= g.n;
        if (d < -g.n / 2) d += g.n;
        if (Math.abs(d * g.sp) < 34 && Math.abs(k.loc.lat - p.lat) < 34) {
            if (k.boost < PAD_MS / 2) push(s, { p: k.id, s: "pad" });
            k.boost = Math.max(k.boost, PAD_MS);
        }
    }
    // Item boxes.
    if (racing(s, k)) {
        const rr = (KR + 18) * (KR + 18);
        for (let b = 0; b < g.boxes.length; b++) {
            if (s.boxes[b]! > 0) continue;
            const bx = g.boxes[b]!;
            const dx = bx.x - k.x;
            const dy = bx.y - k.y;
            if (dx * dx + dy * dy > rr) continue;
            s.boxes[b] = BOX_MS;
            eff(s, 1, bx.x, bx.y);
            if (k.item === 0 && k.roll <= 0) {
                k.roll = ROLL_MS;
                k.rollItem = rollItem(s, k);
                push(s, { p: k.id, s: "box" });
            }
        }
    }
    // Checkpoints and laps.
    const n = g.n;
    const seg = n / CPS;
    const f = k.loc.f;
    if (k.cp < CPS - 1) {
        const tgt = g.cps[k.cp + 1]!;
        if (f >= tgt && f < tgt + seg * 0.6) k.cp++;
    } else if (f < seg * 0.6) {
        k.cp = 0;
        k.lap++;
        const lt = s.raceT - k.lapT;
        k.lapT = s.raceT;
        if (lt > 0 && (k.best === 0 || lt < k.best)) k.best = lt;
        if (!s.demo && k.fin < 0 && k.lap >= LAPS) {
            k.fin = s.finN++;
            k.ft = s.raceT;
            k.item = 0;
            k.roll = 0;
            if (s.firstFin < 0) s.firstFin = s.raceT;
            push(s, { p: k.id, s: "finish" });
        } else if (!s.demo && k.lap === LAPS - 1) push(s, { p: k.id, s: "final" });
        else if (k.fin < 0) push(s, { p: k.id, s: "lap" });
    }
    updateRel(g, k);
}

function mass(k: Kart) {
    return k.shield > 0 ? 3 : k.boost > 0 ? 1.8 : 1;
}

function buildGrid(s: RacerState, g: Geo) {
    s.head.fill(-1);
    for (let i = 0; i < s.ks.length; i++) {
        const k = s.ks[i]!;
        const c = cellOf(s, g, k.x, k.y);
        s.next[i] = s.head[c]!;
        s.head[c] = i;
    }
}

function cellOf(s: RacerState, g: Geo, x: number, y: number) {
    const cx = Math.max(0, Math.min(s.gw - 1, Math.floor((x - g.bb[0]) / CELL)));
    const cy = Math.max(0, Math.min(s.gh - 1, Math.floor((y - g.bb[1]) / CELL)));
    return cx + cy * s.gw;
}

/** Call fn(kart index) for karts in the 3x3 cells around (x, y). */
function near(s: RacerState, g: Geo, x: number, y: number, fn: (j: number) => boolean | void) {
    const cx = Math.max(0, Math.min(s.gw - 1, Math.floor((x - g.bb[0]) / CELL)));
    const cy = Math.max(0, Math.min(s.gh - 1, Math.floor((y - g.bb[1]) / CELL)));
    for (let yy = Math.max(0, cy - 1); yy <= Math.min(s.gh - 1, cy + 1); yy++) {
        for (let xx = Math.max(0, cx - 1); xx <= Math.min(s.gw - 1, cx + 1); xx++) {
            let j = s.head[xx + yy * s.gw]!;
            let guard = 0;
            while (j >= 0 && guard++ < 64) {
                if (fn(j)) return;
                j = s.next[j]!;
            }
        }
    }
}

function collide(s: RacerState, g: Geo) {
    buildGrid(s, g);
    const r2 = KR * 2;
    for (let i = 0; i < s.ks.length; i++) {
        const a = s.ks[i]!;
        if (!racing(s, a)) continue;
        near(s, g, a.x, a.y, (j) => {
            if (j <= i) return;
            const b = s.ks[j]!;
            if (!racing(s, b)) return;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 >= r2 * r2) return;
            const d = Math.sqrt(d2);
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            const ia = 1 / mass(a);
            const ib = 1 / mass(b);
            const over = r2 - d;
            a.x -= nx * over * (ia / (ia + ib));
            a.y -= ny * over * (ia / (ia + ib));
            b.x += nx * over * (ib / (ia + ib));
            b.y += ny * over * (ib / (ia + ib));
            const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
            if (rv < 0) {
                const jj = (-(1 + BUMP_E) * rv) / (ia + ib) + 30;
                a.vx -= jj * ia * nx;
                a.vy -= jj * ia * ny;
                b.vx += jj * ib * nx;
                b.vy += jj * ib * ny;
                if (-rv > 140) {
                    if (s.effs.length < 14) eff(s, 2, a.x + nx * KR, a.y + ny * KR);
                    for (const k of [a, b]) {
                        if (k.bumpCd <= 0) {
                            k.bumpCd = 400;
                            push(s, { p: k.id, s: "bump" });
                        }
                    }
                }
            }
        });
    }
}

function moveShots(s: RacerState, g: Geo, sd: number) {
    const lim = g.wall - SHOT_R;
    for (const sh of s.shots) {
        sh.x += sh.vx * sd;
        sh.y += sh.vy * sd;
        locate(g, sh.x, sh.y, sh.loc.i, sh.loc);
        const lat = sh.loc.lat;
        if (Math.abs(lat) > lim) {
            const i = sh.loc.i;
            const sg = lat > 0 ? 1 : -1;
            const nx = -g.ty[i]! * sg;
            const ny = g.tx[i]! * sg;
            const over = Math.abs(lat) - lim;
            sh.x -= nx * over * 2;
            sh.y -= ny * over * 2;
            const vn = sh.vx * nx + sh.vy * ny;
            if (vn > 0) {
                sh.vx -= 2 * vn * nx;
                sh.vy -= 2 * vn * ny;
            }
        }
    }
}

function hits(s: RacerState, g: Geo) {
    buildGrid(s, g);
    const rs = (KR + SHOT_R) * (KR + SHOT_R);
    s.shots = s.shots.filter((sh) => {
        let gone = false;
        near(s, g, sh.x, sh.y, (j) => {
            const k = s.ks[j]!;
            if (!racing(s, k) || (k.id === sh.own && sh.age < 400)) return;
            const dx = k.x - sh.x;
            const dy = k.y - sh.y;
            if (dx * dx + dy * dy > rs) return;
            if (k.spin > 0) return;
            if (!spinOut(s, k)) eff(s, 1, sh.x, sh.y); // shield pops the star
            gone = true;
            return true;
        });
        return !gone;
    });
    const rl = (KR + SLICK_R) * (KR + SLICK_R);
    s.slicks = s.slicks.filter((sl) => {
        let gone = false;
        near(s, g, sl.x, sl.y, (j) => {
            const k = s.ks[j]!;
            if (!racing(s, k) || (k.id === sl.own && sl.age < 600) || k.spin > 0) return;
            const dx = k.x - sl.x;
            const dy = k.y - sl.y;
            if (dx * dx + dy * dy > rl) return;
            if (spinOut(s, k) || k.shield > 0) {
                gone = true;
                return true;
            }
        });
        return !gone;
    });
}

// ---------------------------------------------------------------- view diff

interface RacerDiff {
    /** Top-level fields that changed. */
    g?: Partial<Omit<RacerView, "k">>;
    /** Moves: [i, dx, dy, da, dprog, ...] where only position, angle and progress changed. */
    m?: number[];
    /** Whole rows: [i, row]. */
    r?: [number, KartRow][];
}

const TOP: (keyof RacerView)[] = ["ph", "c", "tm", "fl", "b", "o", "e"];

function sameArr(a: number[] | undefined, b: number[] | undefined) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

export function racerDiff(prev: RacerView, next: RacerView): RacerDiff | null {
    if (!prev || !next || !Array.isArray(prev.k) || prev.k.length !== next.k.length) return null;
    const d: RacerDiff = {};
    const g: Record<string, unknown> = {};
    for (const key of TOP) {
        const a = prev[key];
        const b = next[key];
        if (Array.isArray(b) ? !sameArr(a as number[], b) : a !== b) g[key] = b;
    }
    if (Object.keys(g).length) d.g = g as RacerDiff["g"];
    const m: number[] = [];
    const r: [number, KartRow][] = [];
    for (let i = 0; i < next.k.length; i++) {
        const a = prev.k[i]!;
        const b = next.k[i]!;
        if (sameArr(a, b)) continue;
        let tailSame = a.length === b.length;
        for (let q = 5; tailSame && q < b.length; q++) if (a[q] !== b[q]) tailSame = false;
        if (tailSame && a[3] === b[3]) m.push(i, b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!, b[4]! - a[4]!);
        else r.push([i, b]);
    }
    if (m.length) d.m = m;
    if (r.length) d.r = r;
    return d;
}

export function racerPatch(prev: RacerView, d: RacerDiff): RacerView {
    const out: RacerView = { ...prev, ...(d.g ?? {}), k: prev.k.slice() };
    const m = d.m ?? [];
    for (let q = 0; q + 4 < m.length; q += 5) {
        const i = m[q]!;
        const a = out.k[i];
        if (!a) throw new Error("move for a missing kart");
        const row = a.slice();
        row[0] = a[0]! + m[q + 1]!;
        row[1] = a[1]! + m[q + 2]!;
        row[2] = a[2]! + m[q + 3]!;
        row[4] = a[4]! + m[q + 4]!;
        out.k[i] = row;
    }
    for (const [i, row] of d.r ?? []) {
        if (i < 0 || i >= out.k.length) throw new Error("row for a missing kart");
        out.k[i] = row;
    }
    return out;
}

// ---------------------------------------------------------------- rendering

const ITEM_COL = ["#ffffff", "#ff9f1c", "#9b5de5", "#ffe14d", "#3ef0b0"];

function ordinal(n: number) {
    const s = n % 100 >= 11 && n % 100 <= 13 ? "TH" : (["TH", "ST", "ND", "RD"][n % 10] ?? "TH");
    return `${n}${s}`;
}

function fmtTime(tenths: number) {
    const t = Math.max(0, Math.floor(tenths));
    const m = Math.floor(t / 600);
    const s = Math.floor((t % 600) / 10);
    return `${m}:${String(s).padStart(2, "0")}.${t % 10}`;
}

function starPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot: number, pts = 5, inner = 0.45) {
    ctx.beginPath();
    for (let i = 0; i < pts * 2; i++) {
        const a = rot + (i * Math.PI) / pts;
        const rr = i % 2 ? r * inner : r;
        ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
}

function drawItemIcon(ctx: CanvasRenderingContext2D, item: number, x: number, y: number, r: number, t: number) {
    switch (item) {
        case IT_BOOST: {
            // Twin chevrons.
            ctx.fillStyle = ITEM_COL[1]!;
            for (const o of [-0.45, 0.25]) {
                ctx.beginPath();
                ctx.moveTo(x + (o - 0.25) * r, y - 0.7 * r);
                ctx.lineTo(x + (o + 0.35) * r, y);
                ctx.lineTo(x + (o - 0.25) * r, y + 0.7 * r);
                ctx.lineTo(x + (o - 0.05) * r, y + 0.7 * r);
                ctx.lineTo(x + (o + 0.55) * r, y);
                ctx.lineTo(x + (o - 0.05) * r, y - 0.7 * r);
                ctx.closePath();
                ctx.fill();
            }
            break;
        }
        case IT_OIL:
            ctx.fillStyle = "#1b1028";
            ctx.beginPath();
            ctx.ellipse(x, y + r * 0.1, r * 0.8, r * 0.55, 0, 0, Math.PI * 2);
            ctx.fill();
            circle(ctx, x - r * 0.55, y - r * 0.35, r * 0.25, "#1b1028");
            ctx.fillStyle = ITEM_COL[2]!;
            ctx.beginPath();
            ctx.ellipse(x - r * 0.2, y - r * 0.05, r * 0.35, r * 0.14, -0.3, 0, Math.PI * 2);
            ctx.fill();
            break;
        case IT_STAR:
            ctx.fillStyle = ITEM_COL[3]!;
            starPath(ctx, x, y, r * 0.85, t / 150);
            ctx.fill();
            ctx.lineWidth = Math.max(1, r * 0.12);
            ctx.strokeStyle = "#ff4fa0";
            ctx.stroke();
            break;
        case IT_SHIELD:
            ctx.strokeStyle = ITEM_COL[4]!;
            ctx.lineWidth = Math.max(1, r * 0.18);
            ctx.beginPath();
            for (let i = 0; i < 6; i++) {
                const a = Math.PI / 6 + (i * Math.PI) / 3;
                ctx.lineTo(x + Math.cos(a) * r * 0.8, y + Math.sin(a) * r * 0.8);
            }
            ctx.closePath();
            ctx.stroke();
            ctx.fillStyle = "rgba(62,240,176,0.3)";
            ctx.fill();
            break;
    }
}

interface Deco {
    pts: number[]; // x, y, r
}
const decoCache: (Deco | undefined)[] = [];

/** Scenery dots (bushes, rocks, snow piles) placed outside the barrier. Cached per track. */
function deco(tr: number, g: Geo): Deco {
    const k = Math.max(0, Math.min(TRACKS.length - 1, tr));
    const c = decoCache[k];
    if (c) return c;
    const rng = new Rng(9001 + k * 77);
    const pts: number[] = [];
    const lim = (g.wall + 50) * (g.wall + 50);
    for (let tries = 0; tries < 400 && pts.length < 70 * 3; tries++) {
        const x = rng.range(g.bb[0], g.bb[2]);
        const y = rng.range(g.bb[1], g.bb[3]);
        let ok = true;
        for (let i = 0; i < g.n && ok; i += 3) {
            const dx = x - g.x[i]!;
            const dy = y - g.y[i]!;
            if (dx * dx + dy * dy < lim) ok = false;
        }
        if (ok) pts.push(Math.round(x), Math.round(y), Math.round(rng.range(14, 34)));
    }
    return (decoCache[k] = { pts });
}

function trackPath(ctx: CanvasRenderingContext2D, g: Geo, step = 1) {
    ctx.beginPath();
    ctx.moveTo(g.x[0]!, g.y[0]!);
    for (let i = step; i < g.n; i += step) ctx.lineTo(g.x[i]!, g.y[i]!);
    ctx.closePath();
}

function drawTrack(ctx: CanvasRenderingContext2D, tr: number, g: Geo, t: number, tile: boolean, boxes: number) {
    const [, grass, asphalt, barrier] = g.def.pal;
    const step = tile ? 3 : 1;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // Scenery.
    const dc = deco(tr, g);
    ctx.fillStyle = "rgba(255,255,255,0.07)";
    for (let i = 0; i + 2 < dc.pts.length; i += 3) {
        ctx.beginPath();
        ctx.arc(dc.pts[i]!, dc.pts[i + 1]!, dc.pts[i + 2]!, 0, Math.PI * 2);
        ctx.fill();
    }
    trackPath(ctx, g, step);
    // Barrier: glowing band with a dashed stripe.
    ctx.strokeStyle = barrier;
    ctx.lineWidth = g.wall * 2 + 26;
    ctx.stroke();
    if (!tile) {
        ctx.strokeStyle = "#1a1a22";
        ctx.setLineDash([44, 44]);
        ctx.lineWidth = g.wall * 2 + 26;
        ctx.stroke();
        ctx.setLineDash([]);
    }
    ctx.strokeStyle = grass;
    ctx.lineWidth = g.wall * 2;
    ctx.stroke();
    // Curbs.
    ctx.strokeStyle = "#f4f4f8";
    ctx.lineWidth = g.hw * 2 + 14;
    ctx.stroke();
    if (!tile) {
        ctx.strokeStyle = "#ff3d6e";
        ctx.setLineDash([26, 26]);
        ctx.stroke();
        ctx.setLineDash([]);
    }
    ctx.strokeStyle = asphalt;
    ctx.lineWidth = g.hw * 2;
    ctx.stroke();
    if (!tile) {
        ctx.strokeStyle = "rgba(255,255,255,0.18)";
        ctx.lineWidth = 4;
        ctx.setLineDash([34, 40]);
        ctx.stroke();
        ctx.setLineDash([]);
    }
    // Start / finish: a checkered strip across the asphalt.
    {
        const tx = g.tx[0]!;
        const ty = g.ty[0]!;
        ctx.save();
        ctx.translate(g.x[0]!, g.y[0]!);
        ctx.rotate(Math.atan2(ty, tx));
        const sq = 14;
        const cols = Math.ceil((g.hw * 2) / sq);
        for (let r = 0; r < 2; r++)
            for (let c = 0; c < cols; c++) {
                ctx.fillStyle = (r + c) % 2 ? "#111" : "#fff";
                ctx.fillRect(-sq + r * sq, -g.hw + c * sq, sq, Math.min(sq, g.hw * 2 - c * sq));
            }
        ctx.restore();
    }
    // Boost pads.
    for (const p of g.pads) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.a);
        ctx.fillStyle = "#ff7a1a";
        roundRect(ctx, -34, -30, 68, 60, 10);
        ctx.fill();
        const ph = tile ? 0 : Math.floor(t / 120) % 3;
        for (let c = 0; c < 3; c++) {
            ctx.fillStyle = c === ph ? "#fff6b0" : "#ffd23f";
            const x0 = -24 + c * 18;
            ctx.beginPath();
            ctx.moveTo(x0, -20);
            ctx.lineTo(x0 + 14, 0);
            ctx.lineTo(x0, 20);
            ctx.lineTo(x0 + 7, 20);
            ctx.lineTo(x0 + 21, 0);
            ctx.lineTo(x0 + 7, -20);
            ctx.closePath();
            ctx.fill();
        }
        ctx.restore();
    }
    // Item boxes: spinning crystal cubes.
    for (let b = 0; b < g.boxes.length && b < 31; b++) {
        if (!(boxes & (1 << b))) continue;
        const bx = g.boxes[b]!;
        ctx.save();
        ctx.translate(bx.x, bx.y);
        ctx.rotate(tile ? 0.4 : t / 600 + b);
        ctx.fillStyle = "rgba(120,220,255,0.55)";
        roundRect(ctx, -17, -17, 34, 34, 7);
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = `hsl(${(t / 8 + b * 40) % 360},100%,75%)`;
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = "#fff";
        starPath(ctx, bx.x, bx.y, 10, 0, 4, 0.35);
        ctx.fill();
    }
}

function drawKart(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    ang: number,
    badge: Badge | undefined,
    flags: number,
    sc: number,
    t: number,
    tile: boolean,
) {
    const col = badgeColor(badge);
    const acc = badgeAccent(badge);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(sc, sc);
    if (flags & F_SHIELD && !tile) {
        ctx.fillStyle = "rgba(62,240,176,0.18)";
        ctx.beginPath();
        ctx.arc(0, 0, 32, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.rotate(ang);
    if (!tile) {
        ctx.fillStyle = "rgba(0,0,0,0.3)";
        roundRect(ctx, -21, -12, 46, 30, 9);
        ctx.fill();
    }
    if (flags & F_BOOST) {
        const fl = tile ? 1 : 0.7 + 0.3 * Math.sin(t / 30);
        ctx.fillStyle = "#ffb347";
        ctx.beginPath();
        ctx.moveTo(-22, -8);
        ctx.lineTo(-22 - 26 * fl, 0);
        ctx.lineTo(-22, 8);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#fff3a0";
        ctx.beginPath();
        ctx.moveTo(-22, -4);
        ctx.lineTo(-22 - 14 * fl, 0);
        ctx.lineTo(-22, 4);
        ctx.closePath();
        ctx.fill();
    }
    // Wheels.
    ctx.fillStyle = "#121218";
    for (const wx of [-14, 12]) for (const wy of [-17, 10]) ctx.fillRect(wx - 6, wy, 13, 7);
    // Body.
    ctx.fillStyle = col;
    roundRect(ctx, -22, -13, 44, 26, 8);
    ctx.fill();
    ctx.fillStyle = acc;
    ctx.fillRect(-23, -14, 6, 28); // rear wing
    ctx.fillRect(-14, -3, 30, 6); // racing stripe
    ctx.fillStyle = "#eef2fa";
    ctx.fillRect(17, -10, 6, 20); // front bumper
    ctx.restore();
    // Badge on top (unrotated so it reads upright).
    drawAvatar(ctx, badgeAv(badge), x, y, 10 * sc);
    if (flags & F_SHIELD) {
        ctx.strokeStyle = ITEM_COL[4]!;
        ctx.lineWidth = 3 * sc;
        ctx.beginPath();
        ctx.arc(x, y, 32 * sc, 0, Math.PI * 2);
        ctx.stroke();
    }
    if (flags & F_SPIN && !tile) {
        ctx.fillStyle = "#ffe14d";
        for (let i = 0; i < 3; i++) {
            const a = t / 90 + (i * Math.PI * 2) / 3;
            starPath(ctx, x + Math.cos(a) * 26 * sc, y - 20 * sc + Math.sin(a) * 9 * sc, 6 * sc, a);
            ctx.fill();
        }
    }
}

function rowOf(v: RacerView, i: number) {
    const r = v.k[i] ?? [];
    return {
        x: clampN(r[0], -1000, 5000, 0),
        y: clampN(r[1], -1000, 5000, 0),
        a: (clampN(r[2], -720, 720, 0) * Math.PI) / 180,
        lap: Math.floor(clampN(r[3], 0, 999, 0)),
        place: Math.floor(clampN(r[5], 1, 99, 1)),
        flags: Math.floor(clampN(r[6], 0, 63, 0)),
        item: Math.floor(clampN(r[7], 0, 4, 0)),
        tt: Math.floor(clampN(r[8], 0, 99999, 0)),
    };
}

// ---------------------------------------------------------------- the game

export const racer: ArenaGame<RacerState, RacerView> = {
    id: "racer",
    label: "Kart racer",
    kind: "arena",
    badge: "SOLO/MULTI",
    timeLimitSec: 180,
    help: "Steer: drag / ←→ · ↓ brakes · Tap or Space = use item · 3 laps!",
    sounds,

    init(seed, players, demo) {
        const rng = new Rng(seed);
        const tr = rng.int(TRACKS.length);
        const g = geo(tr);
        const gw = Math.ceil((g.bb[2] - g.bb[0]) / CELL) + 1;
        const gh = Math.ceil((g.bb[3] - g.bb[1]) / CELL) + 1;
        const s: RacerState = {
            rng,
            demo,
            tr,
            ks: [],
            ph: 0,
            phT: 0,
            raceT: 0,
            firstFin: -1,
            finN: 0,
            boxes: g.boxes.map(() => 0),
            shots: [],
            slicks: [],
            effs: [],
            ver: 1,
            fx: [],
            lastBeep: 4,
            head: new Int32Array(gw * gh),
            next: new Int32Array(64),
            gw,
            gh,
        };
        const order = rng.shuffle(players.slice());
        order.forEach((p, slot) => {
            const k = newKart(p);
            s.ks.push(k);
            placeOnGrid(s, k, slot % 48);
        });
        // Keep the roster in the given order (stable view indices); grid order was shuffled.
        s.ks.sort((a, b) => players.findIndex((p) => p.id === a.id) - players.findIndex((p) => p.id === b.id));
        if (s.next.length < s.ks.length) s.next = new Int32Array(s.ks.length * 2);
        rankAll(s);
        return s;
    },

    join(s, pl) {
        const old = s.ks.find((k) => k.id === pl.id);
        if (old) {
            old.av = pl.av;
            s.ver++;
            return;
        }
        const k = newKart(pl);
        placeOnGrid(s, k, s.rng.int(8));
        k.shield = 1500;
        k.lapT = s.raceT;
        s.ks.push(k);
        if (s.next.length < s.ks.length) s.next = new Int32Array(s.ks.length * 2);
        s.ver++;
        rankAll(s);
    },

    leave(s, id) {
        const i = s.ks.findIndex((k) => k.id === id);
        if (i < 0) return;
        s.ks.splice(i, 1);
        s.ver++;
        rankAll(s);
    },

    input(s, id, ev: Input) {
        const k = s.ks.find((q) => q.id === id);
        if (!k || !ev) return;
        const bit = (d: unknown) => (d === "left" ? K_LEFT : d === "right" ? K_RIGHT : d === "up" ? K_UP : d === "down" ? K_DOWN : 0);
        switch (ev.k) {
            case "dir":
                if (ev.src === "key") k.keys |= bit(ev.d);
                break;
            case "dirUp":
                k.keys &= ~bit(ev.d);
                break;
            case "stick":
                // Held keys also send stick events; while keys are down they steer instead.
                if (k.keys) break;
                if (!Number.isFinite(ev.a) || !Number.isFinite(ev.m)) break;
                k.sa = ev.a;
                k.sm = Math.max(0, Math.min(1, ev.m));
                break;
            case "act":
            case "act2":
                useItem(s, k);
                break;
        }
    },

    step(s, dtIn) {
        const dt = Number.isFinite(dtIn) ? Math.max(0, Math.min(100, dtIn)) : 0;
        const g = geo(s.tr);
        s.phT += dt;
        if (s.ph === 0) {
            const left = Math.ceil((COUNT_MS - s.phT) / 1000);
            if (left < s.lastBeep && left > 0) {
                s.lastBeep = left;
                push(s, { s: "beep" });
            }
            if (s.phT >= COUNT_MS) {
                s.ph = 1;
                s.phT = 0;
                push(s, { s: "go" });
                for (const k of s.ks) k.lapT = 0;
            }
        } else s.raceT += dt;
        for (const k of s.ks) {
            k.spin = Math.max(0, k.spin - dt);
            k.shield = Math.max(0, k.shield - dt);
            k.boost = Math.max(0, k.boost - dt);
            k.bumpCd = Math.max(0, k.bumpCd - dt);
            if (k.roll > 0) {
                k.roll -= dt;
                if (k.roll <= 0) {
                    k.roll = 0;
                    if (racing(s, k)) {
                        k.item = k.rollItem;
                        push(s, { p: k.id, s: "got" });
                    }
                }
            }
        }
        if (s.ph === 1) {
            const sd = dt / 1000 / SUB;
            for (let sub = 0; sub < SUB; sub++) {
                for (const k of s.ks) drive(s, g, k, sd);
                collide(s, g);
                moveShots(s, g, sd);
                hits(s, g);
            }
            for (let b = 0; b < s.boxes.length; b++) s.boxes[b] = Math.max(0, s.boxes[b]! - dt);
            for (const sh of s.shots) sh.age += dt;
            for (const sl of s.slicks) sl.age += dt;
            s.shots = s.shots.filter((sh) => sh.age < SHOT_MS);
            s.slicks = s.slicks.filter((sl) => sl.age < SLICK_MS);
        }
        for (const e of s.effs) e.t += dt;
        s.effs = s.effs.filter((e) => e.t < 600);
        rankAll(s);
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        const n = s.ks.length;
        for (const k of s.ks) out[k.id] = (n - k.place + 1) * 10 + (k.fin >= 0 ? 20 : 0);
        return out;
    },

    alive: () => true,

    over(s) {
        if (s.demo || s.ph !== 1 || s.ks.length === 0) return false;
        if (s.ks.every((k) => k.fin >= 0)) return true;
        return s.firstFin >= 0 && s.raceT - s.firstFin >= AFTER_FIRST_MS;
    },

    diff: racerDiff,
    patch: (prev, d) => racerPatch(prev, d as RacerDiff),

    view(s) {
        const g = geo(s.tr);
        const k: KartRow[] = s.ks.map((q) => {
            let a = q.h;
            if (q.spin > 0) a += q.spinDir * (1 - q.spin / SPIN_MS) * Math.PI * 4;
            const deg = ((Math.round((a * 180) / Math.PI) % 360) + 360) % 360;
            const flags =
                (q.spin > 0 ? F_SPIN : 0) |
                (q.shield > 0 ? F_SHIELD : 0) |
                (q.boost > 0 ? F_BOOST : 0) |
                (q.grass ? F_GRASS : 0) |
                (q.fin >= 0 ? F_DONE : 0) |
                (q.roll > 0 ? F_ROLL : 0);
            const tt = s.demo ? Math.round(q.best / 100) : q.fin >= 0 ? Math.round(q.ft / 100) : 0;
            return [
                Math.round(q.x),
                Math.round(q.y),
                deg,
                Math.min(999, q.lap),
                Math.max(-2000, Math.min(20000, Math.round(q.rel * g.sp))) + 0,
                q.place,
                flags,
                q.roll > 0 ? 0 : q.item,
                Math.min(99999, tt),
            ];
        });
        let b = 0;
        for (let i = 0; i < s.boxes.length && i < 31; i++) if (s.boxes[i]! <= 0) b |= 1 << i;
        const o: number[] = [];
        for (const sl of s.slicks) o.push(0, Math.round(sl.x), Math.round(sl.y));
        for (const sh of s.shots) o.push(1, Math.round(sh.x), Math.round(sh.y));
        const e: number[] = [];
        for (const x of s.effs) e.push(x.k, Math.round(x.x), Math.round(x.y), Math.floor(x.t / 100));
        return {
            ph: s.ph,
            c: s.ph === 0 ? Math.max(0, Math.ceil((COUNT_MS - s.phT) / 1000)) : 0,
            tm: Math.floor(s.raceT / 1000),
            fl: !s.demo && s.firstFin >= 0 ? Math.max(0, Math.ceil((AFTER_FIRST_MS - (s.raceT - s.firstFin)) / 1000)) : -1,
            b,
            o,
            e,
            k,
            static: {
                ver: s.ver,
                data: { tr: s.tr, L: s.demo ? 0 : LAPS, n: s.ks.map((q) => [q.id, toBadge(q.av)]) } as RacerStatic,
            },
        };
    },

    preview() {
        const g = geo(0);
        const badges: Badge[] = [
            [0, 10, 1],
            [5, 4, 2],
            [2, 0, 3],
            [4, 11, 4],
            [7, 2, 5],
            [1, 8, 6],
            [9, 10, 7],
            [3, 11, 0],
        ];
        const at = (frac: number, lat: number) => {
            const i = Math.floor(frac * g.n) % g.n;
            const a = Math.round((Math.atan2(g.ty[i]!, g.tx[i]!) * 180) / Math.PI);
            return [Math.round(g.x[i]! - g.ty[i]! * lat), Math.round(g.y[i]! + g.tx[i]! * lat), (a + 360) % 360, i];
        };
        const spots: [number, number, number, number, number][] = [
            // frac, lat, flags, item, lap
            [0.62, -30, F_BOOST, 0, 1],
            [0.6, 30, 0, IT_STAR, 1],
            [0.57, 0, F_SHIELD, 0, 1],
            [0.53, -50, F_SPIN, IT_OIL, 1],
            [0.5, 40, 0, IT_BOOST, 1],
            [0.45, 10, F_ROLL, 0, 1],
            [0.4, -20, F_GRASS, 0, 1],
            [0.3, 60, 0, IT_SHIELD, 1],
        ];
        const k: KartRow[] = spots.map(([f, lat, flags, item, lap], i) => {
            const [x, y, a] = at(f, lat);
            return [x!, y!, flags & F_SPIN ? (a! + 120) % 360 : a!, lap, Math.round(f * g.len), i + 1, flags, item, 0];
        });
        const st = at(0.66, 10);
        const sl = at(0.55, 40);
        return {
            ph: 1,
            c: 0,
            tm: 47,
            fl: -1,
            b: 0b11101111,
            o: [0, sl[0]!, sl[1]!, 1, st[0]!, st[1]!],
            e: [0, k[3]![0]!, k[3]![1]!, 2],
            k,
            staticData: { tr: 0, L: LAPS, n: badges.map((b, i) => [`p${i}`, b]) },
        } as RacerView;
    },

    render(ctx, v, { t, me, tile }) {
        const sd = v?.staticData;
        const tr = Math.floor(clampN(sd?.tr, 0, TRACKS.length - 1, 0));
        const g = geo(tr);
        const laps = Math.floor(clampN(sd?.L, 0, 9, LAPS));
        const names = Array.isArray(sd?.n) ? sd!.n : [];
        const rows = Array.isArray(v?.k) ? v.k.slice(0, 64) : [];
        const view = { ...v, k: rows } as RacerView;
        const n = rows.length;
        const meIdx = me === null ? -1 : names.findIndex((x) => x?.[0] === me);
        const mine = meIdx >= 0 && meIdx < n ? rowOf(view, meIdx) : null;
        const ph = clampN(v?.ph, 0, 1, 1);
        const boxes = Math.floor(clampN(v?.b, 0, 2 ** 31 - 1, 0));
        const objs = Array.isArray(v?.o) ? v.o.slice(0, 3 * 80) : [];
        const effs = Array.isArray(v?.e) ? v.e.slice(0, 4 * 20) : [];

        clear(ctx, g.def.pal[0]);
        // ---- camera
        let S: number;
        let ox: number;
        let oy: number;
        let ks: number; // kart draw scale
        const host = !mine;
        if (mine) {
            S = tile ? 0.8 : 1.1;
            const look = mine.flags & F_SPIN ? 0 : 110;
            const cx = mine.x + Math.cos(mine.a) * look;
            const cy = mine.y + Math.sin(mine.a) * look;
            ox = 500 - cx * S;
            oy = 540 - cy * S;
            ks = 1;
        } else {
            const bw = g.bb[2] - g.bb[0];
            const bh = g.bb[3] - g.bb[1];
            const W = n > 20 ? 685 : 735;
            const H = 905;
            S = Math.min(W / bw, H / bh);
            ox = 8 + (W - bw * S) / 2 - g.bb[0] * S;
            oy = 86 + (H - bh * S) / 2 - g.bb[1] * S;
            ks = Math.min(2.2, Math.max(1.3, 0.62 / S));
        }
        ctx.save();
        ctx.translate(ox, oy);
        ctx.scale(S, S);
        drawTrack(ctx, tr, g, t, tile, boxes);
        // Objects.
        for (let i = 0; i + 2 < objs.length; i += 3) {
            const x = clampN(objs[i + 1], -1000, 5000, 0);
            const y = clampN(objs[i + 2], -1000, 5000, 0);
            if (objs[i] === 0) {
                ctx.fillStyle = "#170d24";
                ctx.beginPath();
                ctx.ellipse(x, y, 26, 19, 0.4, 0, Math.PI * 2);
                ctx.fill();
                circle(ctx, x + 18, y - 12, 9, "#170d24");
                circle(ctx, x - 20, y + 10, 7, "#170d24");
                if (!tile) {
                    ctx.fillStyle = "rgba(155,93,229,0.7)";
                    ctx.beginPath();
                    ctx.ellipse(x - 6, y - 4, 11, 4, 0.4, 0, Math.PI * 2);
                    ctx.fill();
                }
            } else {
                if (!tile) circle(ctx, x, y, 22, "rgba(255,225,77,0.25)");
                ctx.fillStyle = ITEM_COL[3]!;
                starPath(ctx, x, y, 17, t / 60 + i);
                ctx.fill();
                ctx.lineWidth = 3;
                ctx.strokeStyle = "#ff4fa0";
                ctx.stroke();
            }
        }
        // Karts: others first, me on top; finished karts drawn faded in races.
        const order: number[] = [];
        for (let i = 0; i < n; i++) if (i !== meIdx) order.push(i);
        if (mine) order.push(meIdx);
        for (const i of order) {
            const r = rowOf(view, i);
            const badge = names[i]?.[1];
            const done = laps > 0 && r.flags & F_DONE;
            if (done) ctx.globalAlpha = 0.55;
            drawKart(ctx, r.x, r.y, r.a, badge, r.flags, ks, t, tile);
            ctx.globalAlpha = 1;
            if (i === meIdx) {
                const pulse = tile ? 0 : Math.sin(t / 140) * 4;
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.arc(r.x, r.y, 38 + pulse, 0, Math.PI * 2);
                ctx.stroke();
            }
        }
        // Effects.
        for (let i = 0; i + 3 < effs.length; i += 4) {
            const kind = effs[i];
            const x = clampN(effs[i + 1], -1000, 5000, 0);
            const y = clampN(effs[i + 2], -1000, 5000, 0);
            const age = clampN(effs[i + 3], 0, 6, 0) / 6;
            ctx.globalAlpha = 1 - age;
            if (kind === 0) {
                ctx.fillStyle = "#ffe14d";
                for (let q = 0; q < (tile ? 4 : 8); q++) {
                    const a = (q / 8) * Math.PI * 2;
                    starPath(ctx, x + Math.cos(a) * (20 + age * 50), y + Math.sin(a) * (20 + age * 50), 8, a);
                    ctx.fill();
                }
            } else {
                ctx.strokeStyle = kind === 1 ? "#9ff0ff" : "#fff6c0";
                ctx.lineWidth = 4;
                const rr = 8 + age * (kind === 1 ? 40 : 24);
                for (let q = 0; q < 6; q++) {
                    const a = (q / 6) * Math.PI * 2;
                    ctx.beginPath();
                    ctx.moveTo(x + Math.cos(a) * rr * 0.5, y + Math.sin(a) * rr * 0.5);
                    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
                    ctx.stroke();
                }
            }
            ctx.globalAlpha = 1;
        }
        ctx.restore();

        // ---- HUD
        const c = Math.floor(clampN(v?.c, 0, 9, 0));
        const tm = Math.floor(clampN(v?.tm, 0, 9999, 0));
        const fl = Math.floor(clampN(v?.fl, -1, 99, -1));
        if (mine) {
            ctx.fillStyle = "rgba(6,8,20,0.72)";
            ctx.fillRect(0, 0, 1000, 104);
            // Item slot.
            ctx.fillStyle = "rgba(255,255,255,0.1)";
            roundRect(ctx, 16, 12, 80, 80, 14);
            ctx.fill();
            ctx.lineWidth = 4;
            ctx.strokeStyle = mine.item || mine.flags & F_ROLL ? "#ffe14d" : "rgba(255,255,255,0.35)";
            ctx.stroke();
            const showItem = mine.flags & F_ROLL ? 1 + (Math.floor(t / 90) % 4) : mine.item;
            if (showItem) drawItemIcon(ctx, showItem, 56, 52, 30, t);
            if (laps > 0) {
                const lap = Math.min(laps, mine.lap + 1);
                text(ctx, `LAP ${lap}/${laps}`, 125, 52, tile ? 34 : 28, mine.lap === laps - 1 ? "#ff8fb1" : "#ffffff", "left");
                text(ctx, ordinal(mine.place), 860, 48, tile ? 60 : 52, mine.place === 1 ? "#ffd23f" : "#7ff0ff", "right", tile ? 0 : 12);
                text(ctx, `/${n}`, 980, 60, 26, "#9aa3c0", "right");
            } else {
                text(ctx, `LAP ${mine.lap + 1}`, 125, 40, tile ? 34 : 28, "#ffffff", "left");
                text(ctx, mine.tt > 0 ? `BEST ${fmtTime(mine.tt)}` : "PRACTICE", 125, 78, 18, "#9aa3c0", "left");
            }
            if (!tile) text(ctx, fmtTime(tm * 10).slice(0, -2), 560, 52, 22, "#c8d0ea", "center");
            // Minimap.
            if (!tile) {
                const mx = 770;
                const my = 120;
                const mw = 215;
                const bw = g.bb[2] - g.bb[0];
                const bh = g.bb[3] - g.bb[1];
                const ms = Math.min(mw / bw, mw / bh);
                ctx.fillStyle = "rgba(6,8,20,0.55)";
                roundRect(ctx, mx - 6, my - 6, mw + 12, mw + 12, 12);
                ctx.fill();
                const px = (x: number) => mx + (mw - bw * ms) / 2 + (x - g.bb[0]) * ms;
                const py = (y: number) => my + (mw - bh * ms) / 2 + (y - g.bb[1]) * ms;
                ctx.beginPath();
                for (let i = 0; i + 1 < g.coarse.length; i += 2) ctx.lineTo(px(g.coarse[i]!), py(g.coarse[i + 1]!));
                ctx.closePath();
                ctx.strokeStyle = "rgba(255,255,255,0.45)";
                ctx.lineWidth = 7;
                ctx.lineJoin = "round";
                ctx.stroke();
                for (let i = 0; i < n; i++) {
                    if (i === meIdx) continue;
                    const r = rowOf(view, i);
                    circle(ctx, px(r.x), py(r.y), 4, badgeColor(names[i]?.[1]));
                }
                circle(ctx, px(mine.x), py(mine.y), 8, "#ffffff");
                circle(ctx, px(mine.x), py(mine.y), 5, badgeColor(names[meIdx]?.[1]));
            }
            if (laps > 0 && mine.flags & F_DONE) {
                ctx.fillStyle = "rgba(6,8,20,0.75)";
                ctx.fillRect(150, 200, 700, 180);
                text(ctx, `FINISHED ${ordinal(mine.place)}!`, 500, 255, tile ? 56 : 46, "#ffd23f", "center", tile ? 0 : 16);
                text(ctx, fmtTime(mine.tt), 500, 330, tile ? 40 : 32, "#ffffff");
            } else if (fl >= 0) {
                text(ctx, `RACE ENDS IN ${fl}`, 500, 150, tile ? 36 : 26, "#ff8fb1", "center", tile ? 0 : 8);
            } else if (laps > 0 && mine.lap === laps - 1 && ph === 1 && !tile && Math.floor(t / 400) % 2 === 0 && mine.tt === 0) {
                text(ctx, "FINAL LAP", 500, 150, 24, "#ff8fb1");
            }
        } else {
            // Host / spectator: header and standings with badges.
            ctx.fillStyle = "rgba(6,8,20,0.8)";
            ctx.fillRect(0, 0, 1000, 76);
            let lead = 0;
            for (let i = 0; i < n; i++) {
                const r = rowOf(view, i);
                if (r.place === 1) lead = r.lap;
            }
            text(
                ctx,
                laps > 0 ? `LAP ${Math.min(laps, lead + 1)}/${laps}` : "PRACTICE",
                24,
                40,
                tile ? 40 : 30,
                "#ffd23f",
                "left",
            );
            text(ctx, fmtTime(tm * 10).slice(0, -2), 976, 40, tile ? 40 : 30, "#7ff0ff", "right");
            if (fl >= 0) text(ctx, `ENDS IN ${fl}`, 500, 40, tile ? 40 : 28, "#ff8fb1", "center");
            // Standings.
            const cols = n > 20 ? 2 : 1;
            const pw = cols > 1 ? 292 : 242;
            const x0 = 992 - pw;
            ctx.fillStyle = "rgba(6,8,20,0.72)";
            ctx.fillRect(x0, 84, pw, 908);
            const sorted: { i: number; r: ReturnType<typeof rowOf> }[] = [];
            for (let i = 0; i < n; i++) sorted.push({ i, r: rowOf(view, i) });
            sorted.sort((a, b) => a.r.place - b.r.place || a.i - b.i);
            const perCol = Math.ceil(n / cols) || 1;
            const lh = Math.min(56, 890 / perCol);
            const cw = pw / cols;
            const fs = Math.max(12, Math.min(tile ? 30 : cols > 1 ? 17 : 22, lh * 0.5));
            if (cols > 1) {
                ctx.fillStyle = "rgba(255,255,255,0.15)";
                ctx.fillRect(x0 + cw - 1, 92, 2, 892);
            }
            sorted.slice(0, 64).forEach(({ i, r }, q) => {
                const col = Math.floor(q / perCol);
                const cx = x0 + col * cw;
                const y = 94 + lh / 2 + (q % perCol) * lh;
                if (q < 3 && !tile) {
                    ctx.fillStyle = ["rgba(255,210,63,0.22)", "rgba(200,210,230,0.16)", "rgba(220,140,80,0.16)"][q]!;
                    ctx.fillRect(cx + 2, y - lh / 2 + 2, cw - 4, lh - 4);
                }
                text(ctx, `${r.place}`, cx + (cols > 1 ? 22 : 30), y, fs, "#c8d0ea", "right");
                drawAvatar(ctx, badgeAv(names[i]?.[1]), cx + (cols > 1 ? 44 : 62), y, Math.min(20, lh * 0.38));
                const tail =
                    laps > 0 && r.flags & F_DONE ? (cols > 1 ? "FIN" : fmtTime(r.tt)) : laps > 0 ? `L${Math.min(laps, r.lap + 1)}` : r.tt > 0 ? fmtTime(r.tt) : `L${r.lap + 1}`;
                text(ctx, tail, cx + cw - 8, y, fs * (cols > 1 ? 0.9 : 0.8), r.flags & F_DONE ? "#06d6a0" : "#ffffff", "right");
            });
        }
        if (ph === 0) {
            // Start lights.
            const lit = 3 - c;
            ctx.fillStyle = "rgba(6,8,20,0.8)";
            roundRect(ctx, 330, 360, 340, 130, 26);
            ctx.fill();
            for (let i = 0; i < 3; i++) circle(ctx, 400 + i * 100, 425, 38, i < lit ? "#ff3d3d" : "#3a2030");
            text(ctx, c > 0 ? `${c}` : "GO!", 500, 560, tile ? 90 : 72, "#ffffff", "center", tile ? 0 : 18);
        } else if (tm < 1 && !tile) {
            text(ctx, "GO!", 500, 480, 110, "#3ef0b0", "center", 24);
        }
        if (!tile && host) scanlines(ctx, 0.06);
    },
};
