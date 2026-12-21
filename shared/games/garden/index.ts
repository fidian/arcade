// Co-op lane defense: pests crawl in from the right along 5-10 garden rows; the whole
// group plants defenders on a shared grid to stop them before they eat the garden beds.
// Every player has their own energy pool, cursor, selected card and plant cooldowns, and
// a fair-share cap on how many cells they may hold, so nobody fights over the grid.
import { circle, clear, roundRect, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { AVATAR_COLORS } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeColor, badgeFill, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Input, SoloGame, SoundTable } from "../../types";

// ------------------------------------------------------------------ layout (logical px)
const C = 9; // columns
const MIN_ROWS = 5;
const MAX_ROWS = 10;
const TOP = 70; // HUD height
const GX = 90; // grid left (the beds strip is left of it)
const GY = 76;
const CW = 100; // column width
const GH = 788; // grid height
const CARD_Y = 874;
const CARD_H = 118;
const CARD_W = 232;
const CARD_X0 = 14;
const CARD_STEP = 245;

// ------------------------------------------------------------------ rules
const BEDS = 5;
const START_EN = 150;
const DEMO_START_EN = 300;
const REGEN = 7; // energy per second for everybody
const DEMO_REGEN = 16;
const MAX_EN = 500;
const FIRST_MS = 10000; // grace before wave 1
const DEMO_FIRST_MS = 6000;
const PEA_SPEED = 6; // columns per second
const PEA_DMG = 24;
const FIRE_MS = 1400;
const GLOW_MS = 7000;
const GLOW_FIRST_MS = 4000;
const GLOW_GIVE = 25;
const ARM_MS = 5000;
const MINE_DMG = 900;
const MINE_REACH = 1.0; // columns either side of the mine's center
const SURFACE_X = 5; // burrowers pop up here
const MAX_PESTS = 160;
const MAX_PEAS = 220;
const ANNOUNCE_MS = 2500;

// Defenders: shooter, generator, wall, mine.
export const DEFS = [
    { name: "POPPER", cost: 100, hp: 300, cd: 4000 },
    { name: "GLOWBUD", cost: 50, hp: 300, cd: 4000 },
    { name: "BRAMBLE", cost: 50, hp: 2400, cd: 15000 },
    { name: "PUFFBALL", cost: 25, hp: 300, cd: 20000 },
] as const;

// Pests: beetle, ant (fast), snail (tough), grub (burrows), big beetle (final wave).
export const PESTS = [
    { hp: 100, sp: 0.3, chew: 60 },
    { hp: 60, sp: 0.55, chew: 40 },
    { hp: 260, sp: 0.22, chew: 50 },
    { hp: 100, sp: 0.38, chew: 60 },
    { hp: 1200, sp: 0.26, chew: 300 },
] as const;
const PNAMES = ["BEETLES!", "ANTS!", "SNAILS!", "GRUBS!", "BIG BEETLE!"];

// Each wave: [pest type, base count].
export const WAVES: [number, number][][] = [
    [[0, 4]],
    [[0, 6], [1, 3]],
    [[0, 5], [2, 3]],
    [[1, 8], [0, 4]],
    [[3, 5], [0, 6]],
    [[2, 5], [1, 6], [0, 4]],
    [[3, 6], [2, 4], [0, 8]],
    [[4, 1], [0, 10], [1, 6], [2, 4], [3, 4]],
];

const CELL_CODES = "ABCDEFGHIJKLMNOP"; // type * 4 + state
const OWN_CODES = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_"; // roster index; "~" = nobody

// ------------------------------------------------------------------ state
interface GP {
    id: string;
    av: Avatar;
    cur: number; // cursor cell
    sel: number; // selected defender type
    en: number;
    cd: number[]; // per type ms
    dmg: number;
    kills: number;
    plants: number;
    skipAct: boolean;
}

interface Def {
    t: number;
    owner: string;
    hp: number;
    max: number;
    timer: number; // fire / produce / arm countdown ms
}

interface Pest {
    t: number;
    row: number;
    x: number; // in columns; 0 = left edge of the grid
    hp: number;
    max: number;
    eat: boolean;
    under: boolean;
}

interface Pea {
    row: number;
    x: number;
    owner: string;
}

interface Burst {
    x: number;
    row: number;
    k: number; // 0 pest pop, 1 mine boom, 2 energy, 3 bed eaten, 4 surface, 5 plant
    t: number;
}

export interface GardenState {
    rng: Rng;
    demo: boolean;
    R: number;
    grid: (Def | null)[];
    ps: GP[];
    all: Map<string, GP>; // everyone ever in the round (rejoin keeps stats)
    pests: Pest[];
    peas: Pea[];
    bursts: Burst[];
    queue: { t: number; row: number; at: number }[];
    wave: number; // waves started
    waveT: number;
    nextIn: number; // ms until the next wave
    gap: number;
    hpScale: number;
    cntScale: number;
    beds: number;
    bedAt: number;
    ph: 1 | 2;
    won: boolean;
    time: number;
    ver: number;
    popped: boolean; // a pop sound already this tick
    fx: { p?: string; s: string }[];
}

export interface GardenStatic {
    n: [string, Badge][];
}

export interface GardenView {
    R: number; // rows
    w: number; // wave (1-based, 0 before wave 1)
    W: number; // waves in the round (0 in practice: endless)
    big: number; // the current wave is the final one
    an: number; // wave announcement age tenths (-1 none)
    at: number; // headline pest type of the announced wave
    nw: number; // seconds to next wave (-1 none)
    bd: number; // beds left
    bh: number; // bed-eaten flash age tenths (-1 none)
    ph: number; // 1 playing, 2 ended
    won: number;
    cap: number; // cells each player may hold
    g: string; // 2 chars per cell: [type/state code or "."][owner code or "."]
    P: number[][]; // per roster entry: [cursor cell, sel, energy, cooldowns (4 digits 0..9), score, cells held]
    e: number[]; // flat pests [x*100, row, type*4 + eating + under*2, hp 0..10]
    b: number[]; // flat peas [x*100, row]
    x: number[]; // flat bursts [x*100, row, kind, age tenths]
    staticData?: GardenStatic;
    fx?: unknown;
}

const sounds: SoundTable = {
    plant: [
        { f: 330, to: 520, d: 0.08, w: "triangle", v: 0.15 },
        { f: 660, d: 0.06, w: "triangle", v: 0.1, at: 0.08 },
    ],
    nope: [{ f: 140, d: 0.12, w: "square", v: 0.1 }],
    pick: [{ f: 700, d: 0.04, w: "triangle", v: 0.08 }],
    move: [{ f: 420, d: 0.025, w: "triangle", v: 0.05 }],
    glow: [
        { f: 990, d: 0.05, w: "sine", v: 0.1 },
        { f: 1480, d: 0.08, w: "sine", v: 0.08, at: 0.05 },
    ],
    pop: [{ f: 520, to: 180, d: 0.09, noise: true, v: 0.13 }],
    chomp: [
        { f: 180, to: 90, d: 0.08, w: "sawtooth", v: 0.13 },
        { f: 160, to: 80, d: 0.08, w: "sawtooth", v: 0.1, at: 0.1 },
    ],
    boom: [
        { f: 300, to: 40, d: 0.5, noise: true, v: 0.35 },
        { f: 120, to: 50, d: 0.3, w: "sine", v: 0.3 },
    ],
    bed: [
        { f: 260, d: 0.12, w: "sawtooth", v: 0.2 },
        { f: 180, d: 0.25, w: "sawtooth", v: 0.2, at: 0.12 },
    ],
    wave: [
        { f: 440, d: 0.1, w: "square", v: 0.13 },
        { f: 554, d: 0.1, w: "square", v: 0.13, at: 0.14 },
        { f: 659, d: 0.22, w: "square", v: 0.13, at: 0.28 },
    ],
    big: [
        { f: 110, d: 0.3, w: "sawtooth", v: 0.25 },
        { f: 98, d: 0.3, w: "sawtooth", v: 0.25, at: 0.35 },
        { f: 82, d: 0.6, w: "sawtooth", v: 0.25, at: 0.7 },
    ],
    win: [
        { f: 523, d: 0.12, w: "triangle" },
        { f: 659, d: 0.12, w: "triangle", at: 0.12 },
        { f: 784, d: 0.12, w: "triangle", at: 0.24 },
        { f: 1047, d: 0.5, w: "triangle", at: 0.36 },
    ],
    lose: [{ f: 320, to: 60, d: 1.1, w: "sawtooth", v: 0.28 }],
};

