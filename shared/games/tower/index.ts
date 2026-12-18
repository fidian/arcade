// Co-op tower defense: every player owns ONE turret on a pad beside the winding
// road and aims it by hand. The turret's beam fires on its own; act = power shot.
import { circle, clear, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { AVATAR_COLORS } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeColor, badgeFill, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Dir, Input, SoundTable } from "../../types";

const TOP = 80; // HUD height
const PLACE_MS = 15000;
const DEMO_PLACE_MS = 5000;
const LIVES = 20;
const RANGE = 300; // beam reach px
const BEAM_DPS = 20;
const POWER_DMG = 90;
const POWER_CD = 4000;
const POWER_SPEED = 950;
const POWER_RANGE = 760;
const POWER_R = 20;
const ROT_STEP = (12 * Math.PI) / 180;
const ROT_SPEED = (150 * Math.PI) / 180; // held key, rad/s
const PAD_R = 26;
const ANNOUNCE_MS = 2000;
const NEXT_WAVE_GAP = 3500; // ms after a wave's last spawn before the next one starts anyway
const WAVE_COUNT = 10;

// type: hp, speed px/s, radius, lives cost, beam damage multiplier
const ETYPES = [
    { hp: 30, sp: 90, r: 14, cost: 1, armor: 1 }, // normal
    { hp: 16, sp: 165, r: 11, cost: 1, armor: 1 }, // fast
    { hp: 70, sp: 62, r: 16, cost: 2, armor: 0.45 }, // armored
    { hp: 7, sp: 115, r: 8, cost: 1, armor: 1 }, // swarm
    { hp: 650, sp: 52, r: 30, cost: 5, armor: 0.7 }, // boss
] as const;
const ENAMES = ["", "FAST!", "ARMORED!", "SWARM!", "BOSS!"];

// Each wave: groups of [type, count, spawn interval ms], spawned one after another.
const WAVES: [number, number, number][][] = [
    [[0, 8, 900]],
    [[0, 8, 700], [1, 5, 500]],
    [[2, 6, 1100], [0, 6, 600]],
    [[3, 22, 220]],
    [[4, 1, 1500], [0, 8, 650]],
    [[1, 12, 380], [0, 8, 500]],
    [[2, 8, 900], [3, 18, 200]],
    [[0, 12, 450], [1, 8, 350], [2, 5, 800]],
    [[3, 28, 160], [2, 7, 700]],
    [[4, 2, 4000], [1, 10, 350], [2, 6, 700]],
];

interface TP {
    id: string;
    av: Avatar;
    pad: number;
    cur: number;
    aim: number;
    keys: Set<Dir>;
    pc: number; // power cooldown ms
    dmg: number;
    kills: number;
    beamL: number;
    skipAct: boolean;
}

interface Enemy {
    id: number;
    t: number;
    hp: number;
    max: number;
    s: number; // distance along path
    wave: number;
    x: number;
    y: number;
}

interface Shot {
    x: number;
    y: number;
    vx: number;
    vy: number;
    d: number;
    owner: string;
    hit: number[];
}

interface WaveRec {
    queue: { t: number; at: number }[];
    alive: number;
    leaked: number;
    done: boolean;
}

export interface TowerState {
    rng: Rng;
    demo: boolean;
    path: number[]; // flat points
    segs: { x: number; y: number; dx: number; dy: number; len: number; s0: number }[];
    pathLen: number;
    pads: number[]; // flat x,y
    spare: number[]; // extra pad candidates (flat)
    ps: TP[];
    ph: 0 | 1 | 2; // placing, playing, ended
    phT: number;
    placeMs: number;
    wave: number; // waves started (1-based display; demo keeps counting)
    waveT: number; // ms since current wave started
    lastSpawn: number; // ms since current wave's last spawn
    waves: Map<number, WaveRec>;
    enemies: Enemy[];
    shots: Shot[];
    bursts: { x: number; y: number; t: number; k: number; at: number }[];
    lives: number;
    cleared: number;
    won: boolean;
    leakAt: number;
    time: number;
    nextId: number;
    ver: number;
    hpScale: number;
    cntScale: number;
    loops: number;
    fx: { p?: string; s: string }[];
}

export interface TowerStatic {
    path: number[];
    pads: number[];
    n: [string, Badge][]; // id, badge
}

export interface TowerView {
    ph: 0 | 1 | 2;
    tl: number;
    w: number;
    an: number; // announcement age tenths (-1 none)
    at: number; // announced wave's headline type
    lv: number;
    won: number;
    lk: number; // leak flash age tenths (-1 none)
    T: number[][]; // [pad, cursor, aim deg, beam len /4, power cd tenths, score]
    e: number[]; // flat [x, y, type, hp 0..10]
    b: number[]; // flat [x, y]
    x: number[]; // flat bursts [x, y, kind, age tenths]
    staticData?: TowerStatic;
    fx?: unknown;
}

const sounds: SoundTable = {
    claim: [
        { f: 440, d: 0.06, w: "triangle" },
        { f: 880, d: 0.1, w: "triangle", at: 0.06 },
    ],
    move: [{ f: 300, d: 0.03, v: 0.08, w: "triangle" }],
    taken: [{ f: 150, d: 0.12, w: "square", v: 0.12 }],
    power: [
        { f: 1200, to: 200, d: 0.25, w: "sawtooth", v: 0.18 },
        { f: 300, to: 60, d: 0.2, noise: true, v: 0.2 },
    ],
    kill: [{ f: 880, to: 1320, d: 0.07, w: "square", v: 0.1 }],
    pop: [{ f: 600, to: 200, d: 0.08, noise: true, v: 0.15 }],
    boom: [{ f: 400, to: 40, d: 0.6, noise: true, v: 0.4 }],
    leak: [
        { f: 220, d: 0.12, w: "sawtooth", v: 0.2 },
        { f: 160, d: 0.2, w: "sawtooth", v: 0.2, at: 0.12 },
    ],
    wave: [
        { f: 392, d: 0.12, w: "square", v: 0.15 },
        { f: 392, d: 0.12, w: "square", v: 0.15, at: 0.18 },
        { f: 587, d: 0.3, w: "square", v: 0.15, at: 0.36 },
    ],
    clear: [
        { f: 659, d: 0.08, w: "triangle" },
        { f: 880, d: 0.08, w: "triangle", at: 0.08 },
        { f: 1175, d: 0.2, w: "triangle", at: 0.16 },
    ],
    start: [
        { f: 523, d: 0.1 },
        { f: 784, d: 0.25, at: 0.1 },
    ],
    win: [
        { f: 523, d: 0.12 },
        { f: 659, d: 0.12, at: 0.12 },
        { f: 784, d: 0.12, at: 0.24 },
        { f: 1047, d: 0.5, at: 0.36 },
    ],
    lose: [{ f: 300, to: 50, d: 1.2, w: "sawtooth", v: 0.3 }],
};

