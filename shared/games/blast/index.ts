// Blast arena: badge bots roam a grid of pillars and crates, dropping charges that burst in a
// cross. Break crates for power-ups, catch the others in your blasts, be the last bot standing.
// In the last 30 s of a scored round the walls close in with falling blocks.
import { clear, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, badgeFill, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";

const FUSE_MS = 2200;
const FIRE_MS = 500;
const DIE_MS = 800;
const RESPAWN_MS = 2000;
const SHIELD_MS = 2000;
const ROUND_MS = 150000;
const SD_START = 120000; // sudden death: last 30 s
const SD_END = 146000; // last block lands here
const WARN_MS = 700; // shadow before a block lands
const BASE_SPEED = 3.6; // tiles/s
const SPEED_UP = 0.55;
const MAX_SPEED = 4;
const MAX_BOMBS = 8;
const MAX_RANGE = 8;
const KICK_SPEED = 9; // tiles/s
const PTS_KO = 5;
const PTS_OUTLAST = 2;
const PTS_LAST = 5;

// Cell codes.
const E = 0; // empty floor
const P = 1; // pillar
const C = 2; // crate
const X = 3; // crate burning
const W = 4; // fallen block (sudden death)
const PU_BOMB = 10;
const PU_RANGE = 11;
const PU_SPEED = 12;
const PU_KICK = 13;
const CH: Record<number, string> = { 0: ".", 1: "#", 2: "c", 3: "x", 4: "w", 10: "b", 11: "r", 12: "s", 13: "k" };

// Directions: 0 down, 1 up, 2 left, 3 right.
const DX = [0, 0, -1, 1];
const DY = [1, -1, 0, 0];
const OPP = [1, 0, 3, 2];
const DIR_IDX: Record<string, number> = { down: 0, up: 1, left: 2, right: 3 };

interface BP {
    id: string;
    av: Avatar;
    cx: number;
    cy: number;
    tx: number;
    ty: number;
    prog: number;
    face: number;
    want: number; // wanted direction, -1 none
    sticky: boolean; // swipe mode: keep going until told otherwise
    held: number[]; // keys held, last pressed last
    bombs: number;
    range: number;
    speed: number;
    kick: boolean;
    alive: boolean;
    out: boolean; // scored round: knocked out for good
    dieT: number; // ms since knocked out
    respawn: number; // demo: ms until back
    shield: number;
    kos: number;
    crates: number;
    place: number; // players knocked out before this one
}

interface Bomb {
    owner: string;
    cx: number;
    cy: number;
    tx: number;
    ty: number;
    prog: number;
    kd: number; // kick direction, -1 resting
    fuse: number;
}

interface Blast {
    x: number;
    y: number;
    a: [number, number, number, number]; // arm lengths down, up, left, right
    t: number;
}

export interface BlastState {
    rng: Rng;
    demo: boolean;
    w: number;
    h: number;
    grid: Uint8Array;
    hide: Uint8Array; // power-up under a crate
    fire: Float32Array; // ms of flame left per cell
    fireBy: (string | null)[];
    ps: BP[];
    bombs: Bomb[];
    blasts: Blast[];
    kos: { k: string | null; v: string; t: number }[];
    started: number;
    outCount: number;
    time: number;
    sdOrder: number[];
    sdIdx: number;
    crates0: number;
    regrowT: number;
    thudT: number;
    won: boolean;
    ver: number;
    gStr: string | null;
    fx: { p?: string; s: string }[];
}

export interface BlastStatic {
    w: number;
    h: number;
    n: [string, Badge][]; // id, badge (same order as view.p)
}

export interface BlastView {
    tl: number; // seconds left; -1 in practice
    sd: number; // 1 = sudden death
    g: string; // one char per cell: . # c x w b r s k
    p: number[][]; // [x10, y10, flags, score, stats]
    b: number[]; // flat [x10, y10, fuse tenths, owner index]
    e: number[]; // flat [x, y, down, up, left, right, age tenths]
    wn: number[]; // flat [cell, ms left / 50] for falling blocks
    k: number[]; // flat [knocker index or -1, victim index, age tenths]
    staticData?: BlastStatic;
    fx?: unknown;
}

/** diff() result: grid changes as flat [cell, char, ...] and changed player rows. */
interface BlastPatch {
    tl: number;
    sd: number;
    gc?: (number | string)[];
    pc?: [number, number[]][];
    b: number[];
    e: number[];
    wn: number[];
    k: number[];
}

const sounds: SoundTable = {
    drop: [{ f: 220, to: 160, d: 0.06, w: "triangle", v: 0.25 }],
    boom: [
        { f: 140, to: 40, d: 0.35, w: "sawtooth", v: 0.22 },
        { f: 900, to: 100, d: 0.4, noise: true, v: 0.25 },
    ],
    power: [
        { f: 660, d: 0.05, w: "square", v: 0.14 },
        { f: 880, d: 0.05, w: "square", v: 0.14, at: 0.05 },
        { f: 1320, d: 0.1, w: "square", v: 0.14, at: 0.1 },
    ],
    kick: [{ f: 300, to: 700, d: 0.08, w: "triangle", v: 0.2 }],
    ko: [
        { f: 784, d: 0.07, v: 0.18 },
        { f: 1175, d: 0.16, v: 0.18, at: 0.07 },
    ],
    out: [{ f: 500, to: 70, d: 0.7, w: "sawtooth", v: 0.2 }],
    back: [
        { f: 392, d: 0.06, w: "triangle", v: 0.18 },
        { f: 587, d: 0.12, w: "triangle", v: 0.18, at: 0.06 },
    ],
    alarm: [
        { f: 880, to: 440, d: 0.25, w: "square", v: 0.15 },
        { f: 880, to: 440, d: 0.25, w: "square", v: 0.15, at: 0.3 },
    ],
    thud: [{ f: 120, to: 50, d: 0.12, w: "triangle", v: 0.25 }],
    win: [
        { f: 523, d: 0.1, w: "triangle" },
        { f: 784, d: 0.1, w: "triangle", at: 0.1 },
        { f: 1047, d: 0.3, w: "triangle", at: 0.2 },
    ],
};

/** Grid size (odd by odd) for a player count. */
export function gridSize(n: number): [number, number] {
    if (n <= 6) return [13, 11];
    if (n <= 10) return [15, 13];
    if (n <= 15) return [19, 15];
    if (n <= 21) return [21, 19];
    if (n <= 29) return [25, 21];
    return [31, 27];
}

const isPillar = (x: number, y: number) => x % 2 === 1 && y % 2 === 1;

function newPlayer(p: ArenaPlayer): BP {
    return {
        id: p.id,
        av: p.av,
        cx: 0,
        cy: 0,
        tx: 0,
        ty: 0,
        prog: 0,
        face: 0,
        want: -1,
        sticky: false,
        held: [],
        bombs: 1,
        range: 2,
        speed: 0,
        kick: false,
        alive: true,
        out: false,
        dieT: 0,
        respawn: 0,
        shield: 0,
        kos: 0,
        crates: 0,
        place: 0,
    };
}

function resetPowers(p: BP) {
    p.bombs = 1;
    p.range = 2;
    p.speed = 0;
    p.kick = false;
}

function placeAt(p: BP, x: number, y: number) {
    p.cx = p.tx = x;
    p.cy = p.ty = y;
    p.prog = 0;
    p.want = -1;
    p.sticky = false;
    p.held = [];
}

/** Spawn cells spread out: farthest-point picks among the open crossings (even, even). */
function spawnPoints(w: number, h: number, n: number): [number, number][] {
    const cand: [number, number][] = [];
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) cand.push([x, y]);
    const out: [number, number][] = [[0, 0]];
    const best = cand.map(([x, y]) => Math.hypot(x, y));
    while (out.length < n && out.length < cand.length) {
        let bi = 0;
        for (let i = 1; i < cand.length; i++) if (best[i]! > best[bi]!) bi = i;
        const c = cand[bi]!;
        out.push(c);
        for (let i = 0; i < cand.length; i++) best[i] = Math.min(best[i]!, Math.hypot(cand[i]![0] - c[0], cand[i]![1] - c[1]));
    }
    while (out.length < n) out.push(out[out.length % Math.max(1, cand.length)]!);
    return out;
}