// ------------------------------------------------------------------ helpers
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);

function rowsFor(n: number) {
    return clamp(MIN_ROWS + Math.floor((Math.max(1, n) - 1) / 3), MIN_ROWS, MAX_ROWS);
}

function capFor(s: GardenState) {
    return clamp(Math.floor((s.R * C * 0.85) / Math.max(1, s.ps.length)), 3, 30);
}

function rescale(s: GardenState) {
    const n = Math.max(1, s.ps.length);
    // Pest count follows the players but is capped by the cells there are to defend with.
    s.cntScale = Math.min(1 + 0.15 * (n - 1), (rowsFor(n) / MIN_ROWS) * 1.1);
    s.hpScale = s.demo ? 0.6 : 1 + Math.min(0.25, 0.01 * n);
    s.gap = Math.max(11000, 14000 - n * 100);
}

function growRows(s: GardenState) {
    const want = rowsFor(s.ps.length);
    if (want <= s.R) return;
    s.R = want;
    while (s.grid.length < s.R * C) s.grid.push(null);
}

function newPlayer(p: ArenaPlayer, s: GardenState, i: number): GP {
    // Spread starting cursors over the rows, a little in from the left.
    const row = i % s.R;
    return {
        id: p.id,
        av: p.av,
        cur: row * C + 1 + (Math.floor(i / s.R) % 3),
        sel: 0,
        en: s.demo ? DEMO_START_EN : START_EN,
        cd: [0, 0, 0, 0],
        dmg: 0,
        kills: 0,
        plants: 0,
        skipAct: false,
    };
}

function held(s: GardenState, id: string) {
    let n = 0;
    for (const d of s.grid) if (d && d.owner === id) n++;
    return n;
}

function plant(s: GardenState, p: GP) {
    if (s.ph !== 1) return;
    const cell = p.cur;
    const t = p.sel;
    const D = DEFS[t];
    if (!D || cell < 0 || cell >= s.R * C) return;
    const old = s.grid[cell];
    const nope = () => s.fx.push({ p: p.id, s: "nope" });
    if (old && (old.owner !== p.id || old.t === t)) return nope();
    if (!old && held(s, p.id) >= capFor(s)) return nope();
    if (p.en < D.cost || (p.cd[t] ?? 0) > 0) return nope();
    p.en -= D.cost;
    p.cd[t] = D.cd;
    p.plants++;
    s.grid[cell] = {
        t,
        owner: p.id,
        hp: D.hp,
        max: D.hp,
        timer: t === 1 ? GLOW_FIRST_MS : t === 3 ? (s.demo ? ARM_MS / 2 : ARM_MS) : 300,
    };
    s.bursts.push({ x: (cell % C) + 0.5, row: Math.floor(cell / C), k: 5, t: s.time });
    s.fx.push({ p: p.id, s: "plant" });
}

function damage(s: GardenState, e: Pest, amt: number, owner: string) {
    if (e.hp <= 0) return;
    const d = Math.min(e.hp, amt);
    e.hp -= d;
    const by = s.all.get(owner);
    if (by) by.dmg += d;
    if (e.hp <= 0) {
        if (by) by.kills++;
        s.bursts.push({ x: e.x, row: e.row, k: 0, t: s.time });
        if (!s.popped) {
            s.popped = true;
            s.fx.push({ s: "pop" });
        }
    }
}

function waveDef(s: GardenState) {
    return WAVES[(s.wave - 1) % WAVES.length] ?? WAVES[0]!;
}

function isFinal(s: GardenState) {
    return !s.demo && s.wave >= WAVES.length;
}

function nextWave(s: GardenState) {
    if (isFinal(s)) return;
    s.wave++;
    s.waveT = 0;
    s.nextIn = s.gap;
    const def = waveDef(s);
    const list: number[] = [];
    let bigs = 0;
    for (const [t, n] of def) {
        if (t === 4) bigs += n;
        else for (let i = 0, k = Math.max(1, Math.round(n * s.cntScale)); i < k; i++) list.push(t);
    }
    s.rng.shuffle(list);
    s.queue = [];
    let at = 1500;
    const gap = Math.min(1800, 11000 / Math.max(1, list.length));
    // Big pests come first in the middle rows; more of them with many rows.
    const nb = bigs * (s.R >= 8 ? 2 : 1);
    for (let i = 0; i < nb; i++) s.queue.push({ t: 4, row: Math.floor(((i + 0.5) * s.R) / nb), at: at + i * 900 });
    for (const t of list) {
        s.queue.push({ t, row: s.rng.int(s.R), at });
        at += gap;
    }
    s.queue.sort((a, b) => a.at - b.at);
    s.fx.push({ s: isFinal(s) ? "big" : "wave" });
}

// ------------------------------------------------------------------ view diff
type Diff = Record<string, unknown> & { pd?: [number, number[]][] };

function same(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
}

function gardenDiff(prev: GardenView, next: GardenView): Diff | null {
    const pk = Object.keys(prev);
    const nk = Object.keys(next);
    if (pk.length !== nk.length || nk.some((k) => !(k in prev))) return null;
    const d: Diff = {};
    for (const k of nk) {
        const a = (prev as any)[k];
        const b = (next as any)[k];
        if (k === "P" && Array.isArray(a) && a.length === b.length) {
            const pd: [number, number[]][] = [];
            for (let i = 0; i < b.length; i++) if (!same(a[i], b[i])) pd.push([i, b[i]]);
            if (pd.length) d.pd = pd;
            continue;
        }
        if (!same(a, b)) d[k] = b;
    }
    return d;
}

function gardenPatch(prev: GardenView, d: Diff): GardenView {
    const { pd, ...rest } = d;
    const out = { ...prev, ...rest } as GardenView;
    if (pd) {
        const P = prev.P.slice();
        for (const [i, row] of pd) P[i] = row;
        out.P = P;
    }
    return out;
}