// ------------------------------------------------------------------ map

function genPath(rng: Rng): number[] {
    const flip = rng.next() < 0.5;
    const y1 = 190 + rng.int(40);
    const y2 = 470 + rng.int(30);
    const y3 = 750 + rng.int(40);
    const xr = 850 + rng.int(50);
    const xl = 110 + rng.int(50);
    const xe = 860 + rng.int(40);
    const m = 380 + rng.int(240);
    const jog = (rng.next() < 0.5 ? -1 : 1) * 80;
    const pts = [
        -30, y1,
        xr, y1,
        xr, y2,
        m + 70, y2,
        m + 70, y2 + jog,
        m - 70, y2 + jog,
        m - 70, y2,
        xl, y2,
        xl, y3,
        xe, y3,
        xe, 935,
    ];
    if (flip) for (let i = 0; i < pts.length; i += 2) pts[i] = 1000 - pts[i]!;
    return pts;
}

function distToPath(path: number[], x: number, y: number) {
    let best = 1e9;
    for (let i = 0; i + 3 < path.length; i += 2) {
        const ax = path[i]!;
        const ay = path[i + 1]!;
        const bx = path[i + 2]!;
        const by = path[i + 3]!;
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
        const d = Math.hypot(ax + dx * t - x, ay + dy * t - y);
        if (d < best) best = d;
    }
    return best;
}

function padCandidates(path: number[]): number[] {
    const out: number[] = [];
    const end = [path[path.length - 2]!, path[path.length - 1]!];
    for (let i = 0; i + 3 < path.length; i += 2) {
        const ax = path[i]!;
        const ay = path[i + 1]!;
        const bx = path[i + 2]!;
        const by = path[i + 3]!;
        const len = Math.hypot(bx - ax, by - ay);
        const nx = -(by - ay) / len;
        const ny = (bx - ax) / len;
        for (let d = 30; d < len; d += 52) {
            for (const side of [1, -1]) {
                const x = ax + ((bx - ax) * d) / len + nx * 70 * side;
                const y = ay + ((by - ay) * d) / len + ny * 70 * side;
                if (x < 40 || x > 960 || y < TOP + 40 || y > 965) continue;
                if (distToPath(path, x, y) < 62) continue;
                if (Math.hypot(x - end[0]!, y - end[1]!) < 90) continue;
                let ok = true;
                for (let k = 0; k < out.length; k += 2) {
                    if (Math.hypot(out[k]! - x, out[k + 1]! - y) < 66) {
                        ok = false;
                        break;
                    }
                }
                if (ok) out.push(Math.round(x), Math.round(y));
            }
        }
    }
    return out;
}

function buildSegs(s: TowerState) {
    s.segs = [];
    let acc = 0;
    for (let i = 0; i + 3 < s.path.length; i += 2) {
        const x = s.path[i]!;
        const y = s.path[i + 1]!;
        const dx = s.path[i + 2]! - x;
        const dy = s.path[i + 3]! - y;
        const len = Math.hypot(dx, dy);
        s.segs.push({ x, y, dx: dx / len, dy: dy / len, len, s0: acc });
        acc += len;
    }
    s.pathLen = acc;
}

function posAt(s: TowerState, d: number, e: Enemy) {
    for (const g of s.segs) {
        if (d <= g.s0 + g.len) {
            const k = d - g.s0;
            e.x = g.x + g.dx * k;
            e.y = g.y + g.dy * k;
            return;
        }
    }
    const g = s.segs[s.segs.length - 1]!;
    e.x = g.x + g.dx * g.len;
    e.y = g.y + g.dy * g.len;
}

function padCount(s: TowerState) {
    return s.pads.length / 2;
}

function ensurePads(s: TowerState) {
    // Always at least players + 4 pads.
    let changed = false;
    while (padCount(s) < s.ps.length + 4 && s.spare.length >= 2) {
        s.pads.push(s.spare.shift()!, s.spare.shift()!);
        changed = true;
    }
    if (changed) s.ver++;
}

function owner(s: TowerState, pad: number) {
    return s.ps.find((p) => p.pad === pad);
}

function freePadNear(s: TowerState, x: number, y: number) {
    let best = -1;
    let bd = 1e9;
    for (let i = 0; i < padCount(s); i++) {
        if (owner(s, i)) continue;
        const d = Math.hypot(s.pads[i * 2]! - x, s.pads[i * 2 + 1]! - y);
        if (d < bd) {
            bd = d;
            best = i;
        }
    }
    return best;
}

function aimAtPath(s: TowerState, p: TP) {
    // Initial aim: toward the closest bit of road.
    const x = s.pads[p.pad * 2]!;
    const y = s.pads[p.pad * 2 + 1]!;
    let best = 1e9;
    let a = 0;
    for (let d = 0; d < s.pathLen; d += 20) {
        const e = { x: 0, y: 0 } as Enemy;
        posAt(s, d, e);
        const dd = Math.hypot(e.x - x, e.y - y);
        if (dd < best) {
            best = dd;
            a = Math.atan2(e.y - y, e.x - x);
        }
    }
    p.aim = a;
}