/** Cells the walls close in on, outer ring first, clockwise. Pillars skipped. */
function spiral(w: number, h: number): number[] {
    const out: number[] = [];
    const add = (x: number, y: number) => {
        if (!isPillar(x, y)) out.push(y * w + x);
    };
    for (let r = 0; ; r++) {
        const x0 = r;
        const y0 = r;
        const x1 = w - 1 - r;
        const y1 = h - 1 - r;
        if (x1 - x0 + 1 <= 5 || y1 - y0 + 1 <= 3) break;
        for (let x = x0; x <= x1; x++) add(x, y0);
        for (let y = y0 + 1; y <= y1; y++) add(x1, y);
        for (let x = x1 - 1; x >= x0; x--) add(x, y1);
        for (let y = y1 - 1; y > y0; y--) add(x0, y);
    }
    return out;
}

function hiddenPower(rng: Rng): number {
    if (rng.next() >= 0.3) return 0;
    const r = rng.next();
    return r < 0.36 ? PU_BOMB : r < 0.72 ? PU_RANGE : r < 0.88 ? PU_SPEED : PU_KICK;
}

function setCell(s: BlastState, i: number, code: number) {
    if (s.grid[i] !== code) {
        s.grid[i] = code;
        s.gStr = null;
    }
}

const pcx = (p: BP) => (p.prog < 0.5 ? p.cx : p.tx);
const pcy = (p: BP) => (p.prog < 0.5 ? p.cy : p.ty);
const bcx = (b: Bomb) => (b.prog < 0.5 ? b.cx : b.tx);
const bcy = (b: Bomb) => (b.prog < 0.5 ? b.cy : b.ty);

function bombAt(s: BlastState, x: number, y: number): Bomb | undefined {
    for (const b of s.bombs) {
        if (bcx(b) === x && bcy(b) === y) return b;
        if (b.kd >= 0 && b.tx === x && b.ty === y) return b;
    }
    return undefined;
}

function inside(s: BlastState, x: number, y: number) {
    return x >= 0 && y >= 0 && x < s.w && y < s.h;
}

/** Can a player step onto this cell? (Flames are allowed: that's your own fault.) */
function walkable(s: BlastState, x: number, y: number) {
    if (!inside(s, x, y)) return false;
    const c = s.grid[y * s.w + x]!;
    if (c !== E && c < PU_BOMB) return false;
    return !bombAt(s, x, y);
}

function playerOn(s: BlastState, x: number, y: number) {
    for (const p of s.ps) if (p.alive && pcx(p) === x && pcy(p) === y) return true;
    return false;
}

/** Can a kicked bomb slide onto this cell? Only bare floor with nobody on it. */
function bombFree(s: BlastState, x: number, y: number) {
    if (!inside(s, x, y) || s.grid[y * s.w + x] !== E) return false;
    return !bombAt(s, x, y) && !playerOn(s, x, y);
}

function tryKick(s: BlastState, p: BP, d: number) {
    if (!p.kick) return;
    const b = bombAt(s, p.cx + DX[d]!, p.cy + DY[d]!);
    if (!b || b.kd >= 0 || b.prog !== 0) return;
    if (!bombFree(s, b.cx + DX[d]!, b.cy + DY[d]!)) return;
    b.kd = d;
    b.tx = b.cx + DX[d]!;
    b.ty = b.cy + DY[d]!;
    s.fx.push({ p: p.id, s: "kick" });
}

function movePlayer(s: BlastState, p: BP, dt: number) {
    let budget = ((BASE_SPEED + SPEED_UP * p.speed) * dt) / 1000;
    for (let it = 0; it < 6; it++) {
        if (p.tx !== p.cx || p.ty !== p.cy) {
            const md = p.tx > p.cx ? 3 : p.tx < p.cx ? 2 : p.ty > p.cy ? 0 : 1;
            if (p.want === OPP[md]) {
                // Turn around mid-step.
                [p.cx, p.tx] = [p.tx, p.cx];
                [p.cy, p.ty] = [p.ty, p.cy];
                p.prog = 1 - p.prog;
                p.face = p.want;
                continue;
            }
            const rem = 1 - p.prog;
            if (budget < rem) {
                p.prog += budget;
                return;
            }
            budget -= rem;
            p.cx = p.tx;
            p.cy = p.ty;
            p.prog = 0;
            if (budget <= 1e-6) return;
            // Arrived: on a swipe, keep going the same way unless the new direction is open.
            if (p.want >= 0 && p.want !== md && p.sticky && !walkable(s, p.cx + DX[p.want]!, p.cy + DY[p.want]!)) {
                if (walkable(s, p.cx + DX[md]!, p.cy + DY[md]!)) {
                    p.tx = p.cx + DX[md]!;
                    p.ty = p.cy + DY[md]!;
                    continue;
                }
            }
        } else {
            if (p.want < 0 || budget <= 0) return;
            const d = p.want;
            p.face = d;
            const nx = p.cx + DX[d]!;
            const ny = p.cy + DY[d]!;
            if (!walkable(s, nx, ny)) {
                tryKick(s, p, d);
                return;
            }
            p.tx = nx;
            p.ty = ny;
        }
    }
}

function moveBomb(s: BlastState, b: Bomb, dt: number) {
    if (b.kd < 0) return;
    let budget = (KICK_SPEED * dt) / 1000;
    for (let it = 0; it < 6 && budget > 0; it++) {
        const rem = 1 - b.prog;
        if (budget < rem) {
            b.prog += budget;
            return;
        }
        budget -= rem;
        b.cx = b.tx;
        b.cy = b.ty;
        b.prog = 0;
        const nx = b.cx + DX[b.kd]!;
        const ny = b.cy + DY[b.kd]!;
        if (s.fire[b.cy * s.w + b.cx]! > 0 || !bombFree(s, nx, ny)) {
            b.kd = -1;
            return;
        }
        b.tx = nx;
        b.ty = ny;
    }
}