// ------------------------------------------------------------------ game
export const gardenArena: ArenaGame<GardenState, GardenView> = {
    id: "garden",
    label: "Co-op garden lane defense",
    kind: "arena",
    badge: "CO-OP",
    timeLimitSec: 180,
    help: "Tap a card, then tap a cell to plant · Keys: arrows move, Space plants, Shift changes card",
    sounds,

    init(seed, players, demo) {
        const R = rowsFor(players.length);
        const s: GardenState = {
            rng: new Rng(seed),
            demo,
            R,
            grid: new Array(R * C).fill(null),
            ps: [],
            all: new Map(),
            pests: [],
            peas: [],
            bursts: [],
            queue: [],
            wave: 0,
            waveT: 0,
            nextIn: demo ? DEMO_FIRST_MS : FIRST_MS,
            gap: 19000,
            hpScale: 1,
            cntScale: 1,
            beds: BEDS,
            bedAt: -1e9,
            ph: 1,
            won: false,
            time: 0,
            ver: 1,
            popped: false,
            fx: [],
        };
        players.forEach((pl, i) => {
            if (s.all.has(pl.id)) return;
            const p = newPlayer(pl, s, i);
            s.ps.push(p);
            s.all.set(p.id, p);
        });
        rescale(s);
        return s;
    },

    join(s, pl) {
        const cur = s.ps.find((p) => p.id === pl.id);
        if (cur) {
            cur.av = pl.av;
            s.ver++;
            return;
        }
        const old = s.all.get(pl.id);
        const p = old ?? newPlayer(pl, s, s.ps.length);
        p.av = pl.av;
        p.skipAct = false;
        s.ps.push(p);
        s.all.set(p.id, p);
        growRows(s);
        rescale(s);
        s.ver++;
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        s.ps.splice(i, 1); // their plants stay in the garden; `all` keeps their stats
        rescale(s);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p || s.ph !== 1 || !ev || typeof ev !== "object") return;
        switch (ev.k) {
            case "dir": {
                const r = Math.floor(p.cur / C);
                const c = p.cur % C;
                const [dc, dr] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[ev.d] ?? [0, 0];
                const nr = clamp(r + dr!, 0, s.R - 1);
                const nc = clamp(c + dc!, 0, C - 1);
                if (nr * C + nc !== p.cur) {
                    p.cur = nr * C + nc;
                    s.fx.push({ p: p.id, s: "move" });
                }
                break;
            }
            case "tap": {
                p.skipAct = true; // a tap is always followed by an act
                const x = num(ev.x, -1);
                const y = num(ev.y, -1);
                if (y >= CARD_Y - 6) {
                    const k = Math.floor((x - CARD_X0 + 6) / CARD_STEP);
                    if (k >= 0 && k < DEFS.length) {
                        p.sel = k;
                        s.fx.push({ p: p.id, s: "pick" });
                    }
                } else if (y >= GY && y < GY + GH && x >= GX && x < GX + C * CW) {
                    const r = clamp(Math.floor(((y - GY) * s.R) / GH), 0, s.R - 1);
                    const c = clamp(Math.floor((x - GX) / CW), 0, C - 1);
                    p.cur = r * C + c;
                    plant(s, p);
                }
                break;
            }
            case "act":
                if (p.skipAct) {
                    p.skipAct = false;
                    break;
                }
                plant(s, p);
                break;
            case "act2":
                p.sel = (p.sel + 1) % DEFS.length;
                s.fx.push({ p: p.id, s: "pick" });
                break;
        }
    },

    step(s, dt) {
        dt = clamp(num(dt), 0, 200);
        s.time += dt;
        s.popped = false;
        s.bursts = s.bursts.filter((b) => s.time - b.t < 800);
        if (s.ph === 2) return;
        const sec = dt / 1000;
        const regen = s.demo ? DEMO_REGEN : REGEN;
        for (const p of s.ps) {
            p.en = Math.min(MAX_EN, p.en + regen * sec);
            for (let i = 0; i < p.cd.length; i++) p.cd[i] = Math.max(0, p.cd[i]! - dt);
        }

        // Waves
        s.waveT += dt;
        s.nextIn -= dt;
        while (s.queue.length && s.queue[0]!.at <= s.waveT && s.pests.length < MAX_PESTS) {
            const q = s.queue.shift()!;
            const T = PESTS[q.t]!;
            const loops = s.wave > 0 ? Math.floor((s.wave - 1) / WAVES.length) : 0;
            const hp = Math.round(T.hp * s.hpScale * (q.t === 4 ? Math.sqrt(s.cntScale) : 1) * (1 + 0.04 * ((s.wave - 1) % WAVES.length)) * (1 + 0.3 * loops));
            s.pests.push({ t: q.t, row: Math.min(q.row, s.R - 1), x: 9.3 + s.rng.next() * 0.3, hp, max: hp, eat: false, under: q.t === 3 });
        }
        if (!s.queue.length && !s.pests.length && s.wave > 0) s.nextIn = Math.min(s.nextIn, 3000);
        if (s.nextIn <= 0 && !isFinal(s)) nextWave(s);

        // Rows of live surface pests, for targeting.
        const lane: Pest[][] = Array.from({ length: s.R }, () => []);
        for (const e of s.pests) lane[e.row]?.push(e);

        // Defenders
        for (let i = 0; i < s.grid.length; i++) {
            const d = s.grid[i];
            if (!d) continue;
            const row = Math.floor(i / C);
            const col = i % C;
            d.timer -= dt;
            if (d.t === 0) {
                if (d.timer <= 0 && s.peas.length < MAX_PEAS) {
                    const ahead = lane[row]!.some((e) => !e.under && e.hp > 0 && e.x >= col + 0.3 && e.x < 9.3);
                    if (ahead) {
                        s.peas.push({ row, x: col + 0.75, owner: d.owner });
                        d.timer = FIRE_MS;
                    }
                }
            } else if (d.t === 1) {
                if (d.timer <= 0) {
                    d.timer = GLOW_MS;
                    const o = s.ps.find((q) => q.id === d.owner);
                    if (o) {
                        o.en = Math.min(MAX_EN, o.en + GLOW_GIVE);
                        s.fx.push({ p: o.id, s: "glow" });
                    }
                    s.bursts.push({ x: col + 0.5, row, k: 2, t: s.time });
                }
            } else if (d.t === 3 && d.timer <= 0) {
                const cx = col + 0.5;
                if (lane[row]!.some((e) => e.hp > 0 && Math.abs(e.x - cx) < 0.7)) {
                    for (const e of lane[row]!) if (Math.abs(e.x - cx) <= MINE_REACH + 0.3) damage(s, e, MINE_DMG, d.owner);
                    s.grid[i] = null;
                    s.bursts.push({ x: cx, row, k: 1, t: s.time });
                    s.fx.push({ s: "boom" });
                }
            }
        }

        // Pests walk or chew
        let chomped = false;
        for (const e of s.pests) {
            if (e.hp <= 0) continue;
            const T = PESTS[e.t]!;
            e.eat = false;
            if (!e.under) {
                const c = Math.floor(e.x - 0.5);
                const ci = e.row * C + c;
                const d = c >= 0 && c < C ? s.grid[ci] : null;
                if (d && e.x - c <= 1.15) {
                    e.eat = true;
                    d.hp -= T.chew * sec;
                    if (d.hp <= 0) {
                        s.grid[ci] = null;
                        chomped = true;
                    }
                    continue;
                }
            }
            e.x -= T.sp * sec;
            if (e.under && e.x < SURFACE_X) {
                e.under = false;
                s.bursts.push({ x: e.x, row: e.row, k: 4, t: s.time });
            }
            if (e.x < -0.3) {
                e.hp = 0;
                s.beds--;
                s.bedAt = s.time;
                s.bursts.push({ x: 0, row: e.row, k: 3, t: s.time });
                s.fx.push({ s: "bed" });
            }
        }
        if (chomped) s.fx.push({ s: "chomp" });

        // Peas fly
        for (const pe of s.peas) {
            pe.x += PEA_SPEED * sec;
            for (const e of lane[pe.row] ?? []) {
                if (e.hp <= 0 || e.under) continue;
                if (pe.x >= e.x - 0.3 && pe.x <= e.x + 0.45) {
                    damage(s, e, PEA_DMG, pe.owner);
                    pe.x = 99;
                    break;
                }
            }
        }
        s.peas = s.peas.filter((pe) => pe.x < 9.6 && pe.row < s.R);
        s.pests = s.pests.filter((e) => e.hp > 0);

        // Ending
        if (s.beds <= 0) {
            s.fx.push({ s: "lose" });
            if (s.demo) {
                s.beds = BEDS;
            } else {
                s.beds = 0;
                s.ph = 2;
                s.won = false;
            }
        } else if (isFinal(s) && !s.queue.length && !s.pests.length) {
            s.ph = 2;
            s.won = true;
            s.fx.push({ s: "win" });
        }
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        const bonus = s.won ? 300 + 40 * s.beds : 0;
        for (const p of s.ps) out[p.id] = Math.round(p.dmg / 4) + 25 * p.kills + 5 * p.plants + bonus;
        return out;
    },

    alive: () => true,
    over: (s) => !s.demo && s.ph === 2,

    diff: gardenDiff,
    patch: (prev, d) => gardenPatch(prev, d as Diff),

    view(s) {
        const idx = new Map<string, number>();
        s.ps.forEach((p, i) => idx.set(p.id, i));
        let g = "";
        for (let i = 0; i < s.R * C; i++) {
            const d = s.grid[i];
            if (!d) {
                g += "..";
                continue;
            }
            const st = d.t === 3 ? (d.timer <= 0 ? 1 : 0) : clamp(Math.floor((1 - d.hp / d.max) * 4), 0, 3);
            const o = idx.get(d.owner);
            g += CELL_CODES[d.t * 4 + st]! + (o === undefined ? "~" : (OWN_CODES[o] ?? "~"));
        }
        const counts = new Map<string, number>();
        for (const d of s.grid) if (d) counts.set(d.owner, (counts.get(d.owner) ?? 0) + 1);
        const sc = gardenArena.scores(s);
        const P = s.ps.map((p) => {
            let cd = 0;
            for (let t = 0; t < DEFS.length; t++) cd = cd * 10 + clamp(Math.ceil(((p.cd[t] ?? 0) / DEFS[t]!.cd) * 9), 0, 9);
            return [p.cur, p.sel, Math.floor(p.en), cd, sc[p.id] ?? 0, counts.get(p.id) ?? 0];
        });
        const e: number[] = [];
        for (const en of s.pests) {
            e.push(
                clamp(Math.round(en.x * 100), -50, 990),
                en.row,
                en.t * 4 + (en.eat ? 1 : 0) + (en.under ? 2 : 0),
                clamp(Math.ceil((en.hp / en.max) * 10), 0, 10),
            );
        }
        const b: number[] = [];
        for (const pe of s.peas) b.push(Math.round(pe.x * 100), pe.row);
        const x: number[] = [];
        for (const k of s.bursts) x.push(Math.round(k.x * 100), k.row, k.k, Math.floor((s.time - k.t) / 100));
        const def = s.wave ? waveDef(s) : [];
        const head = def.reduce((m, gr) => (gr[0] === 4 ? 4 : m < 0 ? gr[0] : m), -1);
        return {
            R: s.R,
            w: s.wave ? ((s.wave - 1) % WAVES.length) + 1 : 0,
            W: s.demo ? 0 : WAVES.length,
            big: isFinal(s) ? 1 : 0,
            an: s.wave && s.waveT < ANNOUNCE_MS ? Math.floor(s.waveT / 100) : -1,
            at: Math.max(0, head),
            nw: isFinal(s) || s.ph === 2 ? -1 : Math.max(0, Math.ceil(s.nextIn / 1000)),
            bd: clamp(s.beds, 0, BEDS),
            bh: s.time - s.bedAt < 700 ? Math.floor((s.time - s.bedAt) / 100) : -1,
            ph: s.ph,
            won: s.won ? 1 : 0,
            cap: capFor(s),
            g,
            P,
            e,
            b,
            x,
            static: { ver: s.ver, data: { n: s.ps.map((p) => [p.id, toBadge(p.av)]) } as GardenStatic },
        };
    },

    preview() {
        const badges: Badge[] = [
            [3, 10, 1],
            [0, 2, 2],
            [5, 10, 3],
            [8, 11, 4],
            [1, 6, 5],
            [9, 10, 6],
        ];
        const s = gardenArena.init(
            4242,
            badges.map(([bg, fg, pat], i) => ({ id: `p${i}`, name: "", color: AVATAR_COLORS[bg]!, av: { bg, fg, pat } })),
            false,
        );
        const put = (r: number, c: number, t: number, o: number, hurt = 0) => {
            const D = DEFS[t]!;
            s.grid[r * C + c] = { t, owner: `p${o}`, hp: D.hp * (1 - hurt), max: D.hp, timer: 9999 };
        };
        for (let r = 0; r < s.R; r++) {
            put(r, 0, 1, r % 6);
            put(r, 1, 0, (r + 1) % 6);
            if (r % 2 === 0) put(r, 2, 0, (r + 2) % 6);
            if (r !== 2) put(r, 4, 2, (r + 3) % 6, r === 1 ? 0.6 : 0);
        }
        put(2, 5, 3, 4);
        s.grid[2 * C + 5]!.timer = 0;
        put(3, 3, 3, 5);
        s.ps.forEach((p, i) => {
            p.cur = (i % s.R) * C + 3 + (i % 3);
            p.sel = i % 4;
            p.en = 80 + i * 45;
            p.plants = 3 + i;
            p.dmg = 400 + i * 130;
            p.kills = 2 + i;
        });
        s.ps[0]!.cd[2] = 9000;
        s.wave = 5;
        s.waveT = 9000;
        s.nextIn = 8400;
        s.beds = 4;
        const pest = (t: number, row: number, x: number, hp = 1, eat = false, under = false) =>
            s.pests.push({ t, row, x, hp: PESTS[t]!.hp * hp, max: PESTS[t]!.hp, eat, under });
        pest(0, 0, 5.2, 0.7);
        pest(0, 0, 7.8);
        pest(2, 1, 5.15, 0.5, true);
        pest(1, 2, 6.6);
        pest(3, 2, 8.1, 1, false, true);
        pest(0, 3, 4.4, 0.4);
        pest(3, 4, 2.2, 0.8);
        pest(0, 4, 8.6);
        for (const [r, x] of [[0, 3.1], [0, 4.4], [1, 2.6], [3, 2.0], [3, 3.5], [4, 2.8]] as const) s.peas.push({ row: r, x, owner: "p0" });
        s.bursts.push({ x: 0.5, row: 3, k: 2, t: s.time - 200 });
        s.bursts.push({ x: 6.2, row: 2, k: 0, t: s.time - 150 });
        const v = gardenArena.view(s);
        const { static: st, ...rest } = v;
        return { ...rest, staticData: st!.data as GardenStatic };
    },

    render(ctx, v, { t, me, tile }) {
        const R = clamp(Math.floor(num(v?.R, MIN_ROWS)), 1, MAX_ROWS);
        const CH = GH / R;
        const names = v.staticData?.n ?? [];
        const P = Array.isArray(v.P) ? v.P : [];
        const meIdx = me === null ? -1 : names.findIndex((n) => n[0] === me);
        const mine = meIdx >= 0 ? P[meIdx] : undefined;
        const myBadge = meIdx >= 0 ? names[meIdx]?.[1] : undefined;
        const myCol = badgeColor(myBadge);
        const g = typeof v.g === "string" ? v.g : "";
        const px = (x: number) => GX + clamp(x, -1, 10) * CW;
        const py = (r: number) => GY + (clamp(r, 0, R - 1) + 0.5) * CH;
        const sz = Math.min(CW, CH);
        const bh = num(v.bh, -1);

        clear(ctx, "#1d140c");
        // Lanes: alternating lawn stripes with a checker of cells.
        for (let r = 0; r < R; r++) {
            for (let c = 0; c < C; c++) {
                ctx.fillStyle = (r + c) % 2 ? (r % 2 ? "#3f8a35" : "#46963a") : r % 2 ? "#4a9c3e" : "#52a844";
                ctx.fillRect(GX + c * CW, GY + r * CH, CW, CH);
            }
        }
        if (!tile) {
            ctx.fillStyle = "rgba(255,255,220,0.05)";
            for (let r = 0; r < R; r++) for (let k = 0; k < 6; k++) ctx.fillRect(GX + ((k * 157 + r * 61) % 880), GY + r * CH + ((k * 37) % Math.max(1, CH - 6)), 4, 6);
        }
        // Fence on the right where pests come in.
        ctx.fillStyle = "#6b4a2b";
        ctx.fillRect(GX + C * CW, GY, 10, GH);

        // Garden beds strip on the left: 5 beds; eaten ones are bare soil.
        const bedH = GH / BEDS;
        const beds = clamp(Math.floor(num(v.bd)), 0, BEDS);
        for (let i = 0; i < BEDS; i++) {
            const y = GY + i * bedH;
            const alive = i >= BEDS - beds;
            ctx.fillStyle = alive ? "#5a3a1f" : "#3a2616";
            ctx.fillRect(4, y + 4, GX - 10, bedH - 8);
            if (alive) {
                for (let k = 0; k < 3; k++) {
                    const cx = 22 + (k % 2) * 34;
                    const cy = y + 26 + k * ((bedH - 46) / 2);
                    circle(ctx, cx, cy, 14, "#8fdc5a");
                    circle(ctx, cx, cy, 8, "#c6f58a");
                    if (!tile) circle(ctx, cx + 4, cy - 4, 3, "#ffffff");
                }
            } else {
                ctx.fillStyle = "#24170d";
                for (let k = 0; k < 3; k++) circle(ctx, 28 + (k % 2) * 24, y + 30 + k * 40, 7, "#24170d");
            }
        }
        if (bh >= 0 && !tile) {
            ctx.fillStyle = `rgba(255,60,40,${0.35 * (1 - bh / 7)})`;
            ctx.fillRect(0, GY, GX, GH);
        }

        // Defenders
        const n = Math.min(g.length >> 1, R * C);
        for (let i = 0; i < n; i++) {
            const code = CELL_CODES.indexOf(g[i * 2]!);
            if (code < 0) continue;
            const r = Math.floor(i / C);
            const c = i % C;
            const ty = code >> 2;
            const st = code & 3;
            const o = OWN_CODES.indexOf(g[i * 2 + 1]!);
            const badge = o >= 0 ? names[o]?.[1] : undefined;
            const x = GX + (c + 0.5) * CW;
            const y = GY + (r + 0.5) * CH;
            // Owner's badge base
            const br = sz * 0.36;
            ctx.save();
            ctx.translate(x, y + sz * 0.28);
            ctx.scale(1, 0.38);
            ctx.beginPath();
            ctx.arc(0, 0, br, 0, Math.PI * 2);
            ctx.fillStyle = badge ? (tile ? badgeColor(badge) : badgeFill(ctx, badge, 14, 0, 0)) : "#6d6255";
            ctx.fill();
            ctx.lineWidth = 4;
            ctx.strokeStyle = badge ? badgeAccent(badge) : "#3b332b";
            ctx.stroke();
            ctx.restore();
            drawDefender(ctx, ty, st, x, y, sz, t + i * 97, tile);
            if (o >= 0 && o === meIdx && !tile) {
                circle(ctx, x + sz * 0.36, y - sz * 0.36, 5, "#fff");
            }
        }

        // Pests
        const e = Array.isArray(v.e) ? v.e : [];
        for (let i = 0; i + 3 < e.length && i < 4 * 400; i += 4) {
            const x = px(num(e[i]) / 100);
            const y = py(num(e[i + 1]));
            const f = num(e[i + 2]);
            const ty = clamp(f >> 2, 0, 4);
            const hp = clamp(num(e[i + 3]), 0, 10);
            drawPest(ctx, ty, (f & 1) === 1, (f & 2) === 2, x, y, sz, t + i * 53, tile);
            if (hp < 10 && !(f & 2)) {
                const w = ty === 4 ? sz * 0.9 : sz * 0.5;
                const yy = y - (ty === 4 ? sz * 0.55 : sz * 0.36);
                ctx.fillStyle = "#300";
                ctx.fillRect(x - w / 2, yy, w, 5);
                ctx.fillStyle = hp > 5 ? "#7f7" : hp > 2 ? "#fd3" : "#f43";
                ctx.fillRect(x - w / 2, yy, (w * hp) / 10, 5);
            }
        }

        // Peas
        const b = Array.isArray(v.b) ? v.b : [];
        const pr = Math.max(6, sz * 0.09);
        for (let i = 0; i + 1 < b.length && i < 2 * 400; i += 2) {
            const x = px(num(b[i]) / 100);
            const y = py(num(b[i + 1])) - sz * 0.12;
            if (!tile) circle(ctx, x, y, pr * 1.8, "rgba(255,200,90,0.25)");
            circle(ctx, x, y, pr, "#ffb43d");
            if (!tile) circle(ctx, x - pr * 0.3, y - pr * 0.3, pr * 0.35, "#fff1c8");
        }

        // Bursts
        const bx = Array.isArray(v.x) ? v.x : [];
        for (let i = 0; i + 3 < bx.length && i < 4 * 200; i += 4) {
            const x = px(num(bx[i]) / 100);
            const y = py(num(bx[i + 1]));
            const k = num(bx[i + 2]);
            const age = clamp(num(bx[i + 3]) / 8, 0, 1);
            if (k === 0) {
                ctx.strokeStyle = `rgba(255,240,170,${1 - age})`;
                ctx.lineWidth = 5;
                ctx.beginPath();
                ctx.arc(x, y, sz * (0.15 + age * 0.4), 0, Math.PI * 2);
                ctx.stroke();
                if (!tile) {
                    for (let q = 0; q < 6; q++) {
                        const a = (q / 6) * Math.PI * 2;
                        circle(ctx, x + Math.cos(a) * sz * 0.45 * age, y + Math.sin(a) * sz * 0.45 * age, 4 * (1 - age) + 1, "#ffe48a");
                    }
                }
            } else if (k === 1) {
                const rr = CW * (0.4 + age * 1.1);
                ctx.globalAlpha = 1 - age;
                circle(ctx, x, y, rr, "#ffb43d");
                circle(ctx, x, y, rr * 0.65, "#fff1a8");
                ctx.globalAlpha = 1;
            } else if (k === 2) {
                ctx.globalAlpha = 1 - age;
                circle(ctx, x, y - sz * 0.3 - age * sz * 0.4, sz * 0.13, "#ffe14d");
                text(ctx, `+${GLOW_GIVE}`, x, y - sz * 0.62 - age * sz * 0.4, tile ? 24 : 18, "#fff7a0");
                ctx.globalAlpha = 1;
            } else if (k === 3) {
                ctx.strokeStyle = `rgba(255,80,60,${1 - age})`;
                ctx.lineWidth = 8;
                ctx.beginPath();
                ctx.arc(GX - 10, y, 30 + age * 60, 0, Math.PI * 2);
                ctx.stroke();
            } else if (k === 4 || k === 5) {
                ctx.fillStyle = k === 4 ? `rgba(120,80,40,${1 - age})` : `rgba(220,255,200,${0.8 * (1 - age)})`;
                for (let q = 0; q < 5; q++) {
                    const a = Math.PI + (q / 4) * Math.PI;
                    ctx.fillRect(x + Math.cos(a) * sz * 0.4 * (0.3 + age) - 4, y + sz * 0.2 + Math.sin(a) * sz * 0.35 * (0.3 + age) - 4, 8, 8);
                }
            }
        }

        // Cursors: everyone else's as corner brackets, mine as a bright pulsing frame.
        for (let i = 0; i < P.length && i < 64; i++) {
            const row = P[i];
            if (!row || i === meIdx) continue;
            const cell = clamp(Math.floor(num(row[0])), 0, R * C - 1);
            const x0 = GX + (cell % C) * CW;
            const y0 = GY + Math.floor(cell / C) * CH;
            ctx.strokeStyle = badgeColor(names[i]?.[1]);
            ctx.lineWidth = tile ? 5 : 3;
            const k = Math.min(22, CH * 0.3);
            ctx.beginPath();
            for (const [cx, cy, sx, sy] of [[x0 + 5, y0 + 5, 1, 1], [x0 + CW - 5, y0 + 5, -1, 1], [x0 + 5, y0 + CH - 5, 1, -1], [x0 + CW - 5, y0 + CH - 5, -1, -1]] as const) {
                ctx.moveTo(cx + sx * k, cy);
                ctx.lineTo(cx, cy);
                ctx.lineTo(cx, cy + sy * k);
            }
            ctx.stroke();
        }
        if (mine) {
            const cell = clamp(Math.floor(num(mine[0])), 0, R * C - 1);
            const sel = clamp(Math.floor(num(mine[1])), 0, DEFS.length - 1);
            const x0 = GX + (cell % C) * CW;
            const y0 = GY + Math.floor(cell / C) * CH;
            if (g[cell * 2] === "." || g[cell * 2] === undefined) {
                ctx.globalAlpha = 0.4;
                drawDefender(ctx, sel, 0, x0 + CW / 2, y0 + CH / 2, sz, t, true);
                ctx.globalAlpha = 1;
            }
            const pulse = tile ? 0 : Math.sin(t / 140) * 2;
            ctx.strokeStyle = "#000";
            ctx.lineWidth = 9;
            ctx.strokeRect(x0 + 3 - pulse, y0 + 3 - pulse, CW - 6 + pulse * 2, CH - 6 + pulse * 2);
            ctx.strokeStyle = myCol;
            ctx.lineWidth = 5;
            ctx.strokeRect(x0 + 3 - pulse, y0 + 3 - pulse, CW - 6 + pulse * 2, CH - 6 + pulse * 2);
        }

        // Cards
        ctx.fillStyle = "#140e08";
        ctx.fillRect(0, CARD_Y - 8, 1000, 1000 - CARD_Y + 8);
        const en = mine ? Math.max(0, num(mine[2])) : 0;
        const cdCode = mine ? clamp(Math.floor(num(mine[3])), 0, 9999) : 0;
        const full = mine ? num(mine[5]) >= num(v.cap, 3) : false;
        for (let k = 0; k < DEFS.length; k++) {
            const D = DEFS[k]!;
            const x = CARD_X0 + k * CARD_STEP;
            const sel = mine && clamp(Math.floor(num(mine[1])), 0, 3) === k;
            const cd = Math.floor(cdCode / 10 ** (DEFS.length - 1 - k)) % 10;
            const ok = !mine || (en >= D.cost && cd === 0 && !full);
            roundRect(ctx, x, CARD_Y, CARD_W, CARD_H, 14);
            ctx.fillStyle = sel ? "#3b5a2a" : "#2a2118";
            ctx.fill();
            ctx.lineWidth = sel ? 7 : 3;
            ctx.strokeStyle = sel ? myCol : "#5b4a36";
            ctx.stroke();
            drawDefender(ctx, k, 0, x + 52, CARD_Y + CARD_H / 2 + 4, 92, t, tile);
            text(ctx, D.name, x + 158, CARD_Y + 36, D.name.length > 7 ? 15 : 18, "#f3ead2");
            circle(ctx, x + 124, CARD_Y + 80, 12, "#ffd93d");
            text(ctx, String(D.cost), x + 168, CARD_Y + 82, 24, mine && en < D.cost ? "#ff7a6a" : "#ffe680");
            if (mine && !ok) {
                ctx.fillStyle = "rgba(0,0,0,0.5)";
                roundRect(ctx, x, CARD_Y, CARD_W, CARD_H, 14);
                ctx.fill();
                if (cd > 0) {
                    ctx.fillStyle = "rgba(0,0,0,0.45)";
                    ctx.fillRect(x + 4, CARD_Y + 4, CARD_W - 8, ((CARD_H - 8) * cd) / 9);
                }
            }
        }

        // HUD
        ctx.fillStyle = "#0f1a0c";
        ctx.fillRect(0, 0, 1000, TOP);
        ctx.fillStyle = bh >= 0 ? "#ff4d3d" : "#8fdc5a";
        ctx.fillRect(0, TOP - 4, 1000, 4);
        const w = clamp(Math.floor(num(v.w)), 0, 99);
        const W = clamp(Math.floor(num(v.W)), 0, 99);
        const fs = tile ? 30 : 24;
        text(ctx, w ? (W ? `WAVE ${w}/${W}` : `WAVE ${w}`) : "GET READY", 18, 24, fs, num(v.big) ? "#ff8ad0" : "#ffd166", "left");
        const nw = Math.floor(num(v.nw, -1));
        if (nw >= 0) text(ctx, `NEXT ${clamp(nw, 0, 99)}`, 18, 54, tile ? 22 : 16, "#bfe8a0", "left");
        else if (num(v.big) && num(v.ph) === 1) text(ctx, "FINAL WAVE", 18, 54, tile ? 22 : 16, "#ff8ad0", "left");
        // Beds
        for (let i = 0; i < BEDS; i++) {
            const cx = 400 + i * 46;
            circle(ctx, cx, TOP / 2, 17, i < beds ? "#8fdc5a" : "#3a2616");
            if (i < beds) circle(ctx, cx, TOP / 2, 9, "#c6f58a");
        }
        if (mine) {
            circle(ctx, 680, TOP / 2, 15, "#ffd93d");
            if (!tile) circle(ctx, 680, TOP / 2, 21, "rgba(255,217,61,0.25)");
            text(ctx, String(Math.floor(clamp(en, 0, 9999))), 704, TOP / 2 + 2, tile ? 34 : 28, "#ffe680", "left");
            text(ctx, String(clamp(Math.floor(num(mine[4])), 0, 999999)), 988, 24, fs, "#fff", "right");
            text(ctx, `PLANTS ${clamp(num(mine[5]), 0, 99)}/${clamp(num(v.cap), 0, 99)}`, 988, 54, tile ? 20 : 14, full ? "#ff9a7a" : "#bfe8a0", "right");
        } else {
            text(ctx, `PESTS ${Math.floor(e.length / 4)}`, 988, TOP / 2, fs, "#ffb3a0", "right");
        }

        // Overlays
        const an = num(v.an, -1);
        if (num(v.ph) === 1 && an >= 0) {
            const k = an / 10;
            ctx.globalAlpha = clamp(Math.min(k * 4, (2.5 - k) * 2), 0, 1);
            const big = num(v.big) === 1;
            text(ctx, big ? "FINAL WAVE" : `WAVE ${w}`, 500, 420, tile ? 100 : 80, big ? "#ff8ad0" : "#fff", "center", tile ? 0 : 18);
            text(ctx, PNAMES[clamp(Math.floor(num(v.at)), 0, 4)]!, 500, 510, tile ? 56 : 44, num(v.at) === 4 ? "#ff8ad0" : "#ffd166", "center", tile ? 0 : 10);
            ctx.globalAlpha = 1;
        } else if (w === 0 && num(v.ph) === 1 && !tile) {
            ctx.fillStyle = "rgba(0,0,0,0.45)";
            ctx.fillRect(GX, 430, C * CW, 90);
            text(ctx, "PLANT YOUR GARDEN!", 500, 475, 40, "#c6f58a", "center", 10);
        }
        if (num(v.ph) === 2) {
            ctx.fillStyle = "rgba(0,0,0,0.65)";
            ctx.fillRect(0, 380, 1000, 200);
            const won = num(v.won) === 1;
            text(ctx, won ? "GARDEN SAVED!" : "GARDEN EATEN!", 500, 480, tile ? 80 : 64, won ? "#9dff7a" : "#ff6a5a", "center", tile ? 0 : 20);
        }
        if (bh >= 0 && !tile) {
            ctx.fillStyle = `rgba(255,0,0,${0.15 * (1 - bh / 7)})`;
            ctx.fillRect(0, 0, 1000, 1000);
        }
        if (!tile) scanlines(ctx, 0.05);
    },
};