function claim(s: TowerState, p: TP, pad: number) {
    if (pad < 0 || pad >= padCount(s)) return false;
    const o = owner(s, pad);
    if (o && o !== p) {
        s.fx.push({ p: p.id, s: "taken" });
        return false;
    }
    p.pad = pad;
    p.cur = pad;
    aimAtPath(s, p);
    s.fx.push({ p: p.id, s: "claim" });
    return true;
}

function moveCursor(s: TowerState, p: TP, d: Dir) {
    const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[d];
    const cx = s.pads[p.cur * 2] ?? 500;
    const cy = s.pads[p.cur * 2 + 1] ?? 500;
    let best = -1;
    let bs = 1e9;
    for (let i = 0; i < padCount(s); i++) {
        if (i === p.cur) continue;
        const o = owner(s, i);
        if (o && o !== p) continue;
        const vx = s.pads[i * 2]! - cx;
        const vy = s.pads[i * 2 + 1]! - cy;
        const along = vx * dx! + vy * dy!;
        if (along <= 4) continue;
        const perp = Math.abs(vx * dy! - vy * dx!);
        if (perp > along * 1.8) continue;
        const score = along + perp * 2;
        if (score < bs) {
            bs = score;
            best = i;
        }
    }
    if (best >= 0) {
        p.cur = best;
        s.fx.push({ p: p.id, s: "move" });
    }
}

function startPlacement(s: TowerState) {
    s.ph = 0;
    s.phT = 0;
}

function startPlay(s: TowerState) {
    // Auto-assign anyone without a pad to the free pad nearest their cursor.
    for (const p of s.ps) {
        if (p.pad >= 0) continue;
        const cx = s.pads[p.cur * 2] ?? 500;
        const cy = s.pads[p.cur * 2 + 1] ?? 500;
        const f = freePadNear(s, cx, cy);
        if (f >= 0) {
            p.pad = f;
            p.cur = f;
            aimAtPath(s, p);
        }
    }
    s.ph = 1;
    s.phT = 0;
    s.fx.push({ s: "start" });
    if (s.wave === 0 || s.waves.size === 0) nextWave(s);
}

function waveIndex(s: TowerState) {
    return (s.wave - 1) % WAVE_COUNT;
}

function nextWave(s: TowerState) {
    if (!s.demo && s.wave >= WAVE_COUNT) return;
    s.wave++;
    s.waveT = 0;
    s.lastSpawn = 0;
    const def = WAVES[waveIndex(s)]!;
    const queue: { t: number; at: number }[] = [];
    let at = ANNOUNCE_MS;
    for (const [t, n, gap] of def) {
        const count = t === 4 ? n : Math.round(n * s.cntScale);
        for (let i = 0; i < count; i++) {
            queue.push({ t, at });
            at += gap * 0.8 * (t === 4 ? 1 : 1 / Math.sqrt(s.cntScale));
        }
        at += 600;
    }
    s.waves.set(s.wave, { queue, alive: 0, leaked: 0, done: false });
    s.fx.push({ s: "wave" });
}

function scaleFor(n: number, demo: boolean) {
    const k = Math.max(1, n);
    return {
        hp: (k === 1 ? 0.55 : 0.75 + (k - 1) * 0.28) * (demo ? 0.5 : 1),
        cnt: k === 1 ? 0.7 : Math.min(2, 1 + (k - 1) * 0.035),
    };
}

function rescale(s: TowerState) {
    const sc = scaleFor(s.ps.length, s.demo);
    s.hpScale = sc.hp;
    s.cntScale = sc.cnt;
}

function killEnemy(s: TowerState, e: Enemy, by: TP | undefined) {
    if (by) {
        by.kills++;
        s.fx.push({ p: by.id, s: "kill" });
    }
    s.fx.push({ s: e.t === 4 ? "boom" : "pop" });
    s.bursts.push({ x: e.x, y: e.y, t: s.time, k: e.t, at: 0 });
    finishEnemy(s, e);
}

function finishEnemy(s: TowerState, e: Enemy) {
    const w = s.waves.get(e.wave);
    if (w) w.alive--;
}

function damage(s: TowerState, e: Enemy, amt: number, by: TP | undefined) {
    if (e.hp <= 0) return;
    const d = Math.min(e.hp, amt);
    e.hp -= d;
    if (by) by.dmg += d;
    if (e.hp <= 0) killEnemy(s, e, by);
}

function newPlayer(p: ArenaPlayer): TP {
    return {
        id: p.id,
        av: p.av,
        pad: -1,
        cur: 0,
        aim: 0,
        keys: new Set(),
        pc: 0,
        dmg: 0,
        kills: 0,
        beamL: RANGE,
        skipAct: false,
    };
}

function tryPower(s: TowerState, p: TP) {
    if (s.ph !== 1 || p.pad < 0 || p.pc > 0) return;
    p.pc = POWER_CD;
    const x = s.pads[p.pad * 2]!;
    const y = s.pads[p.pad * 2 + 1]!;
    s.shots.push({
        x: x + Math.cos(p.aim) * 30,
        y: y + Math.sin(p.aim) * 30,
        vx: Math.cos(p.aim) * POWER_SPEED,
        vy: Math.sin(p.aim) * POWER_SPEED,
        d: 0,
        owner: p.id,
        hit: [],
    });
    s.fx.push({ p: p.id, s: "power" });
}

