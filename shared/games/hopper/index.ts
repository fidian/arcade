// Hopper: a road-and-river crossing game for everyone at once. All frogs share the
// same lanes of traffic, floating logs and diving shells; each player hops their own
// frog (frogs never collide, they just overlap) to fill their own five goal pockets.
//
// Lane objects are deterministic from the seed and elapsed time: lane definitions go
// out once under `static`, and each tick only sends the clock plus a compact frog list.
//
// Difficulty: the lanes are shared, so their speed cannot follow one player's level.
// Instead the whole board speeds up with time in a scored round (x1.0 -> about x1.9
// over 150 s, capped at x2). Your own level is a score/lives milestone: filling all
// five pockets empties them, pays a level bonus and grants an extra life.
// Original art, palette and sounds.
import { avatarAccent, avatarFill, type Avatar } from "../../avatar";
import { clear, roundRect, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { ArenaGame, ArenaPlayer, Dir, Input, SoundTable } from "../../types";
import { SIZE } from "../../types";

export const COLS = 15;
export const ROWS = 15;
export const CELL = SIZE / COLS; // square cells, 66.67 px
export const GOAL = 1;
export const RIV0 = 2;
export const RIV1 = 6;
export const MEDIAN = 7;
export const ROAD0 = 8;
export const ROAD1 = 12;
export const START = 13;
export const POCKETS = [1, 4, 7, 10, 13]; // pocket columns
const FULL = (1 << POCKETS.length) - 1;

const HOP_MS = 110; // hop animation / minimum time between hops
const SWIPE_DUP_MS = 120; // same-direction swipe events closer than this = one swipe
const TRIP_MS = 30000; // time allowed per crossing
const DEAD_MS = 1200; // death animation (scored)
const DEMO_DEAD_MS = 700; // practice: quick respawn
const HOME_MS = 700; // sitting in the pocket before the next trip
const LIVES = 3;
const MAX_LIVES = 6;
const RAMP = 0.006; // scored: speed factor grows by this per second
const RAMP_MAX = 2;
const FW = 0.3; // frog half-width in cells (vs vehicles)
const DIVE_PERIOD = 7; // seconds per shell dive cycle

// Frog states (view)
export const ALIVE = 0;
export const HOPPING = 1; // view only: alive, mid-hop
export const SQUASHED = 2;
export const SPLASHED = 3;
export const TIMEOUT = 4;
export const HOME = 5;
export const OUT = 6;

const FACE: Record<Dir, number> = { up: 0, right: 1, down: 2, left: 3 };

/** Lane kinds. */
export const ROAD = 0;
export const LOG = 1;
export const SHELL = 2;

/** A lane: objects at left edge mod(o[i] + v * P, w) - n, P = ramped phase (s). */
export interface Lane {
    y: number; // row
    k: number; // ROAD / LOG / SHELL
    v: number; // cells per second at speed x1 (signed)
    n: number; // object length in cells
    w: number; // wrap width in cells
    o: number[]; // offsets
    d: number; // bitmask: which objects dive (shells)
    s: number; // style (vehicle type)
}

export interface HopperStatic {
    L: Lane[];
    r: number; // ramp per second
    m: number; // max speed factor
    p: [string, string, Avatar][]; // id, color, badge (same order as view.p)
}

/** Per frog: [px, row, st, face, lives, pocketMask, score, level, tripSec]. */
type FV = number[];

export interface HopperView {
    t: number; // elapsed ms
    p: FV[];
    staticData?: HopperStatic;
    fx?: unknown;
}

interface Frog {
    id: string;
    color: string;
    av: Avatar;
    col: number; // spawn column
    x: number; // center, in cells
    y: number; // row
    face: number;
    st: number;
    timer: number; // ms in current (dead / home) state
    hopCd: number;
    hopAnim: number;
    pend: Dir | null;
    lives: number;
    mask: number;
    score: number;
    lvl: number;
    best: number; // best row this trip
    trip: number; // ms left on this trip
    swD: Dir | null;
    swT: number;
}

export interface HopperState {
    rng: Rng;
    demo: boolean;
    time: number; // ms
    lanes: Lane[];
    byRow: number[]; // row -> lane index or -1
    xs: number[][]; // per lane, left edges at the current time
    ok: boolean[][]; // per lane, object can be stood on (shell surfaced)
    ramp: number;
    max: number;
    fs: Frog[];
    joined: number;
    ver: number;
    sdata: HopperStatic | null;
    sver: number;
    fx: { p?: string; s: string }[];
}

const sounds: SoundTable = {
    hop: [{ f: 520, to: 760, d: 0.05, w: "square", v: 0.12 }],
    splash: [
        { f: 1200, to: 300, d: 0.25, noise: true, v: 0.22 },
        { f: 420, to: 160, d: 0.3, w: "sine", v: 0.2, at: 0.05 },
    ],
    squash: [
        { f: 160, to: 50, d: 0.18, w: "sawtooth", v: 0.3 },
        { f: 600, to: 200, d: 0.12, noise: true, v: 0.18 },
    ],
    home: [
        { f: 660, d: 0.07, w: "triangle", v: 0.25 },
        { f: 880, d: 0.07, w: "triangle", v: 0.25, at: 0.07 },
        { f: 1175, d: 0.16, w: "triangle", v: 0.25, at: 0.14 },
    ],
    level: [
        { f: 523, d: 0.09, w: "square", v: 0.18 },
        { f: 659, d: 0.09, w: "square", v: 0.18, at: 0.09 },
        { f: 784, d: 0.09, w: "square", v: 0.18, at: 0.18 },
        { f: 1047, d: 0.3, w: "square", v: 0.18, at: 0.27 },
    ],
    extra: [
        { f: 990, d: 0.06, w: "triangle", v: 0.2, at: 0.45 },
        { f: 1320, d: 0.06, w: "triangle", v: 0.2, at: 0.52 },
        { f: 1760, d: 0.14, w: "triangle", v: 0.2, at: 0.59 },
    ],
};

// ------------------------------------------------------------------ lanes

const r2 = (x: number) => Math.round(x * 100) / 100;
const mod = (a: number, w: number) => ((a % w) + w) % w;

interface Tpl {
    y: number;
    k: number;
    n: [number, number]; // length range
    c: [number, number]; // count range
    v: [number, number]; // speed range
    gap: number; // min gap between objects
    s: number;
    dive?: number; // number of diving shell groups
}

const TPL: Tpl[] = [
    // river, top to bottom
    { y: 2, k: LOG, n: [3, 4], c: [3, 3], v: [1.1, 1.5], gap: 1.6, s: 0 },
    { y: 3, k: SHELL, n: [2, 2], c: [4, 5], v: [1.3, 1.7], gap: 1.4, s: 0, dive: 2 },
    { y: 4, k: LOG, n: [5, 6], c: [2, 3], v: [1.8, 2.3], gap: 2, s: 0 },
    { y: 5, k: LOG, n: [3, 3], c: [3, 4], v: [0.9, 1.3], gap: 1.6, s: 0 },
    { y: 6, k: SHELL, n: [3, 3], c: [4, 4], v: [1.0, 1.4], gap: 1.4, s: 0, dive: 1 },
    // road, top to bottom
    { y: 8, k: ROAD, n: [2, 2], c: [2, 3], v: [1.2, 1.6], gap: 3, s: 4 },
    { y: 9, k: ROAD, n: [1, 1], c: [1, 2], v: [3.6, 4.6], gap: 6, s: 3 },
    { y: 10, k: ROAD, n: [1, 1], c: [3, 4], v: [1.5, 2.0], gap: 2.6, s: 2 },
    { y: 11, k: ROAD, n: [1, 1], c: [3, 3], v: [0.8, 1.2], gap: 2.6, s: 1 },
    { y: 12, k: ROAD, n: [1, 1], c: [3, 4], v: [1.0, 1.5], gap: 2.6, s: 0 },
];

/** Build the shared lanes for a seed. Deterministic. */
export function buildLanes(rng: Rng): Lane[] {
    const out: Lane[] = [];
    let dirRiver = rng.next() < 0.5 ? 1 : -1;
    let dirRoad = rng.next() < 0.5 ? 1 : -1;
    for (const t of TPL) {
        const n = t.n[0] + rng.int(t.n[1] - t.n[0] + 1);
        const c = t.c[0] + rng.int(t.c[1] - t.c[0] + 1);
        const sp = rng.range(t.v[0], t.v[1]);
        let dir: number;
        if (t.k === ROAD) {
            dir = dirRoad;
            dirRoad = -dirRoad;
        } else {
            dir = dirRiver;
            dirRiver = -dirRiver;
        }
        const w = Math.ceil(Math.max(COLS + n + 1, c * (n + t.gap)));
        const space = w / c;
        const slack = Math.max(0, space - n - t.gap);
        const base = rng.next() * w;
        const o: number[] = [];
        for (let i = 0; i < c; i++) o.push(r2(mod(base + i * space + rng.next() * slack, w)));
        let d = 0;
        if (t.dive) {
            const picks = rng.shuffle(o.map((_, i) => i)).slice(0, Math.min(t.dive, c - 1));
            for (const i of picks) d |= 1 << i;
        }
        out.push({ y: t.y, k: t.k, v: r2(sp * dir), n, w, o, d, s: t.s });
    }
    return out;
}

/** Ramped phase (seconds of travel at speed x1) for elapsed seconds t. */
export function phase(t: number, r: number, m: number): number {
    if (r <= 0) return t;
    const ts = (m - 1) / r;
    if (t < ts) return t + (r * t * t) / 2;
    return ts + (r * ts * ts) / 2 + m * (t - ts);
}

export function speedFactor(t: number, r: number, m: number): number {
    return Math.min(m, 1 + r * t);
}

/** Left edge of object i of a lane at phase P. */
export function objLeft(l: Lane, i: number, P: number): number {
    return mod(l.o[i]! + l.v * P, l.w) - l.n;
}

/** Dive level of shell i at plain time t (s): 0 surfaced, 1 half (still safe), 2 under. */
export function diveLevel(l: Lane, i: number, t: number): number {
    if (!(l.d & (1 << i))) return 0;
    const u = mod(t / DIVE_PERIOD + i * 0.37, 1);
    if (u < 0.58) return 0;
    if (u < 0.7) return 1;
    if (u < 0.9) return 2;
    return 1;
}

function refreshLanes(s: HopperState, P: number, t: number) {
    for (let li = 0; li < s.lanes.length; li++) {
        const l = s.lanes[li]!;
        const xs = s.xs[li]!;
        const ok = s.ok[li]!;
        for (let i = 0; i < l.o.length; i++) {
            xs[i] = objLeft(l, i, P);
            ok[i] = l.k !== SHELL || diveLevel(l, i, t) < 2;
        }
    }
}

// ------------------------------------------------------------------ frogs

const SPAWN_OFF = [0, -2, 2, -4, 4, -6, 6, -1, 1, -3, 3, -5, 5];

function newFrog(s: HopperState, p: ArenaPlayer): Frog {
    const col = 7 + SPAWN_OFF[s.joined++ % SPAWN_OFF.length]!;
    const f: Frog = {
        id: p.id,
        color: p.color,
        av: p.av ?? { bg: 3, fg: 10, pat: 0 },
        col,
        x: col + 0.5,
        y: START,
        face: 0,
        st: ALIVE,
        timer: 0,
        hopCd: 0,
        hopAnim: 0,
        pend: null,
        lives: LIVES,
        mask: 0,
        score: 0,
        lvl: 1,
        best: START,
        trip: TRIP_MS,
        swD: null,
        swT: -1e9,
    };
    return f;
}

function spawn(f: Frog) {
    f.x = f.col + 0.5;
    f.y = START;
    f.face = 0;
    f.st = ALIVE;
    f.timer = 0;
    f.hopCd = 0;
    f.hopAnim = 0;
    f.pend = null;
    f.best = START;
    f.trip = TRIP_MS;
}

function die(s: HopperState, f: Frog, kind: number) {
    f.st = kind;
    f.timer = 0;
    f.pend = null;
    if (!s.demo) f.lives = Math.max(0, f.lives - 1);
    s.fx.push({ p: f.id, s: kind === SPLASHED ? "splash" : "squash" });
}

function goHome(s: HopperState, f: Frog, k: number) {
    f.mask |= 1 << k;
    f.score += 50 + 10 * Math.floor(f.trip / 1000);
    f.st = HOME;
    f.timer = 0;
    f.pend = null;
    f.x = POCKETS[k]! + 0.5;
    f.y = GOAL;
    f.face = 0;
    s.fx.push({ p: f.id, s: "home" });
    if (f.mask === FULL) {
        f.score += 500 * f.lvl;
        f.lvl++;
        f.mask = 0;
        f.lives = Math.min(MAX_LIVES, f.lives + 1);
        s.fx.push({ p: f.id, s: "level" });
        s.fx.push({ p: f.id, s: "extra" });
    }
}

const isRiver = (y: number) => y >= RIV0 && y <= RIV1;

function hop(s: HopperState, f: Frog, d: Dir) {
    f.face = FACE[d];
    let x = f.x;
    let y = f.y;
    if (d === "up") {
        if (y === RIV0) {
            for (let k = 0; k < POCKETS.length; k++) {
                if (Math.abs(x - (POCKETS[k]! + 0.5)) < 0.6 && !(f.mask & (1 << k))) {
                    goHome(s, f, k);
                    return;
                }
            }
            return; // hedge or a pocket you already filled: blocked
        }
        y--;
    } else if (d === "down") {
        if (y >= START) return;
        y++;
    } else {
        x += d === "left" ? -1 : 1;
        x = Math.max(0.5, Math.min(COLS - 0.5, x));
    }
    if (!isRiver(y)) x = Math.max(0.5, Math.min(COLS - 0.5, Math.floor(x) + 0.5));
    f.x = x;
    f.y = y;
    if (y < f.best) {
        f.best = y;
        f.score += 10;
    }
    f.hopCd = HOP_MS;
    f.hopAnim = HOP_MS;
    s.fx.push({ p: f.id, s: "hop" });
}

function checkFrog(s: HopperState, f: Frog, dP: number) {
    const li = s.byRow[f.y] ?? -1;
    if (li < 0) return;
    const l = s.lanes[li]!;
    const xs = s.xs[li]!;
    if (l.k === ROAD) {
        for (let i = 0; i < xs.length; i++) {
            const a = xs[i]! + 0.1;
            const b = xs[i]! + l.n - 0.1;
            if (f.x + FW > a && f.x - FW < b) {
                die(s, f, SQUASHED);
                return;
            }
        }
        return;
    }
    // River: drift with the lane, then look for something to stand on.
    f.x += l.v * dP;
    if (f.x < 0 || f.x > COLS) {
        die(s, f, SPLASHED);
        return;
    }
    const ok = s.ok[li]!;
    for (let i = 0; i < xs.length; i++) {
        if (ok[i] && f.x >= xs[i]! - 0.12 && f.x <= xs[i]! + l.n + 0.12) return;
    }
    die(s, f, SPLASHED);
}

function makeState(seed: number, players: ArenaPlayer[], demo: boolean): HopperState {
    const rng = new Rng(seed);
    const lanes = buildLanes(rng);
    const byRow: number[] = Array.from({ length: ROWS }, () => -1);
    lanes.forEach((l, i) => (byRow[l.y] = i));
    const s: HopperState = {
        rng,
        demo,
        time: 0,
        lanes,
        byRow,
        xs: lanes.map((l) => l.o.map(() => 0)),
        ok: lanes.map((l) => l.o.map(() => true)),
        ramp: demo ? 0 : RAMP,
        max: demo ? 1 : RAMP_MAX,
        fs: [],
        joined: 0,
        ver: 1,
        sdata: null,
        sver: 0,
        fx: [],
    };
    const seen = new Set<string>();
    for (const p of players) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        s.fs.push(newFrog(s, p));
    }
    refreshLanes(s, 0, 0);
    return s;
}