// ------------------------------------------------------------------ art
function drawDefender(ctx: CanvasRenderingContext2D, ty: number, st: number, x: number, y: number, sz: number, t: number, tile: boolean) {
    const s = sz / 100;
    if (ty === 0) {
        // Popper: a teal bell flower on a leafy stalk, its open bell aimed down the row.
        ctx.strokeStyle = "#2f7a2a";
        ctx.lineWidth = 7 * s;
        ctx.beginPath();
        ctx.moveTo(x - 4 * s, y + 30 * s);
        ctx.lineTo(x - 6 * s, y - 8 * s);
        ctx.stroke();
        ctx.fillStyle = "#3fa13a";
        for (const sd of [-1, 1]) {
            ctx.beginPath();
            ctx.ellipse(x - 5 * s + sd * 12 * s, y + 14 * s, 13 * s, 5 * s, sd * 0.6, 0, Math.PI * 2);
            ctx.fill();
        }
        // bell: a rounded back and a flared mouth
        ctx.fillStyle = st >= 2 ? "#4f9aa0" : "#2fc4c8";
        ctx.beginPath();
        ctx.moveTo(x - 24 * s, y - 16 * s);
        ctx.quadraticCurveTo(x - 22 * s, y - 40 * s, x + 6 * s, y - 34 * s);
        ctx.lineTo(x + 30 * s, y - 40 * s);
        ctx.lineTo(x + 30 * s, y + 4 * s);
        ctx.lineTo(x + 6 * s, y - 2 * s);
        ctx.quadraticCurveTo(x - 22 * s, y + 4 * s, x - 24 * s, y - 16 * s);
        ctx.fill();
        ctx.fillStyle = "#ff7fb0";
        ctx.beginPath();
        ctx.ellipse(x + 30 * s, y - 18 * s, 7 * s, 23 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#123a3c";
        ctx.beginPath();
        ctx.ellipse(x + 31 * s, y - 18 * s, 4 * s, 15 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        circle(ctx, x + 31 * s, y - 18 * s, 4 * s, "#ffc23d");
        ctx.strokeStyle = "#1b8a8e";
        ctx.lineWidth = 2 * s;
        ctx.beginPath();
        ctx.moveTo(x - 16 * s, y - 26 * s);
        ctx.lineTo(x + 18 * s, y - 30 * s);
        ctx.moveTo(x - 16 * s, y - 8 * s);
        ctx.lineTo(x + 18 * s, y - 6 * s);
        ctx.stroke();
        if (!tile) circle(ctx, x - 12 * s, y - 28 * s, 4 * s, "rgba(255,255,255,0.45)");
    } else if (ty === 1) {
        // Glowbud: a lantern orb held in a cup of leaves, shimmering with stored light.
        const pulse = tile ? 0 : Math.sin(t / 260) * 3 * s;
        ctx.strokeStyle = "#2f7a2a";
        ctx.lineWidth = 6 * s;
        ctx.beginPath();
        ctx.moveTo(x, y + 32 * s);
        ctx.lineTo(x, y + 2 * s);
        ctx.stroke();
        if (!tile) circle(ctx, x, y - 16 * s, 34 * s + pulse, "rgba(255,240,140,0.2)");
        circle(ctx, x, y - 16 * s, 19 * s + pulse * 0.5, st >= 2 ? "#d8c25a" : "#fff3a0");
        circle(ctx, x, y - 16 * s, 11 * s, st >= 2 ? "#f0d870" : "#fffde8");
        ctx.fillStyle = "#3f9a3a";
        for (let k = 0; k < 4; k++) {
            const a = Math.PI * (0.15 + k * 0.233);
            ctx.beginPath();
            ctx.ellipse(x + Math.cos(a) * 14 * s, y - 4 * s + Math.sin(a) * 6 * s, 6 * s, 14 * s, a - Math.PI / 2, 0, Math.PI * 2);
            ctx.fill();
        }
        if (!tile) {
            const tw = (Math.floor(t / 180) % 4) * 0.5;
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(x + (8 + tw * 4) * s, y - (34 - tw * 2) * s, 3 * s, 9 * s);
            ctx.fillRect(x + (5 + tw * 4) * s, y - (31 - tw * 2) * s, 9 * s, 3 * s);
        }
    } else if (ty === 2) {
        // Bramble: a thick thorny hedge block.
        ctx.fillStyle = "#4b3420";
        roundRect(ctx, x - 30 * s, y - 34 * s, 60 * s, 66 * s, 16 * s);
        ctx.fill();
        ctx.fillStyle = st >= 2 ? "#5f7a30" : "#3f7d2c";
        roundRect(ctx, x - 26 * s, y - 30 * s, 52 * s, 58 * s, 14 * s);
        ctx.fill();
        circle(ctx, x - 10 * s, y - 14 * s, 12 * s, "#4f9a37");
        circle(ctx, x + 10 * s, y + 6 * s, 12 * s, "#4f9a37");
        ctx.fillStyle = "#e9dcc0";
        for (let k = 0; k < 8; k++) {
            const a = (k / 8) * Math.PI * 2;
            const cx = x + Math.cos(a) * 30 * s;
            const cy = y - 2 * s + Math.sin(a) * 33 * s;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(a) * 9 * s, cy + Math.sin(a) * 9 * s);
            ctx.lineTo(cx + Math.cos(a + 1.6) * 4 * s, cy + Math.sin(a + 1.6) * 4 * s);
            ctx.lineTo(cx + Math.cos(a - 1.6) * 4 * s, cy + Math.sin(a - 1.6) * 4 * s);
            ctx.fill();
        }
        if (st >= 1) {
            ctx.strokeStyle = "#2a1a0c";
            ctx.lineWidth = 3 * s;
            ctx.beginPath();
            ctx.moveTo(x - 14 * s, y - 24 * s);
            ctx.lineTo(x - 4 * s, y - 6 * s);
            ctx.lineTo(x - 12 * s, y + 8 * s);
            if (st >= 2) {
                ctx.moveTo(x + 18 * s, y - 20 * s);
                ctx.lineTo(x + 6 * s, y + 2 * s);
                ctx.lineTo(x + 16 * s, y + 18 * s);
            }
            ctx.stroke();
        }
    } else if (ty === 3) {
        // Puffball: a speckled mushroom cap; armed ones peek out and blink.
        const armed = st === 1;
        const h = armed ? 1 : 0.6;
        ctx.fillStyle = "#6b4a2b";
        ctx.beginPath();
        ctx.ellipse(x, y + 22 * s, 30 * s, 9 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = armed ? "#d65a8a" : "#a8707f";
        ctx.beginPath();
        ctx.ellipse(x, y + 20 * s, 26 * s, 30 * s * h, 0, Math.PI, 0);
        ctx.fill();
        for (const [dx, dy] of [[-12, -8], [4, -18], [14, -4], [-2, 2]] as const) circle(ctx, x + dx * s, y + 20 * s + (dy - 0) * s * h, 4 * s, "#ffe7f0");
        if (armed && (tile || Math.floor(t / 300) % 2 === 0)) circle(ctx, x, y + 20 * s - 30 * s * h - 4 * s, 5 * s, "#ff3b3b");
    }
}

function drawPest(ctx: CanvasRenderingContext2D, ty: number, eat: boolean, under: boolean, x: number, y: number, sz: number, t: number, tile: boolean) {
    const s = sz / 100;
    const bob = eat && !tile ? Math.sin(t / 70) * 3 * s : 0;
    if (under) {
        // Burrower: a moving mound of dirt.
        ctx.fillStyle = "#6b4a2b";
        ctx.beginPath();
        ctx.ellipse(x, y + 20 * s, 26 * s, 12 * s, 0, Math.PI, 0);
        ctx.fill();
        if (!tile) for (let k = 0; k < 3; k++) circle(ctx, x + 18 * s + k * 9 * s, y + 20 * s - ((t / 60 + k * 5) % 10) * s, 3 * s, "#8a6a42");
        return;
    }
    if (!tile) {
        ctx.fillStyle = "rgba(0,0,0,0.25)";
        ctx.beginPath();
        ctx.ellipse(x + 4 * s, y + 24 * s, (ty === 4 ? 52 : 28) * s, 8 * s, 0, 0, Math.PI * 2);
        ctx.fill();
    }
    const legs = (n: number, w: number, col: string) => {
        if (tile) return;
        ctx.strokeStyle = col;
        ctx.lineWidth = 3 * s;
        ctx.beginPath();
        for (let k = 0; k < n; k++) {
            const lx = x - w / 2 + (k * w) / Math.max(1, n - 1);
            const sw = Math.sin(t / 90 + k * 2) * 5 * s;
            ctx.moveTo(lx, y + 8 * s);
            ctx.lineTo(lx + sw, y + 22 * s);
        }
        ctx.stroke();
    };
    if (ty === 0) {
        legs(3, 36 * s, "#2a1010");
        ctx.fillStyle = "#b8322e";
        ctx.beginPath();
        ctx.ellipse(x + 4 * s, y + bob, 24 * s, 18 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        circle(ctx, x - 20 * s, y + 2 * s + bob, 11 * s, "#2a1414");
        ctx.strokeStyle = "#2a1414";
        ctx.lineWidth = 2 * s;
        ctx.beginPath();
        ctx.moveTo(x - 2 * s, y - 17 * s + bob);
        ctx.lineTo(x - 2 * s, y + 17 * s + bob);
        ctx.stroke();
        circle(ctx, x + 10 * s, y - 6 * s + bob, 4 * s, "#2a1414");
        circle(ctx, x + 14 * s, y + 8 * s + bob, 3 * s, "#2a1414");
        circle(ctx, x - 24 * s, y - 2 * s + bob, 3 * s, "#ffe066");
    } else if (ty === 1) {
        legs(3, 28 * s, "#201008");
        circle(ctx, x + 14 * s, y + 2 * s + bob, 11 * s, "#d36a1c");
        circle(ctx, x, y + bob, 8 * s, "#b45512");
        circle(ctx, x - 13 * s, y - 2 * s + bob, 9 * s, "#d36a1c");
        circle(ctx, x - 16 * s, y - 5 * s + bob, 2.5 * s, "#fff");
        ctx.strokeStyle = "#201008";
        ctx.lineWidth = 2 * s;
        ctx.beginPath();
        ctx.moveTo(x - 16 * s, y - 10 * s + bob);
        ctx.lineTo(x - 26 * s, y - 20 * s + bob);
        ctx.stroke();
    } else if (ty === 2) {
        ctx.fillStyle = "#c9b98a";
        roundRect(ctx, x - 30 * s, y + 4 * s, 56 * s, 16 * s, 8 * s);
        ctx.fill();
        ctx.strokeStyle = "#c9b98a";
        ctx.lineWidth = 3 * s;
        ctx.beginPath();
        ctx.moveTo(x - 26 * s, y + 6 * s);
        ctx.lineTo(x - 30 * s, y - 10 * s);
        ctx.stroke();
        circle(ctx, x - 30 * s, y - 11 * s, 3 * s, "#3a2a10");
        circle(ctx, x + 6 * s, y - 4 * s + bob, 22 * s, "#8a5a9a");
        ctx.strokeStyle = "#e7c6f0";
        ctx.lineWidth = 3 * s;
        ctx.beginPath();
        for (let k = 0; k < 30; k++) {
            const a = k * 0.42;
            const r = 18 * s * (1 - k / 32);
            ctx.lineTo(x + 6 * s + Math.cos(a) * r, y - 4 * s + bob + Math.sin(a) * r);
        }
        ctx.stroke();
    } else if (ty === 3) {
        for (let k = 3; k >= 0; k--) circle(ctx, x - 16 * s + k * 11 * s, y + 6 * s + Math.sin(t / 120 + k) * 2 * s + bob, (10 - k) * s + 4 * s, k % 2 ? "#f0a8b8" : "#e48aa0");
        circle(ctx, x - 20 * s, y + 2 * s + bob, 2.5 * s, "#000");
    } else {
        // Big beetle: a huge dark shell with a forked horn.
        legs(4, 80 * s, "#140a1e");
        ctx.fillStyle = "#3a1d5c";
        ctx.beginPath();
        ctx.ellipse(x + 8 * s, y - 4 * s + bob, 48 * s, 36 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#6a3aa0";
        ctx.beginPath();
        ctx.ellipse(x + 2 * s, y - 14 * s + bob, 34 * s, 16 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        circle(ctx, x - 40 * s, y + bob, 18 * s, "#1e0f30");
        ctx.strokeStyle = "#c9a0ff";
        ctx.lineWidth = 6 * s;
        ctx.beginPath();
        ctx.moveTo(x - 48 * s, y - 6 * s + bob);
        ctx.quadraticCurveTo(x - 70 * s, y - 20 * s + bob, x - 62 * s, y - 44 * s + bob);
        ctx.moveTo(x - 60 * s, y - 20 * s + bob);
        ctx.lineTo(x - 74 * s, y - 26 * s + bob);
        ctx.stroke();
        circle(ctx, x - 46 * s, y - 4 * s + bob, 5 * s, "#ff4d6d");
        if (!tile) circle(ctx, x - 10 * s, y - 20 * s + bob, 6 * s, "rgba(255,255,255,0.35)");
    }
}

// ------------------------------------------------------------------ solo game
// What the picker offers: every player defends their own garden on their own device.
// Everyone gets the same seed, so the same waves, and the best garden wins. It is the
// arena game above with a single player, "me"; the badge comes from the device when drawing.

const ME = "me";
/** The view a solo garden sends: the arena view without its static roster. */
export type GardenSoloView = Omit<GardenView, "staticData" | "fx">;

function soloView(v: GardenView & { static?: unknown }): GardenSoloView {
    const { static: _s, staticData: _d, fx: _f, ...rest } = v;
    return rest;
}

export const garden: SoloGame<GardenState, GardenSoloView> = {
    id: "garden",
    label: "Garden lane defense",
    kind: "solo",
    timeLimitSec: 180,
    help: "Tap a card, then tap a cell to plant · Keys: arrows move, Space plants, Shift changes card",
    sounds,

    init(seed) {
        const av = { bg: 10, fg: 11, pat: 0 };
        return gardenArena.init(seed, [{ id: ME, name: "", color: AVATAR_COLORS[av.bg]!, av }], false);
    },
    input: (s, ev) => gardenArena.input(s, ME, ev),
    step: (s, dt) => gardenArena.step(s, dt),
    fx: (s) => gardenArena.fx(s),
    score: (s) => gardenArena.scores(s)[ME] ?? 0,
    over: (s) => gardenArena.over(s),
    view: (s) => soloView(gardenArena.view(s)),

    preview() {
        // The co-op picture, with every plant and the cursor as one player's.
        const v = gardenArena.preview();
        let g = "";
        for (let i = 0; i < v.g.length; i += 2) g += v.g[i] + (v.g[i] === "." ? "." : "0");
        return { ...soloView(v), g, P: v.P.slice(0, 1) };
    },

    render(ctx, v, opts) {
        const view: GardenView = { ...v, staticData: { n: [[ME, opts.av ? toBadge(opts.av) : [10, 11, 0]]] } };
        gardenArena.render(ctx, view, { ...opts, me: ME });
    },
};