export const tower: ArenaGame<TowerState, TowerView> = {
    id: "tower",
    label: "Co-op tower defense",
    kind: "arena",
    timeLimitSec: 240,
    help: "Pick a pad: arrows / swipe + Space, or tap it · Aim: drag, ← →, or tap a spot · Space / tap = power shot",
    sounds,

    init(seed, players, demo) {
        const rng = new Rng(seed);
        const path = genPath(rng);
        const cands = padCandidates(path);
        // Spread the chosen pads evenly along the road; keep the rest as spares.
        const need = Math.max(players.length + 4, 12);
        const n = cands.length / 2;
        const take = Math.min(n, need);
        const chosen = new Set<number>();
        for (let i = 0; i < take; i++) chosen.add(Math.floor(((i + 0.5) * n) / take));
        const pads: number[] = [];
        const spare: number[] = [];
        for (let i = 0; i < n; i++) (chosen.has(i) ? pads : spare).push(cands[i * 2]!, cands[i * 2 + 1]!);
        const sc = scaleFor(players.length, demo);
        const s: TowerState = {
            rng,
            demo,
            path,
            segs: [],
            pathLen: 0,
            pads,
            spare,
            ps: players.map(newPlayer),
            ph: 0,
            phT: 0,
            placeMs: demo ? DEMO_PLACE_MS : PLACE_MS,
            wave: 0,
            waveT: 0,
            lastSpawn: 0,
            waves: new Map(),
            enemies: [],
            shots: [],
            bursts: [],
            lives: LIVES,
            cleared: 0,
            won: false,
            leakAt: -1e9,
            time: 0,
            nextId: 1,
            ver: 1,
            hpScale: sc.hp,
            cntScale: sc.cnt,
            loops: 0,
            fx: [],
        };
        buildSegs(s);
        const pc = padCount(s);
        s.ps.forEach((p, i) => {
            p.cur = Math.floor(((i + 0.5) * pc) / Math.max(1, s.ps.length)) % pc;
        });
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
        ensurePads(s);
        rescale(s);
        const f = freePadNear(s, 500, 500);
        p.cur = Math.max(0, f);
        if (s.ph !== 0 && f >= 0) {
            p.pad = f;
            aimAtPath(s, p);
        }
        s.ver++;
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        s.ps.splice(i, 1);
        for (const sh of s.shots) if (sh.owner === id) sh.owner = "";
        rescale(s);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p || s.ph === 2) return;
        if (s.ph === 0) {
            switch (ev.k) {
                case "dir":
                    moveCursor(s, p, ev.d);
                    break;
                case "tap": {
                    let best = -1;
                    let bd = 60;
                    for (let i = 0; i < padCount(s); i++) {
                        const d = Math.hypot(s.pads[i * 2]! - ev.x, s.pads[i * 2 + 1]! - ev.y);
                        if (d < bd) {
                            bd = d;
                            best = i;
                        }
                    }
                    if (best >= 0) {
                        p.cur = best;
                        claim(s, p, best);
                    }
                    p.skipAct = true;
                    break;
                }
                case "act":
                case "act2":
                    if (ev.k === "act" && p.skipAct) {
                        p.skipAct = false;
                        break;
                    }
                    claim(s, p, p.cur);
                    break;
            }
            return;
        }
        switch (ev.k) {
            case "stick":
                if (p.keys.size === 0 && ev.m >= 0.3) p.aim = ev.a;
                break;
            case "dir":
                if (ev.src === "key") {
                    p.keys.add(ev.d);
                    if (ev.d === "left") p.aim -= ROT_STEP;
                    else if (ev.d === "right") p.aim += ROT_STEP;
                }
                break;
            case "dirUp":
                p.keys.delete(ev.d);
                break;
            case "tap": {
                if (s.demo) {
                    // Practice: tap a free pad to move your turret there.
                    for (let i = 0; i < padCount(s); i++) {
                        if (Math.hypot(s.pads[i * 2]! - ev.x, s.pads[i * 2 + 1]! - ev.y) < PAD_R + 6 && !owner(s, i)) {
                            claim(s, p, i);
                            p.skipAct = true;
                            return;
                        }
                    }
                }
                if (p.pad >= 0) {
                    const x = s.pads[p.pad * 2]!;
                    const y = s.pads[p.pad * 2 + 1]!;
                    if (Math.hypot(ev.x - x, ev.y - y) > 8) p.aim = Math.atan2(ev.y - y, ev.x - x);
                }
                break;
            }
            case "act":
            case "act2":
                if (ev.k === "act" && p.skipAct) {
                    p.skipAct = false;
                    break;
                }
                tryPower(s, p);
                break;
        }
    },

    step(s, dt) {
        s.time += dt;
        s.phT += dt;
        const sec = dt / 1000;
        s.bursts = s.bursts.filter((b) => s.time - b.t < 600);
        if (s.ph === 2) return;
        if (s.ph === 0) {
            if (s.phT >= s.placeMs) startPlay(s);
            // enemies already on the field (demo re-placement) keep coming
            if (s.enemies.length === 0) return;
        }
        for (const p of s.ps) {
            p.pc = Math.max(0, p.pc - dt);
            if (p.keys.has("left") && !p.keys.has("right")) p.aim -= ROT_SPEED * sec;
            if (p.keys.has("right") && !p.keys.has("left")) p.aim += ROT_SPEED * sec;
            if (p.aim > Math.PI) p.aim -= Math.PI * 2;
            if (p.aim < -Math.PI) p.aim += Math.PI * 2;
        }

        // Spawning
        if (s.ph === 1) {
            s.waveT += dt;
            s.lastSpawn += dt;
            const w = s.waves.get(s.wave);
            if (w) {
                while (w.queue.length && w.queue[0]!.at <= s.waveT) {
                    const q = w.queue.shift()!;
                    const T = ETYPES[q.t]!;
                    const hp = Math.round(T.hp * (1 + (waveIndex(s) * 0.12)) * s.hpScale * (q.t === 4 ? 1 + s.loops * 0.5 : 1));
                    const e: Enemy = { id: s.nextId++, t: q.t, hp, max: hp, s: 0, wave: s.wave, x: 0, y: 0 };
                    posAt(s, 0, e);
                    s.enemies.push(e);
                    w.alive++;
                    s.lastSpawn = 0;
                }
                const lastWave = !s.demo && s.wave >= WAVE_COUNT;
                if (!w.queue.length && !lastWave && (w.alive === 0 || s.lastSpawn >= NEXT_WAVE_GAP)) {
                    if (s.demo && waveIndex(s) === WAVE_COUNT - 1) {
                        // Practice loops: a short re-placement break, then wave 1 again.
                        s.loops++;
                        s.waves.clear();
                        startPlacement(s);
                    } else nextWave(s);
                }
            }
        }

        // Enemies walk
        for (const e of s.enemies) {
            if (e.hp <= 0) continue;
            e.s += ETYPES[e.t]!.sp * sec;
            if (e.s >= s.pathLen) {
                e.hp = 0;
                s.lives -= ETYPES[e.t]!.cost;
                s.leakAt = s.time;
                const w = s.waves.get(e.wave);
                if (w) {
                    w.leaked++;
                    w.alive--;
                }
                s.fx.push({ s: "leak" });
                continue;
            }
            posAt(s, e.s, e);
        }

        // Beams
        for (const p of s.ps) {
            p.beamL = RANGE;
            if (p.pad < 0) continue;
            const x = s.pads[p.pad * 2]!;
            const y = s.pads[p.pad * 2 + 1]!;
            const c = Math.cos(p.aim);
            const sn = Math.sin(p.aim);
            let best: Enemy | null = null;
            let bt = RANGE;
            for (const e of s.enemies) {
                if (e.hp <= 0) continue;
                const dx = e.x - x;
                const dy = e.y - y;
                const t = dx * c + dy * sn;
                const r = ETYPES[e.t]!.r + 4;
                if (t < 0 || t - r > bt) continue;
                if (Math.abs(dx * sn - dy * c) > r) continue;
                const tt = Math.max(24, t - r * 0.6);
                if (tt < bt) {
                    bt = tt;
                    best = e;
                }
            }
            if (best) {
                p.beamL = bt;
                damage(s, best, BEAM_DPS * sec * ETYPES[best.t]!.armor, p);
            }
        }

        // Power shots
        for (const sh of s.shots) {
            for (let k = 0; k < 2; k++) {
                sh.x += (sh.vx * sec) / 2;
                sh.y += (sh.vy * sec) / 2;
                sh.d += (POWER_SPEED * sec) / 2;
                for (const e of s.enemies) {
                    if (e.hp <= 0 || sh.hit.includes(e.id)) continue;
                    const r = ETYPES[e.t]!.r + POWER_R;
                    if (Math.abs(e.x - sh.x) > r || Math.abs(e.y - sh.y) > r) continue;
                    if (Math.hypot(e.x - sh.x, e.y - sh.y) > r) continue;
                    sh.hit.push(e.id);
                    const by = s.ps.find((q) => q.id === sh.owner);
                    damage(s, e, POWER_DMG * Math.sqrt(s.hpScale), by);
                }
            }
        }
        s.shots = s.shots.filter((sh) => sh.d < POWER_RANGE && sh.x > -50 && sh.x < 1050 && sh.y > 0 && sh.y < 1050);
        s.enemies = s.enemies.filter((e) => e.hp > 0);

        // Wave bookkeeping
        for (const [n, w] of s.waves) {
            if (w.done || w.queue.length || w.alive > 0) continue;
            w.done = true;
            if (w.leaked === 0) {
                s.cleared++;
                s.fx.push({ s: "clear" });
            }
            if (n < s.wave - 2) s.waves.delete(n);
        }

        if (s.lives <= 0) {
            if (s.demo) {
                s.lives = LIVES;
                s.fx.push({ s: "lose" });
            } else {
                s.lives = 0;
                s.ph = 2;
                s.won = false;
                s.fx.push({ s: "lose" });
            }
        } else if (!s.demo && s.wave >= WAVE_COUNT) {
            const w = s.waves.get(s.wave);
            if (w && !w.queue.length && s.enemies.length === 0) {
                s.ph = 2;
                s.won = true;
                s.fx.push({ s: "win" });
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
        const bonus = s.demo ? 0 : 100 * s.cleared;
        for (const p of s.ps) out[p.id] = Math.round(p.dmg) + 50 * p.kills + bonus;
        return out;
    },

    alive: () => true,
    over: (s) => !s.demo && s.ph === 2,

    view(s) {
        const e: number[] = [];
        for (const en of s.enemies) {
            e.push(Math.round(en.x), Math.round(en.y), en.t, Math.ceil((en.hp / en.max) * 10));
        }
        const b: number[] = [];
        for (const sh of s.shots) b.push(Math.round(sh.x), Math.round(sh.y));
        const x: number[] = [];
        for (const k of s.bursts) x.push(Math.round(k.x), Math.round(k.y), k.k, Math.floor((s.time - k.t) / 100));
        const sc = tower.scores(s);
        const an = s.ph === 1 && s.waveT < ANNOUNCE_MS + 500 ? Math.floor(s.waveT / 100) : -1;
        const def = s.wave ? WAVES[waveIndex(s)]! : [];
        const head = def.reduce((m, g) => (g[0] === 4 ? 4 : m || g[0]), 0);
        return {
            ph: s.ph,
            tl: s.ph === 0 ? Math.max(0, Math.ceil((s.placeMs - s.phT) / 1000)) : 0,
            w: s.wave ? waveIndex(s) + 1 : 0,
            an,
            at: head,
            lv: Math.max(0, s.lives),
            won: s.won ? 1 : 0,
            lk: s.time - s.leakAt < 600 ? Math.floor((s.time - s.leakAt) / 100) : -1,
            T: s.ps.map((p) => [
                p.pad,
                p.cur,
                Math.round((p.aim * 180) / Math.PI),
                Math.round(p.beamL / 4),
                Math.ceil(p.pc / 100),
                sc[p.id] ?? 0,
            ]),
            e,
            b,
            x,
            static: { ver: s.ver, data: { path: s.path, pads: s.pads, n: s.ps.map((p) => [p.id, toBadge(p.av)]) } as TowerStatic },
        };
    },

    preview() {
        const badges: Badge[] = [
            [0, 10, 1],
            [5, 11, 2],
            [2, 6, 3],
            [4, 11, 4],
            [7, 2, 5],
            [1, 11, 6],
            [9, 10, 7],
            [3, 7, 2],
        ];
        const s = tower.init(
            31337,
            badges.map(([bg, fg, pat], i) => ({ id: `p${i}`, name: "", color: AVATAR_COLORS[bg]!, av: { bg, fg, pat } })),
            false,
        );
        s.ps.forEach((p, i) => claim(s, p, Math.floor((i * padCount(s)) / s.ps.length)));
        startPlay(s);
        s.wave = 4;
        s.waves.clear();
        nextWave(s);
        s.wave = 5;
        s.waves.clear();
        s.waves.set(5, { queue: [], alive: 0, leaked: 0, done: false });
        // A believable mid-wave field.
        const mk = (t: number, d: number, hp: number) => {
            const e: Enemy = { id: s.nextId++, t, hp, max: 100, s: d, wave: 5, x: 0, y: 0 };
            posAt(s, d, e);
            s.enemies.push(e);
        };
        mk(4, s.pathLen * 0.42, 62);
        for (let i = 0; i < 9; i++) mk(i % 3 === 0 ? 1 : 0, s.pathLen * (0.12 + i * 0.07), 100 - i * 9);
        for (let i = 0; i < 4; i++) mk(2, s.pathLen * (0.7 + i * 0.05), 80);
        s.lives = 17;
        s.waveT = 9000;
        // Aim every turret at its nearest enemy.
        for (const p of s.ps) {
            const x = s.pads[p.pad * 2]!;
            const y = s.pads[p.pad * 2 + 1]!;
            let best = 1e9;
            for (const e of s.enemies) {
                const d = Math.hypot(e.x - x, e.y - y);
                if (d < best) {
                    best = d;
                    p.aim = Math.atan2(e.y - y, e.x - x);
                }
            }
        }
        s.ps[1]!.pc = 2500;
        tower.step(s, 50);
        const p0 = s.ps[0]!;
        const px = s.pads[p0.pad * 2]!;
        const py = s.pads[p0.pad * 2 + 1]!;
        s.shots.push({ x: px + Math.cos(p0.aim) * 140, y: py + Math.sin(p0.aim) * 140, vx: 0, vy: 0, d: 0, owner: "p0", hit: [] });
        s.bursts.push({ x: s.enemies[3]?.x ?? 500, y: (s.enemies[3]?.y ?? 500) + 30, t: s.time - 150, k: 0, at: 0 });
        for (const p of s.ps) p.dmg = 300 + p.id.charCodeAt(1) * 37;
        const v = tower.view(s);
        const { static: st, ...rest } = v;
        return { ...rest, an: -1, staticData: st!.data as TowerStatic };
    },

    render(ctx, v, { t, me, tile }) {
        const sd = v.staticData;
        const path = sd?.path ?? [];
        const pads = sd?.pads ?? [];
        const names = sd?.n ?? [];
        const meIdx = names.findIndex((n) => n[0] === me);
        const mine = meIdx >= 0 ? v.T[meIdx] : undefined;

        // Ground
        clear(ctx, "#13261c");
        if (!tile) {
            ctx.fillStyle = "#162c20";
            for (let y = TOP; y < 1000; y += 80) for (let x = (y / 80) % 2 ? 0 : 80; x < 1000; x += 160) ctx.fillRect(x, y, 80, 80);
        }
        // Road
        if (path.length >= 4) {
            const road = (w: number, col: string) => {
                ctx.strokeStyle = col;
                ctx.lineWidth = w;
                ctx.lineJoin = "round";
                ctx.lineCap = "round";
                ctx.beginPath();
                ctx.moveTo(path[0]!, path[1]!);
                for (let i = 2; i + 1 < path.length; i += 2) ctx.lineTo(path[i]!, path[i + 1]!);
                ctx.stroke();
            };
            road(66, "#2a2016");
            road(52, "#5d4a33");
            if (!tile) {
                ctx.setLineDash([14, 22]);
                ctx.lineDashOffset = -t / 40;
                road(4, "rgba(255,220,160,0.25)");
                ctx.setLineDash([]);
            }
            // Spawn portal
            const sx = Math.max(30, Math.min(970, path[0]!));
            const sy = path[1]!;
            for (let k = 0; k < 3; k++) {
                ctx.strokeStyle = `rgba(190,90,255,${0.8 - k * 0.22})`;
                ctx.lineWidth = 5;
                ctx.beginPath();
                ctx.arc(sx, sy, 18 + k * 9 + (tile ? 0 : Math.sin(t / 150 + k) * 3), 0, Math.PI * 2);
                ctx.stroke();
            }
            // Base core
            const bx = path[path.length - 2]!;
            const by = path[path.length - 1]!;
            const hurt = v.lk >= 0;
            ctx.save();
            ctx.translate(bx, by);
            if (!tile) {
                ctx.shadowColor = hurt ? "#ff3b3b" : "#3df2ff";
                ctx.shadowBlur = 30;
            }
            ctx.fillStyle = hurt ? "#ff5a5a" : "#2fd4e8";
            ctx.beginPath();
            for (let k = 0; k < 6; k++) {
                const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
                ctx.lineTo(Math.cos(a) * 44, Math.sin(a) * 44);
            }
            ctx.closePath();
            ctx.fill();
            ctx.restore();
            circle(ctx, bx, by, 26, "#0b3340");
            text(ctx, String(v.lv), bx, by + 2, v.lv >= 10 ? 22 : 26, "#fff");
        }

        // Pads
        const padCount = pads.length / 2;
        const owned = new Map<number, number>();
        v.T.forEach((row, i) => {
            if (row[0]! >= 0) owned.set(row[0]!, i);
        });
        for (let i = 0; i < padCount; i++) {
            const x = pads[i * 2]!;
            const y = pads[i * 2 + 1]!;
            circle(ctx, x, y, PAD_R + 4, "#0d1a24");
            circle(ctx, x, y, PAD_R, owned.has(i) ? "#2b3b4f" : v.ph === 0 ? "#30506b" : "#243444");
            if (!owned.has(i) && v.ph === 0 && !tile) {
                ctx.strokeStyle = `rgba(140,220,255,${0.35 + 0.25 * Math.sin(t / 200 + i)})`;
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(x, y, PAD_R - 6, 0, Math.PI * 2);
                ctx.stroke();
            }
        }

        // Beams (under towers)
        if (v.ph === 1) {
            v.T.forEach((row, i) => {
                const pad = row[0]!;
                if (pad < 0) return;
                const x = pads[pad * 2]!;
                const y = pads[pad * 2 + 1]!;
                const a = (row[2]! * Math.PI) / 180;
                const L = row[3]! * 4;
                const col = badgeColor(names[i]?.[1]);
                const hitting = L < RANGE - 2;
                const c = Math.cos(a);
                const sn = Math.sin(a);
                if (!hitting && i !== meIdx) {
                    // Idle aim: a short faint guide keeps the screen readable with 30 turrets.
                    ctx.strokeStyle = col;
                    ctx.globalAlpha = 0.3;
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.moveTo(x + c * 30, y + sn * 30);
                    ctx.lineTo(x + c * 110, y + sn * 110);
                    ctx.stroke();
                    ctx.globalAlpha = 1;
                    return;
                }
                if (!tile) {
                    ctx.strokeStyle = col + "40";
                    ctx.lineWidth = 12;
                    ctx.beginPath();
                    ctx.moveTo(x + c * 30, y + sn * 30);
                    ctx.lineTo(x + c * L, y + sn * L);
                    ctx.stroke();
                }
                ctx.strokeStyle = hitting ? "#fff" : col;
                ctx.globalAlpha = hitting ? 0.95 : 0.45;
                ctx.lineWidth = hitting ? 4 : 2;
                ctx.beginPath();
                ctx.moveTo(x + c * 30, y + sn * 30);
                ctx.lineTo(x + c * L, y + sn * L);
                ctx.stroke();
                ctx.globalAlpha = 1;
                if (hitting) circle(ctx, x + c * L, y + sn * L, 7 + (Math.floor(t / 50) % 2) * 3, col);
            });
        }

        // Enemies
        const ecol = ["#ff5d6c", "#ffd23f", "#9aa6b8", "#a5e65a", "#b44dff"];
        for (let i = 0; i + 3 < v.e.length; i += 4) {
            const x = v.e[i]!;
            const y = v.e[i + 1]!;
            const ty = v.e[i + 2]!;
            const hp = v.e[i + 3]!;
            const r = ETYPES[ty]?.r ?? 12;
            const col = ecol[ty] ?? "#f0f";
            if (!tile) circle(ctx, x + 3, y + 5, r, "rgba(0,0,0,0.3)");
            if (ty === 1) {
                ctx.fillStyle = col;
                ctx.beginPath();
                ctx.moveTo(x, y - r - 2);
                ctx.lineTo(x + r + 2, y);
                ctx.lineTo(x, y + r + 2);
                ctx.lineTo(x - r - 2, y);
                ctx.closePath();
                ctx.fill();
            } else if (ty === 2) {
                ctx.fillStyle = "#555f70";
                ctx.fillRect(x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4);
                ctx.fillStyle = col;
                ctx.fillRect(x - r + 3, y - r + 3, r * 2 - 6, r * 2 - 6);
            } else if (ty === 4) {
                const spin = t / 300;
                ctx.fillStyle = "#6a1fb0";
                ctx.beginPath();
                for (let k = 0; k < 16; k++) {
                    const a = spin + (k / 16) * Math.PI * 2;
                    const rr = k % 2 ? r : r + 10;
                    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
                }
                ctx.closePath();
                ctx.fill();
                circle(ctx, x, y, r - 4, col);
            } else circle(ctx, x, y, r, col);
            if (ty !== 3 && !tile) {
                circle(ctx, x - r * 0.35, y - r * 0.15, Math.max(2, r * 0.22), "#fff");
                circle(ctx, x + r * 0.35, y - r * 0.15, Math.max(2, r * 0.22), "#fff");
                circle(ctx, x - r * 0.35, y - r * 0.1, Math.max(1, r * 0.1), "#000");
                circle(ctx, x + r * 0.35, y - r * 0.1, Math.max(1, r * 0.1), "#000");
            }
            if (hp < 10 && ty !== 3) {
                const w = r * 2 + 6;
                ctx.fillStyle = "#300";
                ctx.fillRect(x - w / 2, y - r - 12, w, 5);
                ctx.fillStyle = hp > 5 ? "#5f5" : hp > 2 ? "#fd3" : "#f43";
                ctx.fillRect(x - w / 2, y - r - 12, (w * hp) / 10, 5);
            }
        }

        // Kill bursts
        for (let i = 0; i + 3 < v.x.length; i += 4) {
            const age = v.x[i + 3]! / 6;
            const big = v.x[i + 2] === 4;
            ctx.strokeStyle = `rgba(255,240,180,${1 - age})`;
            ctx.lineWidth = big ? 8 : 4;
            ctx.beginPath();
            ctx.arc(v.x[i]!, v.x[i + 1]!, (big ? 30 : 10) + age * (big ? 90 : 30), 0, Math.PI * 2);
            ctx.stroke();
        }

        // Towers
        v.T.forEach((row, i) => {
            const pad = row[0]!;
            if (pad < 0) return;
            const x = pads[pad * 2]!;
            const y = pads[pad * 2 + 1]!;
            const a = (row[2]! * Math.PI) / 180;
            const badge = names[i]?.[1];
            const col = badgeColor(badge);
            const isMe = i === meIdx;
            circle(ctx, x, y, 22, "#1b2330");
            // Turret base wears the owner's badge pattern.
            ctx.fillStyle = tile ? col : badgeFill(ctx, badge, 15, x, y);
            ctx.beginPath();
            ctx.arc(x, y, 18, 0, Math.PI * 2);
            ctx.fill();
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(a);
            ctx.fillStyle = "#dfe7f2";
            ctx.fillRect(4, -6, 30, 12);
            ctx.fillStyle = col;
            ctx.fillRect(28, -7, 8, 14);
            if (!tile) {
                ctx.strokeStyle = badgeAccent(badge);
                ctx.lineWidth = 2;
                ctx.strokeRect(28, -7, 8, 14);
            }
            ctx.restore();
            circle(ctx, x, y, 9, "#1b2330");
            const pc = row[4]!;
            if (v.ph === 1 && (isMe || !tile)) {
                ctx.lineWidth = isMe ? 6 : 3;
                ctx.strokeStyle = pc > 0 ? "rgba(255,255,255,0.45)" : isMe ? "#fff27a" : "rgba(255,242,122,0.6)";
                ctx.beginPath();
                ctx.arc(x, y, 28, -Math.PI / 2, -Math.PI / 2 + (1 - Math.min(1, pc / 40)) * Math.PI * 2);
                ctx.stroke();
            }
            if (isMe) {
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = tile ? 6 : 3;
                ctx.beginPath();
                ctx.arc(x, y, 36 + Math.sin(t / 130) * 3, 0, Math.PI * 2);
                ctx.stroke();
            }
        });

        // Power shots
        for (let i = 0; i + 1 < v.b.length; i += 2) {
            if (!tile) circle(ctx, v.b[i]!, v.b[i + 1]!, POWER_R + 10, "rgba(255,240,120,0.25)");
            circle(ctx, v.b[i]!, v.b[i + 1]!, POWER_R, "#fff27a");
            circle(ctx, v.b[i]!, v.b[i + 1]!, POWER_R * 0.5, "#fff");
        }

        // Placement cursors
        if (v.ph === 0) {
            v.T.forEach((row, i) => {
                const cur = row[1]!;
                if (row[0]! >= 0 && row[0] === cur && i !== meIdx) return;
                const x = pads[cur * 2];
                const y = pads[cur * 2 + 1];
                if (x === undefined || y === undefined) return;
                const isMe = i === meIdx;
                ctx.strokeStyle = badgeColor(names[i]?.[1]);
                ctx.lineWidth = isMe ? 6 : 3;
                ctx.setLineDash(isMe ? [] : [6, 6]);
                ctx.beginPath();
                ctx.arc(x, y, PAD_R + 8 + (isMe ? Math.sin(t / 120) * 3 : 0), 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
            });
        }
        // My arrow
        if (mine) {
            const pidx = v.ph === 0 ? mine[1]! : mine[0]!;
            const x = pads[pidx * 2];
            const y = pads[pidx * 2 + 1];
            if (x !== undefined && y !== undefined) {
                const bob = Math.sin(t / 150) * 5;
                ctx.fillStyle = "#fff";
                ctx.beginPath();
                ctx.moveTo(x, y - 46 + bob);
                ctx.lineTo(x - 14, y - 68 + bob);
                ctx.lineTo(x + 14, y - 68 + bob);
                ctx.closePath();
                ctx.fill();
            }
        }

        // HUD
        ctx.fillStyle = "#08120d";
        ctx.fillRect(0, 0, 1000, TOP);
        ctx.fillStyle = v.lk >= 0 ? "#ff4040" : "#2fd4e8";
        ctx.fillRect(0, TOP - 5, 1000, 5);
        const fs = tile ? 40 : 30;
        text(ctx, v.w ? `WAVE ${v.w}/${WAVE_COUNT}` : "GET READY", 24, TOP / 2, fs, "#ffd166", "left");
        // lives bar
        const lw = tile ? 300 : 260;
        const lx = 500 - lw / 2;
        ctx.fillStyle = "#1c2a33";
        ctx.fillRect(lx, TOP / 2 - 14, lw, 28);
        ctx.fillStyle = v.lv > 10 ? "#2fd4e8" : v.lv > 5 ? "#ffd166" : "#ff4d4d";
        ctx.fillRect(lx, TOP / 2 - 14, (lw * Math.min(LIVES, v.lv)) / LIVES, 28);
        text(ctx, `CORE ${v.lv}`, 500, TOP / 2 + 1, tile ? 26 : 20, "#fff");
        if (mine) text(ctx, String(mine[5]), 976, TOP / 2, fs, "#fff", "right");

        // Overlays
        if (v.ph === 0) {
            ctx.fillStyle = "rgba(0,0,0,0.55)";
            ctx.fillRect(0, TOP, 1000, tile ? 150 : 110);
            const placed = mine && mine[0]! >= 0;
            text(ctx, placed ? "TOWER PLACED!" : "PICK A PAD", 500, TOP + (tile ? 50 : 38), tile ? 54 : 40, placed ? "#7dff9a" : "#fff", "center", tile ? 0 : 12);
            text(ctx, `${v.tl}`, 500, TOP + (tile ? 115 : 84), tile ? 50 : 34, v.tl <= 3 ? "#ff6b6b" : "#ffd166");
        } else if (v.ph === 1 && v.an >= 0) {
            const k = v.an / 10;
            const a = Math.min(1, k * 4, (3 - k) * 2);
            ctx.globalAlpha = Math.max(0, a);
            text(ctx, `WAVE ${v.w}`, 500, 480, tile ? 110 : 90, "#fff", "center", tile ? 0 : 20);
            if (v.at) text(ctx, ENAMES[v.at] ?? "", 500, 570, tile ? 64 : 48, v.at === 4 ? "#d58bff" : "#ffd166", "center", tile ? 0 : 12);
            ctx.globalAlpha = 1;
        } else if (v.ph === 2) {
            ctx.fillStyle = "rgba(0,0,0,0.65)";
            ctx.fillRect(0, 400, 1000, 200);
            text(ctx, v.won ? "CORE DEFENDED!" : "CORE LOST", 500, 500, tile ? 80 : 64, v.won ? "#7dff9a" : "#ff5a5a", "center", tile ? 0 : 20);
        }
        if (v.lk >= 0 && !tile) {
            ctx.fillStyle = `rgba(255,0,0,${0.18 * (1 - v.lk / 6)})`;
            ctx.fillRect(0, 0, 1000, 1000);
        }
        if (!tile) scanlines(ctx, 0.07);
    },
};