function knockOut(s: BlastState, p: BP, by: string | null) {
    if (!p.alive) return;
    p.alive = false;
    p.dieT = 0;
    p.want = -1;
    p.sticky = false;
    p.held = [];
    if (s.demo) p.respawn = RESPAWN_MS;
    else {
        p.out = true;
        p.place = s.outCount; // players out before this tick
    }
    s.fx.push({ p: p.id, s: "out" });
    const k = by && by !== p.id ? s.ps.find((q) => q.id === by) : undefined;
    if (k) {
        k.kos++;
        s.fx.push({ p: k.id, s: "ko" });
    }
    s.kos.push({ k: k ? k.id : null, v: p.id, t: s.time });
    if (s.kos.length > 4) s.kos.shift();
}

function explode(s: BlastState, first: Bomb) {
    const queue: Bomb[] = [first];
    let guard = 0;
    while (queue.length && guard++ < 1000) {
        const b = queue.shift()!;
        const bi = s.bombs.indexOf(b);
        if (bi < 0) continue;
        s.bombs.splice(bi, 1);
        const owner = s.ps.find((q) => q.id === b.owner);
        const range = owner ? owner.range : 2;
        const x = bcx(b);
        const y = bcy(b);
        const burn = (i: number) => {
            s.fire[i] = FIRE_MS;
            s.fireBy[i] = b.owner;
        };
        burn(y * s.w + x);
        const arms: [number, number, number, number] = [0, 0, 0, 0];
        for (let d = 0; d < 4; d++) {
            for (let r = 1; r <= range; r++) {
                const nx = x + DX[d]! * r;
                const ny = y + DY[d]! * r;
                if (!inside(s, nx, ny)) break;
                const i = ny * s.w + nx;
                const c = s.grid[i]!;
                if (c === P || c === W) break;
                arms[d] = r;
                burn(i);
                if (c === C) {
                    setCell(s, i, X);
                    if (owner) owner.crates++;
                    break;
                }
                if (c === X) break;
                if (c >= PU_BOMB) {
                    setCell(s, i, E);
                    break;
                }
                const other = bombAt(s, nx, ny);
                if (other) {
                    if (!queue.includes(other)) queue.push(other);
                    break;
                }
            }
        }
        s.blasts.push({ x, y, a: arms, t: s.time });
    }
    if (s.blasts.length > 120) s.blasts.splice(0, s.blasts.length - 120);
}

/** A safe-looking open cell for a (re)spawn: empty, no flames, out of bomb lines, away from others. */
function safeCell(s: BlastState): [number, number] {
    const ok = (x: number, y: number, strict: boolean) => {
        const i = y * s.w + x;
        if (s.grid[i] !== E || s.fire[i]! > 0 || bombAt(s, x, y)) return false;
        if (!strict) return true;
        for (const b of s.bombs) {
            const bx = bcx(b);
            const by = bcy(b);
            if ((bx === x && Math.abs(by - y) <= MAX_RANGE) || (by === y && Math.abs(bx - x) <= MAX_RANGE)) return false;
        }
        for (const q of s.ps) if (q.alive && Math.abs(pcx(q) - x) + Math.abs(pcy(q) - y) < 3) return false;
        return true;
    };
    for (const strict of [true, false]) {
        for (let tries = 0; tries < 60; tries++) {
            const x = s.rng.int(s.w);
            const y = s.rng.int(s.h);
            if (ok(x, y, strict)) return [x, y];
        }
    }
    for (let i = 0; i < s.w * s.h; i++) {
        const x = i % s.w;
        const y = Math.floor(i / s.w);
        if (ok(x, y, false)) return [x, y];
    }
    return [0, 0];
}

function respawn(s: BlastState, p: BP) {
    const [x, y] = safeCell(s);
    placeAt(p, x, y);
    resetPowers(p);
    p.alive = true;
    p.out = false;
    p.dieT = 0;
    p.shield = SHIELD_MS;
    s.fx.push({ p: p.id, s: "back" });
}

function collect(s: BlastState, p: BP) {
    const i = pcy(p) * s.w + pcx(p);
    const c = s.grid[i]!;
    if (c < PU_BOMB) return;
    if (c === PU_BOMB) p.bombs = Math.min(MAX_BOMBS, p.bombs + 1);
    else if (c === PU_RANGE) p.range = Math.min(MAX_RANGE, p.range + 1);
    else if (c === PU_SPEED) p.speed = Math.min(MAX_SPEED, p.speed + 1);
    else p.kick = true;
    setCell(s, i, E);
    s.fx.push({ p: p.id, s: "power" });
}

function sdLandTime(s: BlastState, k: number) {
    const n = Math.max(1, s.sdOrder.length);
    return SD_START + WARN_MS + (k * (SD_END - SD_START - WARN_MS)) / n;
}

function dropBlock(s: BlastState, i: number) {
    s.grid[i] = W;
    s.gStr = null;
    s.hide[i] = 0;
    s.fire[i] = 0;
    const x = i % s.w;
    const y = Math.floor(i / s.w);
    s.bombs = s.bombs.filter((b) => !(bcx(b) === x && bcy(b) === y));
    for (const p of s.ps) if (p.alive && pcx(p) === x && pcy(p) === y) knockOut(s, p, null);
    if (s.time - s.thudT > 300) {
        s.thudT = s.time;
        s.fx.push({ s: "thud" });
    }
}

function regrow(s: BlastState) {
    let n = 0;
    for (let i = 0; i < s.grid.length; i++) if (s.grid[i] === C || s.grid[i] === X) n++;
    if (n >= s.crates0 * 0.5) return;
    for (let tries = 0; tries < 8; tries++) {
        const i = s.rng.int(s.grid.length);
        const x = i % s.w;
        const y = Math.floor(i / s.w);
        if (s.grid[i] !== E || s.fire[i]! > 0 || bombAt(s, x, y)) continue;
        let near = false;
        for (const q of s.ps) if (q.alive && Math.abs(pcx(q) - x) + Math.abs(pcy(q) - y) <= 2) near = true;
        if (near) continue;
        setCell(s, i, C);
        s.hide[i] = hiddenPower(s.rng);
        return;
    }
}

function aliveCount(s: BlastState) {
    let n = 0;
    for (const p of s.ps) if (!p.out) n++;
    return n;
}

function score(s: BlastState, p: BP) {
    const alive = aliveCount(s);
    let sc = PTS_KO * p.kos + p.crates + PTS_OUTLAST * (p.out ? p.place : s.ps.length - alive);
    if (!s.demo && !p.out && s.started >= 2 && alive === 1) sc += PTS_LAST;
    return sc;
}