export const hopper: ArenaGame<HopperState, HopperView> = {
    id: "hopper",
    label: "Hopper (road & river crossing)",
    kind: "arena",
    badge: "SOLO/MULTI",
    timeLimitSec: 150,
    help: "Arrows / swipe to hop · Cross the road, ride logs & shells · Fill your 5 pockets",
    sounds,

    init(seed, players, demo) {
        return makeState(seed, players, demo);
    },

    join(s, p) {
        if (s.fs.some((f) => f.id === p.id)) return;
        s.fs.push(newFrog(s, p));
        s.ver++;
    },

    leave(s, id) {
        const i = s.fs.findIndex((f) => f.id === id);
        if (i < 0) return;
        s.fs.splice(i, 1);
        s.ver++;
    },

    input(s, id, ev: Input) {
        if (ev.k !== "dir") return;
        const f = s.fs.find((q) => q.id === id);
        if (!f || f.st !== ALIVE) return;
        if (ev.src === "swipe") {
            const dup = f.swD === ev.d && s.time - f.swT < SWIPE_DUP_MS;
            f.swD = ev.d;
            f.swT = s.time;
            if (dup) return;
        }
        if (f.hopCd > 0) f.pend = ev.d;
        else hop(s, f, ev.d);
    },

    step(s, dt) {
        const t0 = s.time / 1000;
        s.time += dt;
        const t1 = s.time / 1000;
        const P1 = phase(t1, s.ramp, s.max);
        const dP = P1 - phase(t0, s.ramp, s.max);
        refreshLanes(s, P1, t1);
        const deadMs = s.demo ? DEMO_DEAD_MS : DEAD_MS;
        for (const f of s.fs) {
            switch (f.st) {
                case ALIVE:
                    f.hopCd -= dt;
                    f.hopAnim -= dt;
                    if (f.hopCd <= 0 && f.pend) {
                        const d = f.pend;
                        f.pend = null;
                        hop(s, f, d);
                        if (f.st !== ALIVE) break; // reached a pocket
                    }
                    f.trip -= dt;
                    checkFrog(s, f, dP);
                    if (f.st === ALIVE && f.trip <= 0) die(s, f, TIMEOUT);
                    break;
                case SQUASHED:
                case SPLASHED:
                case TIMEOUT:
                    f.timer += dt;
                    if (f.timer >= deadMs) {
                        if (s.demo || f.lives > 0) spawn(f);
                        else f.st = OUT;
                    }
                    break;
                case HOME:
                    f.timer += dt;
                    if (f.timer >= HOME_MS) spawn(f);
                    break;
            }
        }
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const f of s.fs) out[f.id] = f.score;
        return out;
    },

    alive(s, id) {
        const f = s.fs.find((q) => q.id === id);
        return !!f && f.st !== OUT;
    },

    over(s) {
        return !s.demo && s.fs.length > 0 && s.fs.every((f) => f.st === OUT);
    },

    view(s) {
        if (!s.sdata || s.sver !== s.ver) {
            s.sdata = { L: s.lanes, r: s.ramp, m: s.max, p: s.fs.map((f) => [f.id, f.color, f.av]) };
            s.sver = s.ver;
        }
        const p: FV[] = new Array(s.fs.length);
        for (let i = 0; i < s.fs.length; i++) {
            const f = s.fs[i]!;
            const st = f.st === ALIVE && f.hopAnim > 0 ? HOPPING : f.st;
            p[i] = [
                Math.round(f.x * CELL),
                f.y,
                st,
                f.face,
                f.lives,
                f.mask,
                f.score,
                f.lvl,
                Math.max(0, Math.ceil(f.trip / 1000)),
            ];
        }
        return { t: s.time, p, static: { ver: s.ver, data: s.sdata } };
    },

    preview() {
        const lanes = buildLanes(new Rng(20240611));
        const tMs = 47000;
        const P = phase(tMs / 1000, RAMP, RAMP_MAX);
        const avs: Avatar[] = [
            { bg: 3, fg: 2, pat: 2 },
            { bg: 9, fg: 10, pat: 1 },
            { bg: 5, fg: 6, pat: 3 },
            { bg: 1, fg: 2, pat: 7 },
            { bg: 7, fg: 10, pat: 4 },
            { bg: 2, fg: 0, pat: 5 },
            { bg: 4, fg: 11, pat: 6 },
            { bg: 8, fg: 10, pat: 2 },
        ];
        const byRow = new Map(lanes.map((l) => [l.y, l]));
        // Put a frog on a visible log/shell in a river row.
        const onRiver = (row: number, pick: number) => {
            const l = byRow.get(row)!;
            const vis: number[] = [];
            for (let i = 0; i < l.o.length; i++) {
                const c = objLeft(l, i, P) + l.n / 2;
                if (c > 1.5 && c < COLS - 1.5 && diveLevel(l, i, tMs / 1000) === 0) vis.push(c);
            }
            return Math.round((vis[pick % Math.max(1, vis.length)] ?? 7.5) * CELL);
        };
        // A road cell near column c with no vehicle in it.
        const cx = (c: number, row = 0) => {
            const l = byRow.get(row);
            for (let k = 0; l && k < COLS; k++) {
                const x = ((c + k) % COLS) + 0.5;
                let hit = false;
                for (let i = 0; i < l.o.length; i++) {
                    const xl = objLeft(l, i, P);
                    if (x + 0.8 > xl && x - 0.8 < xl + l.n) hit = true;
                }
                if (!hit) return Math.round(x * CELL);
            }
            return Math.round((c + 0.5) * CELL);
        };
        const p: FV[] = [
            [onRiver(4, 0), 4, 0, 0, 2, 0b00101, 1840, 1, 18],
            [onRiver(2, 1), 2, 1, 0, 3, 0b10011, 2210, 1, 12],
            [onRiver(5, 0), 5, 0, 3, 3, 0b00001, 960, 1, 21],
            [cx(6), MEDIAN, 0, 0, 1, 0b01000, 1300, 1, 9],
            [cx(10, 10), 10, 1, 0, 2, 0, 520, 1, 24],
            [cx(3, 12), 12, 0, 1, 3, 0, 260, 1, 27],
            [cx(12), START, 0, 0, 3, 0b00010, 700, 1, 29],
            [cx(8), 11, SQUASHED, 0, 2, 0, 340, 1, 20],
        ];
        return {
            t: tMs,
            p,
            staticData: { L: lanes, r: RAMP, m: RAMP_MAX, p: avs.map((a, i) => [`p${i}`, "#fff", a]) },
        };
    },

    render(ctx, v, opts) {
        renderHopper(ctx, v, opts.t, opts.me, opts.tile);
    },
};