function blastDiff(prev: BlastView, next: BlastView): BlastPatch | null {
    if (prev.g.length !== next.g.length || prev.p.length !== next.p.length) return null;
    const d: BlastPatch = { tl: next.tl, sd: next.sd, b: next.b, e: next.e, wn: next.wn, k: next.k };
    if (prev.g !== next.g) {
        const gc: (number | string)[] = [];
        for (let i = 0; i < next.g.length; i++) if (prev.g[i] !== next.g[i]) gc.push(i, next.g[i]!);
        if (gc.length > next.g.length) return null;
        d.gc = gc;
    }
    const pc: [number, number[]][] = [];
    for (let i = 0; i < next.p.length; i++) {
        const a = prev.p[i]!;
        const b = next.p[i]!;
        if (a.length !== b.length || a.some((x, k) => x !== b[k])) pc.push([i, b]);
    }
    if (pc.length) d.pc = pc;
    return d;
}

function blastPatch(prev: BlastView, d: BlastPatch): BlastView {
    let g = prev.g;
    if (d.gc && d.gc.length) {
        const arr = g.split("");
        for (let i = 0; i + 1 < d.gc.length; i += 2) {
            const k = d.gc[i] as number;
            if (k < 0 || k >= arr.length) throw new Error("bad grid change");
            arr[k] = String(d.gc[i + 1]);
        }
        g = arr.join("");
    }
    const p = prev.p.slice();
    for (const [i, row] of d.pc ?? []) {
        if (i < 0 || i >= p.length) throw new Error("bad player change");
        p[i] = row;
    }
    const out: BlastView = { tl: d.tl, sd: d.sd, g, p, b: d.b, e: d.e, wn: d.wn, k: d.k };
    if (prev.staticData) out.staticData = prev.staticData;
    return out;
}

// ---------------------------------------------------------------- render helpers

const clampN = (v: unknown, lo: number, hi: number, dflt = lo) => {
    const n = typeof v === "number" && Number.isFinite(v) ? v : dflt;
    return n < lo ? lo : n > hi ? hi : n;
};

const PU_COLORS: Record<string, string> = { b: "#ff5d8f", r: "#ffb000", s: "#3ee0ff", k: "#8cff5a" };

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

function drawIcon(ctx: CanvasRenderingContext2D, kind: string, x: number, y: number, s: number) {
    ctx.fillStyle = "#1a1030";
    ctx.strokeStyle = "#1a1030";
    ctx.lineWidth = Math.max(1.5, s * 0.12);
    ctx.lineCap = "round";
    if (kind === "b") {
        ctx.beginPath();
        ctx.arc(x, y + s * 0.08, s * 0.32, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x + s * 0.15, y - s * 0.2);
        ctx.lineTo(x + s * 0.3, y - s * 0.38);
        ctx.stroke();
    } else if (kind === "r") {
        for (let d = 0; d < 4; d++) {
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + DX[d]! * s * 0.4, y + DY[d]! * s * 0.4);
            ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, s * 0.14, 0, Math.PI * 2);
        ctx.fill();
    } else if (kind === "s") {
        for (const o of [-0.18, 0.12]) {
            ctx.beginPath();
            ctx.moveTo(x + (o - 0.12) * s, y - s * 0.3);
            ctx.lineTo(x + (o + 0.14) * s, y);
            ctx.lineTo(x + (o - 0.12) * s, y + s * 0.3);
            ctx.stroke();
        }
    } else {
        ctx.beginPath();
        ctx.arc(x + s * 0.16, y, s * 0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x - s * 0.4, y);
        ctx.lineTo(x - s * 0.08, y);
        ctx.moveTo(x - s * 0.2, y - s * 0.14);
        ctx.lineTo(x - s * 0.06, y);
        ctx.lineTo(x - s * 0.2, y + s * 0.14);
        ctx.stroke();
    }
    ctx.lineCap = "butt";
}