// ------------------------------------------------------------------ rendering

const C = {
    hud: "#0e0b1c",
    hedge: "#1f4a3a",
    hedgeHi: "#2c6a50",
    water: "#143760",
    waterHi: "#2a5d8f",
    stone: "#3e3452",
    stoneHi: "#56496e",
    road: "#1f1e29",
    roadLine: "#8f8aa6",
    curb: "#c8a94a",
    log: "#7a4a28",
    logHi: "#a06a3c",
    logEnd: "#d1a26a",
    shell: "#d4633e",
    shellHi: "#f39a68",
    shellDark: "#7b3a26",
};
const CAR = ["#ffcc33", "#5ad1e6", "#ff6b5a", "#c77dff", "#e7e6f0"];

function rowY(r: number) {
    return r * CELL;
}

function drawLane(ctx: CanvasRenderingContext2D, l: Lane, P: number, ts: number, tile: boolean) {
    const y = rowY(l.y);
    for (let i = 0; i < l.o.length; i++) {
        const xl = objLeft(l, i, P);
        if (xl + l.n < 0 || xl > COLS) continue;
        const x = xl * CELL;
        const w = l.n * CELL;
        if (l.k === LOG) {
            const pad = CELL * 0.14;
            ctx.fillStyle = C.log;
            roundRect(ctx, x + 2, y + pad, w - 4, CELL - pad * 2, CELL * 0.3);
            ctx.fill();
            if (!tile) {
                ctx.fillStyle = C.logHi;
                ctx.fillRect(x + CELL * 0.3, y + pad + 5, w - CELL * 0.6, 5);
                ctx.fillRect(x + CELL * 0.6, y + CELL / 2 + 4, w - CELL * 1.4, 4);
                ctx.fillStyle = C.logEnd;
                ctx.beginPath();
                ctx.ellipse(x + w - CELL * 0.22, y + CELL / 2, CELL * 0.14, CELL * 0.3, 0, 0, Math.PI * 2);
                ctx.fill();
            }
        } else if (l.k === SHELL) {
            const dl = diveLevel(l, i, ts);
            if (dl === 2) {
                if (!tile) {
                    ctx.strokeStyle = "rgba(160,210,255,0.35)";
                    ctx.lineWidth = 2;
                    for (let k = 0; k < l.n; k++) {
                        ctx.beginPath();
                        ctx.ellipse(x + (k + 0.5) * CELL, y + CELL / 2, CELL * 0.32, CELL * 0.16, 0, 0, Math.PI * 2);
                        ctx.stroke();
                    }
                }
                continue;
            }
            for (let k = 0; k < l.n; k++) {
                const cx = x + (k + 0.5) * CELL;
                const cy = y + CELL / 2;
                const r = CELL * (dl === 1 ? 0.33 : 0.4);
                ctx.fillStyle = dl === 1 ? C.shellDark : C.shell;
                ctx.beginPath();
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.fill();
                if (!tile && dl === 0) {
                    ctx.fillStyle = C.shellHi;
                    ctx.beginPath();
                    ctx.arc(cx - r * 0.25, cy - r * 0.25, r * 0.45, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.strokeStyle = C.shellDark;
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.arc(cx, cy, r * 0.7, 0, Math.PI * 2);
                    ctx.stroke();
                }
            }
        } else {
            drawVehicle(ctx, x, y, w, l.s, l.v > 0, tile);
        }
    }
}

function drawVehicle(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, style: number, right: boolean, tile: boolean) {
    const col = CAR[style % CAR.length]!;
    const pad = CELL * (style === 3 ? 0.22 : 0.15);
    const h = CELL - pad * 2;
    const bx = x + 4;
    const bw = w - 8;
    // wheels
    ctx.fillStyle = "#0a0a10";
    const wh = CELL * 0.12;
    for (const fx of [0.2, 0.8]) {
        ctx.fillRect(bx + bw * fx - wh, y + pad - wh * 0.6, wh * 2, wh * 1.2);
        ctx.fillRect(bx + bw * fx - wh, y + pad + h - wh * 0.6, wh * 2, wh * 1.2);
    }
    ctx.fillStyle = col;
    roundRect(ctx, bx, y + pad, bw, h, style === 3 ? h / 2 : 8);
    ctx.fill();
    if (tile) return;
    // cab / windshield toward the travel direction
    const front = right ? bx + bw : bx;
    const sgn = right ? -1 : 1;
    ctx.fillStyle = "rgba(10,20,40,0.75)";
    if (style === 4) {
        // hauler: cab block at the front, container behind
        ctx.fillRect(front + sgn * CELL * 0.75 - (right ? 0 : 3), y + pad + 3, 3, h - 6);
        ctx.fillRect(front + sgn * CELL * 0.45 - (right ? CELL * 0.12 : 0), y + pad + 6, CELL * 0.12, h - 12);
        ctx.fillStyle = "rgba(0,0,0,0.15)";
        for (let k = 1; k < 6; k++) ctx.fillRect(bx + (bw * k) / 8, y + pad + 4, 2, h - 8);
    } else {
        ctx.fillRect(front + sgn * CELL * 0.34 - (right ? CELL * 0.14 : 0), y + pad + 6, CELL * 0.14, h - 12);
        if (style !== 3) ctx.fillRect(bx + bw / 2 - CELL * 0.07 - sgn * 6, y + pad + 8, CELL * 0.12, h - 16);
    }
    // lights
    ctx.fillStyle = "#fff6b0";
    ctx.fillRect(front + (right ? -5 : 1), y + pad + 4, 4, 6);
    ctx.fillRect(front + (right ? -5 : 1), y + pad + h - 10, 4, 6);
    ctx.fillStyle = "#ff3355";
    const back = right ? bx : bx + bw;
    ctx.fillRect(back + (right ? 1 : -4), y + pad + 4, 3, 5);
    ctx.fillRect(back + (right ? 1 : -4), y + pad + h - 9, 3, 5);
    if (style === 3) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(bx + 6, y + CELL / 2 - 2, bw - 12, 4);
    }
}