function drawBot(
    ctx: CanvasRenderingContext2D,
    badge: Badge | undefined,
    x: number,
    y: number,
    T: number,
    face: number,
    moving: boolean,
    t: number,
    tile: boolean,
) {
    const R = T * 0.36;
    const bob = moving ? -Math.abs(Math.sin(t / 70)) * T * 0.07 : 0;
    const by = y + bob;
    // Feet
    ctx.fillStyle = "#1b1b2a";
    const step = moving ? Math.sin(t / 70) * T * 0.06 : 0;
    ctx.beginPath();
    ctx.ellipse(x - R * 0.45, y + R * 0.92 + step, R * 0.3, R * 0.18, 0, 0, Math.PI * 2);
    ctx.ellipse(x + R * 0.45, y + R * 0.92 - step, R * 0.3, R * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();
    // Antenna
    ctx.strokeStyle = "#e8e8f0";
    ctx.lineWidth = Math.max(1.5, T * 0.04);
    ctx.beginPath();
    ctx.moveTo(x, by - R);
    ctx.lineTo(x + R * 0.25, by - R * 1.45);
    ctx.stroke();
    ctx.fillStyle = Math.floor(t / 300) % 2 ? "#fff36b" : "#ff9a3d";
    ctx.beginPath();
    ctx.arc(x + R * 0.25, by - R * 1.45, Math.max(2, R * 0.16), 0, Math.PI * 2);
    ctx.fill();
    // Body
    ctx.fillStyle = tile ? badgeColor(badge) : badgeFill(ctx, badge, Math.max(8, R * 0.9), x, by);
    ctx.beginPath();
    ctx.arc(x, by, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(2, T * 0.06);
    ctx.strokeStyle = tile ? "rgba(0,0,0,0.5)" : badgeAccent(badge);
    ctx.stroke();
    if (!tile) {
        ctx.fillStyle = "rgba(255,255,255,0.3)";
        ctx.beginPath();
        ctx.arc(x - R * 0.35, by - R * 0.4, R * 0.25, 0, Math.PI * 2);
        ctx.fill();
    }
    // Visor with two glowing eyes; seen from behind there is no visor.
    if (face === 1) return;
    const ox = face === 2 ? -R * 0.3 : face === 3 ? R * 0.3 : 0;
    const vw = face === 0 ? R * 1.3 : R * 1.0;
    ctx.fillStyle = "#151827";
    rr(ctx, x + ox - vw / 2, by - R * 0.32, vw, R * 0.6, R * 0.28);
    ctx.fill();
    ctx.fillStyle = "#7ff9ff";
    const ex = face === 0 ? R * 0.3 : R * 0.22;
    for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(x + ox + side * ex + ox * 0.3, by - R * 0.02, Math.max(1.5, R * 0.13), 0, Math.PI * 2);
        ctx.fill();
    }
}

// ---------------------------------------------------------------- game

let previewCache: string | null = null;

export const blast: ArenaGame<BlastState, BlastView> = {
    id: "blast",
    label: "Blast arena",
    kind: "arena",
    timeLimitSec: 150,
    help: "Move: arrows / swipe (tap stops) · Space / tap = drop a charge · Be the last bot standing!",
    sounds,

    init(seed, players, demo) {
        const rng = new Rng(seed);
        const [w, h] = gridSize(players.length);
        const n = w * h;
        const s: BlastState = {
            rng,
            demo,
            w,
            h,
            grid: new Uint8Array(n),
            hide: new Uint8Array(n),
            fire: new Float32Array(n),
            fireBy: new Array(n).fill(null),
            ps: players.map(newPlayer),
            bombs: [],
            blasts: [],
            kos: [],
            started: players.length,
            outCount: 0,
            time: 0,
            sdOrder: spiral(w, h),
            sdIdx: 0,
            crates0: 0,
            regrowT: 0,
            thudT: -1e9,
            won: false,
            ver: 1,
            gStr: null,
            fx: [],
        };
        const clearCell = new Uint8Array(n);
        const spawns = spawnPoints(w, h, Math.max(players.length, 4));
        const order = rng.shuffle(s.ps.map((_, i) => i));
        order.forEach((pi, k) => {
            const [x, y] = spawns[k]!;
            placeAt(s.ps[pi]!, x, y);
        });
        // Keep the area around every spawn point clear (even unused ones, for a fair map).
        for (const [sx, sy] of spawns) {
            // The spawn, two steps each way, and the side steps two out (room to dodge a first charge).
            for (let dy = -2; dy <= 2; dy++)
                for (let dx = -2; dx <= 2; dx++) {
                    const x = sx + dx;
                    const y = sy + dy;
                    const m = Math.abs(dx) + Math.abs(dy);
                    const keep = m <= 2 || (Math.abs(dx) === 2 && Math.abs(dy) === 1);
                    if (keep && x >= 0 && y >= 0 && x < w && y < h) clearCell[y * w + x] = 1;
                }
        }
        for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++) {
                const i = y * w + x;
                if (isPillar(x, y)) s.grid[i] = P;
                else if (!clearCell[i] && rng.next() < 0.8) {
                    s.grid[i] = C;
                    s.hide[i] = hiddenPower(rng);
                    s.crates0++;
                }
            }
        for (const p of s.ps) p.face = p.cy === 0 ? 0 : 1;
        return s;
    },

    join(s, pl) {
        const old = s.ps.find((p) => p.id === pl.id);
        if (old) {
            old.av = pl.av;
            s.ver++;
            return;
        }
        const p = newPlayer(pl);
        s.ps.push(p);
        s.ver++;
        respawn(s, p);
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        s.ps.splice(i, 1);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p || !p.alive || !ev || typeof ev !== "object") return;
        switch (ev.k) {
            case "dir":
            case "flick": {
                const d = DIR_IDX[ev.d];
                if (d === undefined) return;
                if (ev.k === "dir" && ev.src === "key") {
                    p.held = p.held.filter((x) => x !== d);
                    p.held.push(d);
                    if (p.held.length > 4) p.held.shift();
                    p.sticky = false;
                } else {
                    p.held = [];
                    p.sticky = true;
                }
                p.want = d;
                break;
            }
            case "dirUp": {
                const d = DIR_IDX[ev.d];
                if (d === undefined) return;
                p.held = p.held.filter((x) => x !== d);
                if (!p.sticky) p.want = p.held.length ? p.held[p.held.length - 1]! : -1;
                break;
            }
            case "tap":
            case "act2":
                p.want = -1;
                p.sticky = false;
                p.held = [];
                break;
            case "act": {
                const x = pcx(p);
                const y = pcy(p);
                let mine = 0;
                for (const b of s.bombs) if (b.owner === p.id) mine++;
                if (mine >= p.bombs || s.grid[y * s.w + x] !== E || bombAt(s, x, y)) return;
                s.bombs.push({ owner: p.id, cx: x, cy: y, tx: x, ty: y, prog: 0, kd: -1, fuse: FUSE_MS });
                s.fx.push({ p: p.id, s: "drop" });
                break;
            }
        }
    },

    step(s, dt) {
        if (!(dt > 0)) return;
        dt = Math.min(dt, 200);
        const wasSd = !s.demo && s.time >= SD_START;
        s.time += dt;
        s.outCount = 0;
        for (const p of s.ps) if (p.out) s.outCount++;

        // Timers and respawns.
        for (const p of s.ps) {
            p.shield = Math.max(0, p.shield - dt);
            if (!p.alive) {
                p.dieT += dt;
                if (s.demo && p.respawn > 0) {
                    p.respawn -= dt;
                    if (p.respawn <= 0) respawn(s, p);
                }
            }
        }
        // Players move, bombs slide and tick.
        for (const p of s.ps) if (p.alive) movePlayer(s, p, dt);
        for (const b of s.bombs) moveBomb(s, b, dt);
        for (const b of s.bombs) b.fuse -= dt;
        let boom = false;
        for (let guard = 0; guard < 500; guard++) {
            const b = s.bombs.find((q) => q.fuse <= 0 || s.fire[bcy(q) * s.w + bcx(q)]! > 0);
            if (!b) break;
            explode(s, b);
            boom = true;
        }
        if (boom) s.fx.push({ s: "boom" });

        // Sudden death: blocks fall along the spiral.
        if (!s.demo && s.time >= SD_START) {
            if (!wasSd) s.fx.push({ s: "alarm" });
            while (s.sdIdx < s.sdOrder.length && sdLandTime(s, s.sdIdx) <= s.time) dropBlock(s, s.sdOrder[s.sdIdx++]!);
        }

        // Flames burn out; burnt crates reveal what they hid.
        for (let i = 0; i < s.fire.length; i++) {
            if (s.fire[i]! <= 0) continue;
            s.fire[i] = s.fire[i]! - dt;
            if (s.fire[i]! <= 0) {
                s.fire[i] = 0;
                s.fireBy[i] = null;
                if (s.grid[i] === X) {
                    setCell(s, i, s.hide[i]!);
                    s.hide[i] = 0;
                }
            }
        }

        // Flames knock out; power-ups get picked up.
        for (const p of s.ps) {
            if (!p.alive) continue;
            const i = pcy(p) * s.w + pcx(p);
            if (s.fire[i]! > 0 && p.shield <= 0) knockOut(s, p, s.fireBy[i] ?? null);
            else collect(s, p);
        }

        if (s.demo) {
            s.regrowT += dt;
            if (s.regrowT >= 400) {
                s.regrowT = 0;
                regrow(s);
            }
        } else if (s.started >= 2 && aliveCount(s) === 1) {
            const w = s.ps.find((p) => !p.out);
            if (w && !s.won) s.fx.push({ p: w.id, s: "win" });
            s.won = true;
        }
        s.kos = s.kos.filter((k) => s.time - k.t < 4000);
        s.blasts = s.blasts.filter((b) => s.time - b.t < FIRE_MS);
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const p of s.ps) out[p.id] = score(s, p);
        return out;
    },

    alive(s, id) {
        const p = s.ps.find((q) => q.id === id);
        return !!p && !p.out;
    },

    over(s) {
        if (s.demo) return false;
        const n = aliveCount(s);
        return s.started >= 2 ? n <= 1 : n === 0;
    },

    diff: blastDiff,
    patch: (prev, d) => blastPatch(prev, d as BlastPatch),

    view(s) {
        if (s.gStr === null) {
            let g = "";
            for (let i = 0; i < s.grid.length; i++) g += CH[s.grid[i]!] ?? ".";
            s.gStr = g;
        }
        const idx = new Map(s.ps.map((p, i) => [p.id, i]));
        const p = s.ps.map((q) => {
            const x = q.cx + (q.tx - q.cx) * q.prog;
            const y = q.cy + (q.ty - q.cy) * q.prog;
            let st = 0;
            if (!q.alive) st = q.dieT < DIE_MS ? 2 + Math.min(3, Math.floor((q.dieT / DIE_MS) * 4)) : 6;
            else if (q.shield > 0) st = 1;
            const moving = q.alive && (q.tx !== q.cx || q.ty !== q.cy) ? 1 : 0;
            const flags = q.face | (moving << 2) | (st << 3);
            const stats = q.bombs + 10 * q.range + 100 * q.speed + 1000 * (q.kick ? 1 : 0);
            return [Math.round(x * 10), Math.round(y * 10), flags, score(s, q), stats];
        });
        const b: number[] = [];
        for (const q of s.bombs.slice(0, 400)) {
            const x = q.cx + (q.tx - q.cx) * q.prog;
            const y = q.cy + (q.ty - q.cy) * q.prog;
            b.push(Math.round(x * 10), Math.round(y * 10), Math.max(0, Math.ceil(q.fuse / 100)), idx.get(q.owner) ?? -1);
        }
        const e: number[] = [];
        for (const q of s.blasts) e.push(q.x, q.y, ...q.a, Math.min(9, Math.floor((s.time - q.t) / 100)));
        const wn: number[] = [];
        if (!s.demo && s.time >= SD_START - WARN_MS) {
            for (let k = s.sdIdx; k < s.sdOrder.length && wn.length < 120; k++) {
                const left = sdLandTime(s, k) - s.time;
                if (left > WARN_MS) break;
                wn.push(s.sdOrder[k]!, Math.max(0, Math.ceil(left / 50)));
            }
        }
        const k: number[] = [];
        for (const q of s.kos) {
            const vi = idx.get(q.v);
            if (vi === undefined) continue;
            k.push(q.k === null ? -1 : (idx.get(q.k) ?? -1), vi, Math.min(40, Math.floor((s.time - q.t) / 100)));
        }
        return {
            tl: s.demo ? -1 : Math.max(0, Math.ceil((ROUND_MS - s.time) / 1000)),
            sd: !s.demo && s.time >= SD_START ? 1 : 0,
            g: s.gStr,
            p,
            b,
            e,
            wn,
            k,
            static: { ver: s.ver, data: { w: s.w, h: s.h, n: s.ps.map((q) => [q.id, toBadge(q.av)]) } as BlastStatic },
        };
    },

    preview() {
        if (!previewCache) {
            const badges: Badge[] = [
                [0, 10, 1],
                [5, 2, 2],
                [3, 11, 0],
                [8, 10, 4],
                [1, 6, 3],
                [9, 11, 7],
                [4, 0, 5],
                [7, 2, 6],
            ];
            const pl: ArenaPlayer[] = badges.map((bd, i) => ({
                id: `p${i}`,
                name: "",
                color: badgeColor(bd),
                av: badgeAv(bd),
            }));
            const s = blast.init(20261220, pl, true);
            const r = new Rng(7);
            let v: BlastView | null = null;
            for (let tick = 0; tick < 600; tick++) {
                for (const q of s.ps) {
                    q.shield = 1e9; // nobody drops out of the screenshot
                    if (r.next() < 0.08) blast.input(s, q.id, { k: "dir", d: r.pick(["up", "down", "left", "right"] as const), src: "swipe" });
                    if (r.next() < 0.03) blast.input(s, q.id, { k: "act" });
                }
                blast.step(s, 50);
                if (tick > 90 && s.blasts.length >= 2 && s.bombs.length >= 2) {
                    const { static: st, ...rest } = blast.view(s);
                    v = { ...rest, staticData: st!.data as BlastStatic };
                    break;
                }
            }
            if (!v) {
                const { static: st, ...rest } = blast.view(s);
                v = { ...rest, staticData: st!.data as BlastStatic };
            }
            // Show it as a scored round in progress.
            v.tl = 97;
            v.k = [];
            v.p = v.p.map((row) => {
                const st = (row[2]! >> 3) & 7;
                return st === 1 ? [row[0]!, row[1]!, row[2]! & 7, row[3]!, row[4]!] : row;
            });
            previewCache = JSON.stringify(v);
        }
        return JSON.parse(previewCache) as BlastView;
    },

    render(ctx, v, { t, me, tile }) {
        const sd = v?.staticData;
        const w = Math.round(clampN(sd?.w, 5, 41, 13));
        const h = Math.round(clampN(sd?.h, 5, 41, 11));
        const names = Array.isArray(sd?.n) ? sd!.n : [];
        const g = typeof v?.g === "string" ? v.g : "";
        const prow = Array.isArray(v?.p) ? v.p.slice(0, 64) : [];
        const tl = Math.round(clampN(v?.tl, -1, 999, -1));
        const sudden = v?.sd === 1;
        const HUD = 80;
        const AH = 1000 - HUD;
        let meIdx = me ? names.findIndex((n) => Array.isArray(n) && n[0] === me) : -1;
        if (meIdx >= prow.length) meIdx = -1;
        const rowSt = (row: number[] | undefined) => (clampN(row?.[2], 0, 255) >> 3) & 7;
        const meSt = meIdx >= 0 ? rowSt(prow[meIdx]) : 6;

        clear(ctx, sudden ? "#1a0b14" : "#0a0d1c");
        const fit = Math.min(1000 / (w + 1), AH / (h + 1));
        let T = fit;
        let camX = (w - 1) / 2;
        let camY = (h - 1) / 2;
        if (meIdx >= 0 && !tile && fit < 52 && meSt < 6) {
            T = 62;
            const row = prow[meIdx]!;
            const px = clampN(row[0], 0, w * 10) / 10;
            const py = clampN(row[1], 0, h * 10) / 10;
            const hw = 1000 / T / 2;
            const hh = AH / T / 2;
            camX = w + 1 <= hw * 2 ? (w - 1) / 2 : clampN(px, -1 + hw, w - hw);
            camY = h + 1 <= hh * 2 ? (h - 1) / 2 : clampN(py, -1 + hh, h - hh);
        }
        const SX = (i: number) => 500 + (i - camX) * T;
        const SY = (j: number) => HUD + AH / 2 + (j - camY) * T;
        const x0 = Math.max(0, Math.floor(camX - 500 / T - 1));
        const x1 = Math.min(w - 1, Math.ceil(camX + 500 / T + 1));
        const y0 = Math.max(0, Math.floor(camY - AH / 2 / T - 1));
        const y1 = Math.min(h - 1, Math.ceil(camY + AH / 2 / T + 1));

        // Frame and floor.
        ctx.fillStyle = sudden ? "#5a1f33" : "#2c2650";
        ctx.fillRect(SX(-0.5) - T * 0.4, SY(-0.5) - T * 0.4, (w + 0.8) * T, (h + 0.8) * T);
        ctx.fillStyle = sudden ? "#2a1a2c" : "#12333b";
        ctx.fillRect(SX(-0.5), SY(-0.5), w * T, h * T);
        ctx.fillStyle = sudden ? "#311f33" : "#153c44";
        for (let y = y0; y <= y1; y++)
            for (let x = x0 + ((x0 + y) % 2); x <= x1; x += 2) ctx.fillRect(SX(x - 0.5), SY(y - 0.5), T, T);

        // Cells.
        const pad = T * 0.06;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const c = g[y * w + x] ?? ".";
                if (c === ".") continue;
                const sx = SX(x - 0.5);
                const sy = SY(y - 0.5);
                if (c === "#") {
                    ctx.fillStyle = "#4b3f86";
                    ctx.fillRect(sx + pad, sy + pad, T - pad * 2, T - pad * 2);
                    if (!tile) {
                        ctx.fillStyle = "#7464c4";
                        ctx.fillRect(sx + pad, sy + pad, T - pad * 2, T * 0.16);
                        ctx.fillStyle = "#2a2252";
                        ctx.fillRect(sx + pad, sy + T - pad - T * 0.14, T - pad * 2, T * 0.14);
                    }
                } else if (c === "w") {
                    ctx.fillStyle = "#7d2335";
                    ctx.fillRect(sx + 1, sy + 1, T - 2, T - 2);
                    if (!tile) {
                        ctx.strokeStyle = "#ffcc33";
                        ctx.lineWidth = T * 0.1;
                        ctx.beginPath();
                        for (const o of [0.25, 0.65]) {
                            ctx.moveTo(sx + T * o, sy + T * 0.1);
                            ctx.lineTo(sx + T * (o - 0.15), sy + T * 0.9);
                        }
                        ctx.stroke();
                    }
                } else if (c === "c" || c === "x") {
                    const burn = c === "x";
                    ctx.fillStyle = burn ? (Math.floor(t / 80) % 2 ? "#ff7a2a" : "#5a2414") : "#d08a3c";
                    rr(ctx, sx + pad, sy + pad, T - pad * 2, T - pad * 2, T * 0.12);
                    ctx.fill();
                    if (!tile && !burn) {
                        ctx.strokeStyle = "#8f5222";
                        ctx.lineWidth = T * 0.07;
                        ctx.strokeRect(sx + T * 0.22, sy + T * 0.22, T * 0.56, T * 0.56);
                        ctx.fillStyle = "#f3c27a";
                        ctx.fillRect(sx + pad, sy + pad, T - pad * 2, T * 0.08);
                    }
                } else if (PU_COLORS[c]) {
                    const bob = tile ? 0 : Math.sin(t / 200 + x + y) * T * 0.05;
                    const cx = sx + T / 2;
                    const cy = sy + T / 2 + bob;
                    if (!tile) {
                        ctx.fillStyle = PU_COLORS[c] + "44";
                        ctx.beginPath();
                        ctx.arc(cx, cy, T * 0.48, 0, Math.PI * 2);
                        ctx.fill();
                    }
                    ctx.fillStyle = PU_COLORS[c]!;
                    rr(ctx, cx - T * 0.34, cy - T * 0.34, T * 0.68, T * 0.68, T * 0.16);
                    ctx.fill();
                    drawIcon(ctx, c, cx, cy, T * 0.6);
                }
            }
        }

        // Falling block warnings.
        const wn = Array.isArray(v?.wn) ? v.wn : [];
        for (let i = 0; i + 1 < wn.length && i < 240; i += 2) {
            const cell = Math.round(clampN(wn[i], 0, w * h - 1));
            const left = clampN(wn[i + 1], 0, 14) / 14;
            const cx = SX(cell % w);
            const cy = SY(Math.floor(cell / w));
            ctx.fillStyle = `rgba(0,0,0,${0.55 * (1 - left)})`;
            ctx.beginPath();
            ctx.ellipse(cx, cy + T * 0.2, T * 0.45 * (1 - left * 0.5), T * 0.2 * (1 - left * 0.5), 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = `rgba(125,35,53,${1 - left * 0.6})`;
            ctx.fillRect(cx - T * 0.45, cy - T * 0.45 - left * T * 3, T * 0.9, T * 0.9);
        }

        // Charges.
        const bl = Array.isArray(v?.b) ? v.b : [];
        for (let i = 0; i + 3 < bl.length && i < 1600; i += 4) {
            const bx = SX(clampN(bl[i], -10, w * 10) / 10);
            const by = SY(clampN(bl[i + 1], -10, h * 10) / 10);
            const fuse = clampN(bl[i + 2], 0, 22);
            const own = names[Math.round(clampN(bl[i + 3], -1, 99, -1))]?.[1];
            const rate = fuse < 6 ? 50 : fuse < 12 ? 90 : 150;
            const k = 1 + Math.sin(t / rate) * 0.07;
            const R = T * 0.4 * k;
            if (!tile && fuse < 8) {
                ctx.fillStyle = `rgba(255,70,40,${0.25 + 0.2 * Math.sin(t / 50)})`;
                ctx.beginPath();
                ctx.arc(bx, by, R * 1.5, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.fillStyle = "#1b1830";
            ctx.beginPath();
            ctx.arc(bx, by, R, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = badgeColor(own);
            ctx.lineWidth = Math.max(2, T * 0.08);
            ctx.beginPath();
            ctx.arc(bx, by, R * 0.72, 0, Math.PI * 2);
            ctx.stroke();
            if (!tile) {
                ctx.fillStyle = "rgba(255,255,255,0.35)";
                ctx.beginPath();
                ctx.arc(bx - R * 0.35, by - R * 0.35, R * 0.2, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.fillStyle = Math.floor(t / 60) % 2 ? "#fff36b" : "#ff6a3d";
            ctx.beginPath();
            ctx.arc(bx + R * 0.55, by - R * 0.85, Math.max(2, T * 0.08), 0, Math.PI * 2);
            ctx.fill();
        }

        // Blasts: a glowing plasma cross.
        const ex = Array.isArray(v?.e) ? v.e : [];
        const layers: [string, number][] = tile
            ? [
                  ["#ff6a1f", 0.8],
                  ["#fff2b0", 0.35],
              ]
            : [
                  ["rgba(255,80,40,0.35)", 1.0],
                  ["#ff5a1f", 0.8],
                  ["#ffc23a", 0.55],
                  ["#fff8dc", 0.26],
              ];
        for (const [color, wf] of layers) {
            ctx.fillStyle = color;
            for (let i = 0; i + 6 < ex.length && i < 7 * 150; i += 7) {
                const cx = clampN(ex[i], 0, w - 1);
                const cy = clampN(ex[i + 1], 0, h - 1);
                const age = clampN(ex[i + 6], 0, 5) / 5;
                const k = (1 - age * 0.6) * wf * T;
                const hk = k / 2;
                const sx = SX(cx);
                const sy = SY(cy);
                const ad = clampN(ex[i + 2], 0, MAX_RANGE);
                const au = clampN(ex[i + 3], 0, MAX_RANGE);
                const al = clampN(ex[i + 4], 0, MAX_RANGE);
                const ar = clampN(ex[i + 5], 0, MAX_RANGE);
                const tip = 0.45;
                ctx.fillRect(sx - (al + tip) * T, sy - hk, (al + ar + tip * 2) * T, k);
                ctx.fillRect(sx - hk, sy - (au + tip) * T, k, (au + ad + tip * 2) * T);
                ctx.beginPath();
                ctx.arc(sx, sy, k * 0.7, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // Bots: me last so I'm on top.
        const order = prow.map((_, i) => i).filter((i) => i !== meIdx);
        if (meIdx >= 0) order.push(meIdx);
        for (const i of order) {
            const row = prow[i]!;
            const fl = clampN(row[2], 0, 255);
            const st = (fl >> 3) & 7;
            if (st >= 6) continue;
            const x = SX(clampN(row[0], -10, w * 10) / 10);
            const y = SY(clampN(row[1], -10, h * 10) / 10);
            if (x < -T || x > 1000 + T || y < HUD - T * 2 || y > 1000 + T) continue;
            const badge = names[i]?.[1];
            if (st >= 2) {
                const k = (st - 1) / 4;
                ctx.strokeStyle = `rgba(255,240,200,${1 - k})`;
                ctx.lineWidth = Math.max(2, T * 0.08);
                ctx.beginPath();
                ctx.arc(x, y, T * (0.3 + k * 0.6), 0, Math.PI * 2);
                ctx.stroke();
                ctx.globalAlpha = 1 - k * 0.8;
                ctx.fillStyle = badgeColor(badge);
                ctx.beginPath();
                ctx.arc(x, y - k * T * 0.5, T * 0.3 * (1 - k * 0.6), 0, Math.PI * 2);
                ctx.fill();
                ctx.globalAlpha = 1;
                continue;
            }
            if (!tile) {
                ctx.fillStyle = "rgba(0,0,0,0.3)";
                ctx.beginPath();
                ctx.ellipse(x, y + T * 0.36, T * 0.32, T * 0.1, 0, 0, Math.PI * 2);
                ctx.fill();
            }
            if (st === 1 && Math.floor(t / 100) % 2 === 0) ctx.globalAlpha = 0.4;
            drawBot(ctx, badge, x, y, T, fl & 3, (fl & 4) !== 0, t, tile);
            ctx.globalAlpha = 1;
            if (i === meIdx) {
                const s = Math.max(1, T / 50);
                const pulse = Math.sin(t / 150) * 3 * s;
                ctx.fillStyle = "#ffffff";
                ctx.beginPath();
                ctx.moveTo(x, y - T * 0.62 - pulse);
                ctx.lineTo(x - 11 * s, y - T * 0.62 - 16 * s - pulse);
                ctx.lineTo(x + 11 * s, y - T * 0.62 - 16 * s - pulse);
                ctx.closePath();
                ctx.fill();
                ctx.strokeStyle = "rgba(255,255,255,0.7)";
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(x, y, T * 0.5 + pulse, 0, Math.PI * 2);
                ctx.stroke();
            }
        }

        // HUD.
        ctx.fillStyle = "rgba(6,8,22,0.88)";
        ctx.fillRect(0, 0, 1000, HUD);
        let left = 0;
        for (const row of prow) if (rowSt(row) < 2) left++;
        const big = tile ? 40 : 30;
        if (tl >= 0) {
            const mm = Math.floor(tl / 60);
            const ss = String(tl % 60).padStart(2, "0");
            text(ctx, `${mm}:${ss}`, 24, 42, big, sudden ? "#ff5d6c" : "#ffd166", "left");
        } else text(ctx, "PRACTICE", 24, 42, tile ? 34 : 22, "#ffd166", "left");
        if (meIdx >= 0 && !tile) {
            const row = prow[meIdx]!;
            text(ctx, `LEFT ${left}/${prow.length}`, 330, 42, 22, "#7ff0ff", "center");
            const stats = clampN(row[4], 0, 9999);
            const items: [string, string][] = [
                ["b", `${stats % 10}`],
                ["r", `${Math.floor(stats / 10) % 10}`],
                ["s", `${Math.floor(stats / 100) % 10}`],
            ];
            if (stats >= 1000) items.push(["k", ""]);
            items.forEach(([kind, val], n) => {
                const ix = 500 + n * 88;
                ctx.fillStyle = PU_COLORS[kind]!;
                rr(ctx, ix, 22, 38, 38, 9);
                ctx.fill();
                drawIcon(ctx, kind, ix + 19, 41, 30);
                if (val) text(ctx, val, ix + 46, 43, 20, "#fff", "left");
            });
            text(ctx, `${Math.round(clampN(row[3], 0, 99999))}`, 976, 42, 26, "#ffffff", "right");
        } else {
            text(ctx, `PLAYERS LEFT ${left}/${prow.length}`, 976, 42, tile ? 36 : 26, "#7ff0ff", "right");
        }

        if (sudden && tl > 26) {
            if (Math.floor(t / 250) % 2 === 0) text(ctx, "SUDDEN DEATH!", 500, 160, tile ? 70 : 56, "#ff4d6a", "center", tile ? 0 : 18);
        } else if (tl >= 148) {
            text(ctx, "BLAST!", 500, 500, tile ? 120 : 100, "#fff", "center", tile ? 0 : 24);
        }

        // Knockout feed.
        const kf = Array.isArray(v?.k) ? v.k : [];
        if (!tile) {
            for (let i = 0, n = 0; i + 2 < kf.length && n < 4; i += 3, n++) {
                const y = HUD + 30 + n * 34;
                const ki = Math.round(clampN(kf[i], -1, 99, -1));
                const vi = Math.round(clampN(kf[i + 1], 0, 99));
                ctx.fillStyle = "rgba(6,8,22,0.6)";
                ctx.fillRect(12, y - 16, 124, 32);
                if (ki >= 0) drawAvatar(ctx, badgeAv(names[ki]?.[1]), 34, y, 12);
                else text(ctx, "*", 34, y, 18, "#ffcc33");
                text(ctx, ">", 70, y, 16, "#ff9a3d");
                drawAvatar(ctx, badgeAv(names[vi]?.[1]), 106, y, 12);
            }
        }
        if (meIdx >= 0 && meSt >= 2) {
            ctx.fillStyle = "rgba(6,8,22,0.75)";
            ctx.fillRect(0, 920, 1000, 70);
            text(ctx, tl < 0 ? "BOOM! BACK IN A MOMENT..." : "KNOCKED OUT · SPECTATING", 500, 955, tile ? 36 : 24, "#9fd8ff");
        }
        if (!tile) scanlines(ctx, 0.06);
    },
};