function drawFrog(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    face: number,
    av: Avatar,
    st: number,
    tile: boolean,
) {
    const r = CELL * 0.42;
    const acc = avatarAccent(av);
    ctx.save();
    ctx.translate(cx, cy);
    if (st === SPLASHED) {
        ctx.strokeStyle = acc;
        ctx.lineWidth = 4;
        for (const k of [0.4, 0.75, 1.05]) {
            ctx.beginPath();
            ctx.ellipse(0, 0, r * k, r * k * 0.6, 0, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.fillStyle = avatarFill(ctx, av, r * 0.6);
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        return;
    }
    ctx.rotate((face * Math.PI) / 2);
    if (st === SQUASHED || st === TIMEOUT) ctx.scale(1.35, 0.45);
    else if (st === HOPPING) ctx.scale(1.08, 1.18);
    // legs
    ctx.fillStyle = acc;
    const legs: [number, number, number, number][] = [
        [-0.62, -0.42, 0.2, 0.16],
        [0.62, -0.42, 0.2, 0.16],
        [-0.66, 0.5, 0.28, 0.2],
        [0.66, 0.5, 0.28, 0.2],
    ];
    for (const [lx, ly, rx, ry] of legs) {
        ctx.beginPath();
        ctx.ellipse(lx * r, ly * r, rx * r, ry * r, 0, 0, Math.PI * 2);
        ctx.fill();
    }
    // body
    ctx.fillStyle = st === TIMEOUT ? "#8a8a99" : avatarFill(ctx, av, r * 0.7);
    ctx.beginPath();
    ctx.ellipse(0, 0.08 * r, r * 0.62, r * 0.78, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = acc;
    ctx.lineWidth = Math.max(2, r * 0.12);
    ctx.stroke();
    if (st === SQUASHED || st === TIMEOUT) {
        ctx.restore();
        return;
    }
    // eyes
    for (const ex of [-0.34, 0.34]) {
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(ex * r, -0.6 * r, r * 0.22, 0, Math.PI * 2);
        ctx.fill();
        if (!tile) {
            ctx.strokeStyle = acc;
            ctx.lineWidth = 2;
            ctx.stroke();
        }
        ctx.fillStyle = "#111";
        ctx.beginPath();
        ctx.arc(ex * r, -0.66 * r, r * 0.1, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

function renderHopper(ctx: CanvasRenderingContext2D, v: HopperView, t: number, me: string | null, tile: boolean) {
    const sd = v.staticData;
    const lanes = sd?.L ?? [];
    const ts = (v.t ?? 0) / 1000;
    const P = phase(ts, sd?.r ?? 0, sd?.m ?? 1);
    const ids = sd?.p ?? [];
    const frogs = v.p ?? [];
    clear(ctx, C.hud);

    // Ground: river, banks, road
    ctx.fillStyle = C.water;
    ctx.fillRect(0, rowY(RIV0), SIZE, (RIV1 - RIV0 + 1) * CELL);
    if (!tile) {
        ctx.fillStyle = C.waterHi;
        for (let r = RIV0; r <= RIV1; r++) {
            for (let k = 0; k < 6; k++) {
                const xx = mod(k * 173 + r * 61 + (r % 2 ? 1 : -1) * t * 0.02, SIZE + 60) - 30;
                ctx.fillRect(xx, rowY(r) + CELL * (0.25 + ((k * 7) % 5) * 0.12), 26, 3);
            }
        }
    }
    for (const r of [MEDIAN, START]) {
        ctx.fillStyle = C.stone;
        ctx.fillRect(0, rowY(r), SIZE, CELL);
        if (!tile) {
            ctx.fillStyle = C.stoneHi;
            for (let k = 0; k < 30; k++) {
                const px = (k * 97 + r * 31) % SIZE;
                const py = rowY(r) + 8 + ((k * 37) % (CELL - 16));
                ctx.fillRect(px, py, 6, 4);
            }
        }
    }
    ctx.fillStyle = C.road;
    ctx.fillRect(0, rowY(ROAD0), SIZE, (ROAD1 - ROAD0 + 1) * CELL);
    ctx.fillStyle = C.curb;
    ctx.fillRect(0, rowY(ROAD0), SIZE, 3);
    ctx.fillRect(0, rowY(ROAD1 + 1) - 3, SIZE, 3);
    if (!tile) {
        ctx.fillStyle = C.roadLine;
        for (let r = ROAD0 + 1; r <= ROAD1; r++) {
            for (let x = 10; x < SIZE; x += 70) ctx.fillRect(x, rowY(r) - 1, 36, 3);
        }
    }

    // Goal bank with pockets
    ctx.fillStyle = C.hedge;
    ctx.fillRect(0, rowY(GOAL), SIZE, CELL);
    if (!tile) {
        ctx.fillStyle = C.hedgeHi;
        for (let x = 0; x < SIZE; x += 34) {
            ctx.beginPath();
            ctx.arc(x + 17, rowY(GOAL) + 14, 14, 0, Math.PI * 2);
            ctx.fill();
        }
    }
    // Whose pockets to show: me, else the leader.
    let showIdx = -1;
    if (me) showIdx = ids.findIndex((q) => q[0] === me);
    if (showIdx < 0) {
        let best = -1;
        frogs.forEach((f, i) => {
            if ((f[6] ?? 0) > best) {
                best = f[6] ?? 0;
                showIdx = i;
            }
        });
    }
    const showRow = showIdx >= 0 ? frogs[showIdx] : undefined;
    const showAv = showIdx >= 0 ? ids[showIdx]?.[2] : undefined;
    const mask = showRow?.[5] ?? 0;
    for (let k = 0; k < POCKETS.length; k++) {
        const px = POCKETS[k]! * CELL;
        ctx.fillStyle = C.water;
        roundRect(ctx, px + 4, rowY(GOAL) + 8, CELL - 8, CELL - 4, 14);
        ctx.fill();
        if (!tile) {
            ctx.strokeStyle = "#7fd6a8";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.ellipse(px + CELL / 2, rowY(GOAL) + CELL * 0.58, CELL * 0.32, CELL * 0.22, 0, 0, Math.PI * 2);
            ctx.stroke();
        }
        if (mask & (1 << k) && showAv) drawFrog(ctx, px + CELL / 2, rowY(GOAL) + CELL * 0.56, 2, showAv, ALIVE, tile);
    }

    for (const l of lanes) drawLane(ctx, l, P, ts, tile);

    // Frogs: others translucent, me on top.
    let meIdx = -1;
    ctx.save();
    ctx.globalAlpha = me ? 0.5 : 0.92;
    for (let i = 0; i < frogs.length; i++) {
        const f = frogs[i]!;
        const id = ids[i];
        if (!id) continue;
        if (id[0] === me) {
            meIdx = i;
            continue;
        }
        if (f[2] === OUT) continue;
        drawFrog(ctx, f[0] ?? 0, rowY(f[1] ?? START) + CELL / 2, f[3] ?? 0, id[2], f[2] ?? 0, tile);
    }
    ctx.restore();
    const mine = meIdx >= 0 ? frogs[meIdx] : undefined;
    const myAv = meIdx >= 0 ? ids[meIdx]![2] : undefined;
    if (mine && myAv && mine[2] !== OUT) {
        const cx = mine[0] ?? 0;
        const cy = rowY(mine[1] ?? START) + CELL / 2;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = tile ? 6 : 3;
        ctx.beginPath();
        ctx.arc(cx, cy, CELL * 0.52, 0, Math.PI * 2);
        ctx.stroke();
        if (!tile) {
            ctx.save();
            ctx.shadowColor = "#ffffff";
            ctx.shadowBlur = 14;
            drawFrog(ctx, cx, cy, mine[3] ?? 0, myAv, mine[2] ?? 0, tile);
            ctx.restore();
        } else drawFrog(ctx, cx, cy, mine[3] ?? 0, myAv, mine[2] ?? 0, tile);
        // bobbing marker
        const by = cy - CELL * 0.62 - (tile ? 0 : Math.abs(Math.sin(t / 180)) * 6);
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.moveTo(cx - 10, by - 12);
        ctx.lineTo(cx + 10, by - 12);
        ctx.lineTo(cx, by);
        ctx.closePath();
        ctx.fill();
    }

    // HUD
    const hy = CELL / 2;
    const fs = tile ? 40 : 26;
    const row = mine ?? (me ? undefined : showRow);
    if (row) {
        text(ctx, `${row[6] ?? 0}`, 20, hy, fs, "#ffe066", "left");
        text(ctx, `LV ${row[7] ?? 1}`, SIZE / 2, hy, fs, "#9fe8c0");
    }
    if (!tile) {
        const sf = speedFactor(ts, sd?.r ?? 0, sd?.m ?? 1);
        text(ctx, `SPEED x${sf.toFixed(1)}`, SIZE - 20, hy, 20, "#8fb8ff", "right");
    }
    const by = rowY(ROWS - 1) + CELL / 2;
    if (mine && myAv) {
        if (mine[2] === OUT) text(ctx, "OUT", SIZE / 2, by, fs, "#ff6b6b");
        else {
            const lives = Math.min(MAX_LIVES, mine[4] ?? 0);
            for (let k = 0; k < lives; k++) {
                ctx.save();
                ctx.translate(40 + k * 48, by);
                ctx.scale(0.6, 0.6);
                drawFrog(ctx, 0, 0, 0, myAv, ALIVE, true);
                ctx.restore();
            }
            // trip timer bar
            const left = Math.max(0, Math.min(1, ((mine[8] ?? 0) * 1000) / TRIP_MS));
            const bw = SIZE * 0.45;
            const bx = SIZE - 20 - bw;
            ctx.fillStyle = "#2a2540";
            ctx.fillRect(bx, by - 10, bw, 20);
            ctx.fillStyle = left < 0.25 ? "#ff5a5a" : "#7be07b";
            ctx.fillRect(bx + bw * (1 - left), by - 10, bw * left, 20);
        }
    }
    if (!tile) scanlines(ctx, 0.08);
}
