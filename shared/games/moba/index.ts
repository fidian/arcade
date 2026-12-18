// Lane battle: two teams of heroes push waves of minions down the lanes, knock
// down the towers, and rush the other side's core. Heroes auto-attack whatever
// enemy is nearest, so moving and timing the dash is all a player has to do.
import { avatarAccent, avatarFill, drawAvatar, type Avatar } from "../../avatar";
import { circle, clear, roundRect, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";

// ------------------------------------------------------------------ tuning

const MW = 3000; // map size (world units; the camera shows 1000 x 1000)
const MH = 1800;
const LIMIT_SEC = 210;
const BASE: [number, number][] = [
    [260, 900],
    [2740, 900],
];
const FOUNT: [number, number][] = [
    [110, 900],
    [2890, 900],
];
const FOUNT_R = 430; // own-base healing zone
const CELL = 160;
const GX = Math.ceil(MW / CELL);
const GY = Math.ceil(MH / CELL);

const H_R = 24;
const H_HP = 650;
const H_SPEED = 240;
const H_DMG = 50;
const H_CD = 600;
const H_RANGE = 170; // edge distance
const DASH_MS = 150;
const DASH_DIST = 280;
const DASH_CD = 4000;
const BURST_R = 135;
const BURST_DMG = 120;
const RECALL_MS = 1800;
const RESPAWN_DEMO = 2000;

const M_R = 12;
const M_SPEED = 95;
const M_AGGRO = 200;
const WAVE_MS = 9000;
const LANE_CAP = 14; // minions per lane per team

const T_R = 34;
const T_HP = 1100;
const T_RANGE = 320;
const C_R = 56;
const C_HP = 2200;
const C_RANGE = 360;
const TOWER_AT = [1000, 430]; // outer, inner: distance along the lane from own base

const WIN_BONUS = 1000;
const DRAW_BONUS = 250;

const TEAM_COL = ["#ff5466", "#3f8cff"];
const TEAM_LITE = ["#ffb0b8", "#b4d2ff"];
const TEAM_DARK = ["#3a1820", "#15264a"];
const TEAM_NAME = ["RED", "BLUE"];

// Lane templates (flat x,y), symmetric left/right. Red walks them forward.
const TOP = [260, 900, 330, 330, 700, 190, 1500, 160, 2300, 190, 2670, 330, 2740, 900];
const MID = [260, 900, 1000, 860, 1500, 900, 2000, 940, 2740, 900];
const BOT = TOP.map((v, i) => (i % 2 ? MH - v : v));

// ------------------------------------------------------------------ types

interface Unit {
    k: 0 | 1 | 2 | 3; // hero, minion, tower, core
    team: number;
    x: number;
    y: number;
    r: number;
    hp: number;
    mhp: number;
    cd: number;
}

interface Hero extends Unit {
    k: 0;
    id: string;
    color: string;
    av: Avatar;
    ma: number;
    mm: number;
    fa: number; // facing
    glide: boolean;
    lastSrc: "key" | "swipe" | "";
    skipAct: boolean;
    aim: [number, number] | null;
    acd: number; // ability cooldown
    dashT: number;
    dashA: number;
    recall: number;
    dead: number;
    pts: number;
    kills: number;
    deaths: number;
    hitFx: number;
}

interface Minion extends Unit {
    k: 1;
    lane: number;
    wp: number;
    ox: number;
    oy: number;
    rt: number; // retarget timer
    ranged: boolean;
    dmg: number;
    tg: Unit | null;
}

interface Struct extends Unit {
    k: 2 | 3;
    lane: number;
    tier: number; // 0 outer, 1 inner, 2 core
    prot: boolean;
}

export interface MobaState {
    rng: Rng;
    demo: boolean;
    lanes: number[][];
    paths: [number, number][][][]; // [team][lane] waypoints toward the enemy base
    trees: number[];
    heroes: Hero[];
    minions: Minion[];
    structs: Struct[];
    smult: number;
    waveT: number;
    waves: number;
    time: number;
    sd: [number, number]; // damage each team did to enemy structures
    winner: number; // -1 none, 0 red, 1 blue, 2 draw
    resetT: number;
    msg: { k: number; team: number; t: number } | null;
    shots: number[][]; // [x1, y1, x2, y2, kind, time]
    grid: Unit[][];
    fx: { p?: string; s: string }[];
    ver: number;
    stat: MobaStatic | null;
    statVer: number;
}

export interface MobaStatic {
    w: number;
    h: number;
    l: number[][]; // lane waypoints, flat
    st: number[]; // structures flat: x, y, team, lane, tier
    tr: number[]; // trees flat: x, y, r
    p: [string, string, Avatar, number][]; // id, color, badge, team (same order as view.h)
}

export interface MobaView {
    h: number[]; // per hero: x, y, hp%, flags (1 dead, 2 dash, 4 recall), timer tenths (respawn or dash cooldown)
    m: [number[], number[]]; // per team minions: x, y, hp%*2 + ranged
    s: number[]; // structure hp% in static order (0 = destroyed)
    z: number[]; // shots: x1, y1, x2, y2, kind
    sd: [number, number]; // structure damage / 10
    tl: number; // seconds left, -1 in practice
    w: number; // winner: -1 none, 0 red, 1 blue, 2 draw
    e: number[] | 0; // event: [kind 1 tower down / 2 core down / 3 time, team, age tenths]
    cam?: [number, number]; // camera hint when nobody is "me" (picker preview)
    staticData?: MobaStatic;
}

const sounds: SoundTable = {
    hit: [
        { f: 720, to: 380, d: 0.06, w: "square", v: 0.12 },
        { f: 300, d: 0.04, noise: true, v: 0.12 },
    ],
    ability: [
        { f: 180, to: 900, d: 0.12, w: "sawtooth", v: 0.16 },
        { f: 400, d: 0.12, noise: true, v: 0.18, at: 0.1 },
    ],
    zap: [{ f: 1400, to: 200, d: 0.16, w: "sawtooth", v: 0.14 }],
    tdown: [
        { f: 140, to: 40, d: 0.5, w: "square", v: 0.22 },
        { f: 300, d: 0.45, noise: true, v: 0.25 },
    ],
    cdown: [
        { f: 90, to: 30, d: 0.9, w: "sawtooth", v: 0.25 },
        { f: 200, d: 0.8, noise: true, v: 0.3 },
    ],
    win: [
        { f: 392, d: 0.12, w: "triangle" },
        { f: 523, d: 0.12, w: "triangle", at: 0.12 },
        { f: 659, d: 0.12, w: "triangle", at: 0.24 },
        { f: 784, d: 0.4, w: "triangle", at: 0.36 },
    ],
    lose: [
        { f: 392, d: 0.18, w: "triangle" },
        { f: 330, d: 0.18, w: "triangle", at: 0.18 },
        { f: 247, d: 0.45, w: "triangle", at: 0.36 },
    ],
    die: [{ f: 520, to: 90, d: 0.45, w: "square", v: 0.18 }],
    respawn: [
        { f: 330, d: 0.08, w: "triangle", v: 0.16 },
        { f: 494, d: 0.08, w: "triangle", v: 0.16, at: 0.08 },
        { f: 659, d: 0.16, w: "triangle", v: 0.16, at: 0.16 },
    ],
    recall: [{ f: 600, to: 1800, d: 0.3, w: "sine", v: 0.15 }],
};

// ------------------------------------------------------------------ geometry

function laneLen(l: number[]): number {
    let d = 0;
    for (let i = 2; i < l.length; i += 2) d += Math.hypot(l[i]! - l[i - 2]!, l[i + 1]! - l[i - 1]!);
    return d;
}

function pointAt(l: number[], dist: number): [number, number] {
    let d = dist;
    for (let i = 2; i < l.length; i += 2) {
        const x0 = l[i - 2]!;
        const y0 = l[i - 1]!;
        const sl = Math.hypot(l[i]! - x0, l[i + 1]! - y0);
        if (d <= sl) return [x0 + ((l[i]! - x0) * d) / sl, y0 + ((l[i + 1]! - y0) * d) / sl];
        d -= sl;
    }
    return [l[l.length - 2]!, l[l.length - 1]!];
}

function segDist(px: number, py: number, l: number[]): number {
    let best = Infinity;
    for (let i = 2; i < l.length; i += 2) {
        const ax = l[i - 2]!;
        const ay = l[i - 1]!;
        const bx = l[i]!;
        const by = l[i + 1]!;
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
        best = Math.min(best, Math.hypot(px - ax - dx * t, py - ay - dy * t));
    }
    return best;
}

/** Camera center for a hero at (x, y). Shared by render() and tap handling. */
function camFor(x: number, y: number, w: number, h: number): [number, number] {
    return [Math.max(500, Math.min(w - 500, x)), Math.max(500, Math.min(h - 500, y))];
}

const clampX = (x: number) => Math.max(30, Math.min(MW - 30, x));
const clampY = (y: number) => Math.max(30, Math.min(MH - 30, y));

// ------------------------------------------------------------------ spatial grid

function buildGrid(s: MobaState) {
    for (const c of s.grid) c.length = 0;
    const add = (u: Unit) => {
        const gx = Math.max(0, Math.min(GX - 1, Math.floor(u.x / CELL)));
        const gy = Math.max(0, Math.min(GY - 1, Math.floor(u.y / CELL)));
        s.grid[gy * GX + gx]!.push(u);
    };
    for (const h of s.heroes) if (h.hp > 0) add(h);
    for (const m of s.minions) if (m.hp > 0) add(m);
    for (const t of s.structs) if (t.hp > 0) add(t);
}

/**
 * Nearest live enemy of `team` whose edge is within `range` of (x, y).
 * towerMode: ignores structures and prefers minions over heroes.
 */
function nearest(s: MobaState, x: number, y: number, team: number, range: number, towerMode = false): Unit | null {
    const m = range + C_R;
    const x0 = Math.max(0, Math.floor((x - m) / CELL));
    const x1 = Math.min(GX - 1, Math.floor((x + m) / CELL));
    const y0 = Math.max(0, Math.floor((y - m) / CELL));
    const y1 = Math.min(GY - 1, Math.floor((y + m) / CELL));
    let best: Unit | null = null;
    let bd = Infinity;
    let bestH: Unit | null = null;
    let bdh = Infinity;
    for (let gy = y0; gy <= y1; gy++) {
        for (let gx = x0; gx <= x1; gx++) {
            const cell = s.grid[gy * GX + gx]!;
            for (let i = 0; i < cell.length; i++) {
                const u = cell[i]!;
                if (u.team === team || u.hp <= 0) continue;
                if (u.k >= 2 && (towerMode || (u as Struct).prot)) continue;
                const dx = u.x - x;
                const dy = u.y - y;
                const d = Math.sqrt(dx * dx + dy * dy) - u.r;
                if (d > range) continue;
                if (towerMode && u.k === 0) {
                    if (d < bdh) {
                        bdh = d;
                        bestH = u;
                    }
                } else if (d < bd) {
                    bd = d;
                    best = u;
                }
            }
        }
    }
    return best ?? bestH;
}

function enemiesIn(s: MobaState, x: number, y: number, team: number, range: number): Unit[] {
    const out: Unit[] = [];
    const m = range + C_R;
    const x0 = Math.max(0, Math.floor((x - m) / CELL));
    const x1 = Math.min(GX - 1, Math.floor((x + m) / CELL));
    const y0 = Math.max(0, Math.floor((y - m) / CELL));
    const y1 = Math.min(GY - 1, Math.floor((y + m) / CELL));
    for (let gy = y0; gy <= y1; gy++)
        for (let gx = x0; gx <= x1; gx++)
            for (const u of s.grid[gy * GX + gx]!) {
                if (u.team === team || u.hp <= 0 || (u.k >= 2 && (u as Struct).prot)) continue;
                if (Math.hypot(u.x - x, u.y - y) - u.r <= range) out.push(u);
            }
    return out;
}

// ------------------------------------------------------------------ setup

function heroCount(s: MobaState, team: number) {
    let n = 0;
    for (const h of s.heroes) if (h.team === team) n++;
    return n;
}

function fountainSpot(s: MobaState, h: Hero): [number, number] {
    const k = s.heroes.indexOf(h);
    const [fx, fy] = FOUNT[h.team]!;
    return [fx + (h.team ? -1 : 1) * (Math.floor(Math.max(0, k) / 2) % 3) * 30, fy + ((Math.max(0, k) % 9) - 4) * 34];
}

function newHero(p: ArenaPlayer, team: number): Hero {
    return {
        k: 0,
        team,
        x: 0,
        y: 0,
        r: H_R,
        hp: H_HP,
        mhp: H_HP,
        cd: 0,
        id: p.id,
        color: p.color,
        av: p.av ?? { bg: 10, fg: 11, pat: 0 },
        ma: 0,
        mm: 0,
        fa: team ? Math.PI : 0,
        glide: false,
        lastSrc: "",
        skipAct: false,
        aim: null,
        acd: 0,
        dashT: 0,
        dashA: 0,
        recall: 0,
        dead: 0,
        pts: 0,
        kills: 0,
        deaths: 0,
        hitFx: 0,
    };
}

function placeHome(s: MobaState, h: Hero) {
    const [x, y] = fountainSpot(s, h);
    h.x = x;
    h.y = y;
}

function buildStructs(s: MobaState) {
    s.structs = [];
    s.lanes.forEach((l, li) => {
        const len = laneLen(l);
        for (let team = 0; team < 2; team++) {
            for (let tier = 0; tier < 2; tier++) {
                const d = TOWER_AT[tier]!;
                const [x, y] = pointAt(l, team === 0 ? d : len - d);
                const hp = Math.round(T_HP * s.smult);
                s.structs.push({ k: 2, team, x, y, r: T_R, hp, mhp: hp, cd: 0, lane: li, tier, prot: tier === 1 });
            }
        }
    });
    for (let team = 0; team < 2; team++) {
        const hp = Math.round(C_HP * s.smult);
        const [x, y] = BASE[team]!;
        s.structs.push({ k: 3, team, x, y, r: C_R, hp, mhp: hp, cd: 0, lane: -1, tier: 2, prot: true });
    }
}

function updateProt(s: MobaState) {
    for (const t of s.structs) {
        if (t.tier === 0) t.prot = false;
        else if (t.tier === 1)
            t.prot = s.structs.some((o) => o.tier === 0 && o.lane === t.lane && o.team === t.team && o.hp > 0);
        else t.prot = s.structs.every((o) => o.tier !== 1 || o.team !== t.team || o.hp > 0);
    }
}

function genTrees(rng: Rng, lanes: number[][]): number[] {
    const out: number[] = [];
    for (let i = 0; i < 400 && out.length < 40 * 3; i++) {
        const x = rng.range(60, MW / 2 - 40);
        const y = rng.range(60, MH - 60);
        if (lanes.some((l) => segDist(x, y, l) < 150)) continue;
        if (Math.hypot(x - BASE[0]![0], y - BASE[0]![1]) < FOUNT_R + 40) continue;
        const r = Math.round(rng.range(26, 52));
        out.push(Math.round(x), Math.round(y), r, Math.round(MW - x), Math.round(y), r);
    }
    return out;
}

function resetMap(s: MobaState) {
    buildStructs(s);
    updateProt(s);
    s.minions = [];
    s.waveT = 1500;
    s.waves = 0;
    s.sd = [0, 0];
    s.winner = -1;
    s.msg = null;
}

// ------------------------------------------------------------------ combat

function addShot(s: MobaState, x1: number, y1: number, x2: number, y2: number, kind: number) {
    if (s.shots.length >= 60) s.shots.shift();
    s.shots.push([Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2), kind, s.time]);
}

function damage(s: MobaState, team: number, by: Hero | null, t: Unit, amt: number) {
    if (t.hp <= 0 || s.winner >= 0) return;
    if (t.k >= 2 && (t as Struct).prot) return;
    const real = Math.min(amt, t.hp);
    t.hp -= amt;
    if (by) {
        by.pts += real / 10;
        if (t.k >= 2) by.pts += real / 5;
        if (t.k === 0 && by.hitFx <= 0) {
            by.hitFx = 300;
            s.fx.push({ p: by.id, s: "hit" });
        }
    }
    if (t.k >= 2 && (team === 0 || team === 1)) s.sd[team] += real;
    if (t.hp <= 0) kill(s, t, by);
}

function kill(s: MobaState, t: Unit, by: Hero | null) {
    t.hp = 0;
    if (t.k === 0) {
        const h = t as Hero;
        const base = s.demo ? RESPAWN_DEMO : Math.min(7000, 3500 + Math.floor(s.time / 60000) * 1000);
        h.dead = base;
        h.deaths++;
        h.recall = 0;
        h.dashT = 0;
        h.mm = 0;
        h.glide = false;
        s.fx.push({ p: h.id, s: "die" });
        if (by) {
            by.pts += 30;
            by.kills++;
        }
    } else if (t.k === 1) {
        if (by) by.pts += 4;
    } else if (t.k === 2) {
        if (by) by.pts += 40;
        s.msg = { k: 1, team: t.team, t: s.time };
        s.fx.push({ s: "tdown" });
        updateProt(s);
    } else {
        if (by) by.pts += 100;
        endRound(s, 1 - t.team, 2);
    }
}

function leader(s: MobaState): number {
    if (s.winner >= 0) return s.winner;
    const a = Math.round(s.sd[0]);
    const b = Math.round(s.sd[1]);
    return a > b ? 0 : b > a ? 1 : 2;
}

function endRound(s: MobaState, winner: number, kind: number) {
    s.winner = winner;
    s.msg = { k: kind, team: winner === 2 ? 0 : 1 - winner, t: s.time };
    s.resetT = 5000;
    s.fx.push({ s: kind === 2 ? "cdown" : "tdown" });
    for (const h of s.heroes) s.fx.push({ p: h.id, s: h.team === winner ? "win" : "lose" });
}

function startDash(s: MobaState, h: Hero) {
    if (h.dead > 0 || h.acd > 0 || h.dashT > 0 || s.winner >= 0) return;
    let a: number;
    if (h.aim) a = Math.atan2(h.aim[1] - h.y, h.aim[0] - h.x);
    else if (h.mm > 0) a = h.ma;
    else {
        const t = nearest(s, h.x, h.y, h.team, 420);
        a = t ? Math.atan2(t.y - h.y, t.x - h.x) : h.fa;
    }
    h.aim = null;
    h.dashA = a;
    h.fa = a;
    h.dashT = DASH_MS;
    h.acd = DASH_CD;
    h.recall = 0;
    s.fx.push({ p: h.id, s: "ability" });
}

function spawnWave(s: MobaState) {
    s.waves++;
    const ramp = 1 + s.time / 200000;
    const counts = s.lanes.map(() => [0, 0]);
    for (const m of s.minions) counts[m.lane]![m.team]!++;
    for (let team = 0; team < 2; team++) {
        // The side with fewer heroes gets tougher minions (not an empty side: solo practice should push).
        const mine = heroCount(s, team);
        const diff = mine > 0 ? Math.max(0, Math.min(4, heroCount(s, 1 - team) - mine)) : 0;
        const mult = 1 + 0.12 * diff;
        for (let li = 0; li < s.lanes.length; li++) {
            const path = s.paths[team]![li]!;
            const [sx, sy] = pointAt(path.flat(), 150);
            const n = s.waves % 3 === 0 ? 5 : 4;
            for (let i = 0; i < n && counts[li]![team]! < LANE_CAP; i++) {
                const ranged = i === n - 1;
                const hp = Math.round((ranged ? 160 : 230) * mult);
                s.minions.push({
                    k: 1,
                    team,
                    x: sx + s.rng.range(-20, 20),
                    y: sy + s.rng.range(-20, 20),
                    r: ranged ? M_R - 1 : M_R,
                    hp,
                    mhp: hp,
                    cd: 0,
                    lane: li,
                    wp: 1,
                    ox: s.rng.range(-30, 30),
                    oy: s.rng.range(-30, 30),
                    rt: s.rng.range(0, 400),
                    ranged,
                    dmg: (ranged ? 16 : 22) * mult * ramp,
                    tg: null,
                });
                counts[li]![team]!++;
            }
        }
    }
}

// ------------------------------------------------------------------ step parts

function stepHeroes(s: MobaState, dt: number) {
    const sec = dt / 1000;
    for (const h of s.heroes) {
        h.acd = Math.max(0, h.acd - dt);
        h.cd -= dt;
        h.hitFx -= dt;
        if (h.dead > 0) {
            h.dead -= dt;
            if (h.dead <= 0) {
                h.dead = 0;
                h.hp = h.mhp;
                h.cd = 0;
                placeHome(s, h);
                s.fx.push({ p: h.id, s: "respawn" });
            }
            continue;
        }
        if (h.dashT > 0) {
            const step = Math.min(dt, h.dashT);
            const v = (DASH_DIST / DASH_MS) * step;
            h.x = clampX(h.x + Math.cos(h.dashA) * v);
            h.y = clampY(h.y + Math.sin(h.dashA) * v);
            h.dashT -= step;
            if (h.dashT <= 0) {
                h.dashT = 0;
                addShot(s, h.x, h.y, BURST_R, 0, 6 + h.team);
                for (const u of enemiesIn(s, h.x, h.y, h.team, BURST_R)) damage(s, h.team, h, u, BURST_DMG);
            }
            continue;
        }
        if (h.mm > 0) {
            const sp = H_SPEED * h.mm * sec;
            h.x = clampX(h.x + Math.cos(h.ma) * sp);
            h.y = clampY(h.y + Math.sin(h.ma) * sp);
            h.fa = h.ma;
        }
        if (h.recall > 0) {
            h.recall -= dt;
            if (h.recall <= 0) {
                h.recall = 0;
                placeHome(s, h);
                s.fx.push({ p: h.id, s: "recall" });
            }
        }
        const [bx, by] = BASE[h.team]!;
        const home = Math.abs(h.x - bx) < FOUNT_R && Math.hypot(h.x - bx, h.y - by) < FOUNT_R;
        h.hp = Math.min(h.mhp, h.hp + h.mhp * (home ? 0.3 : 0.012) * sec);
        if (h.cd <= 0) {
            const t = nearest(s, h.x, h.y, h.team, H_RANGE);
            if (t) {
                h.cd = H_CD;
                h.fa = Math.atan2(t.y - h.y, t.x - h.x);
                addShot(s, h.x, h.y, t.x, t.y, h.team);
                damage(s, h.team, h, t, H_DMG);
            } else h.cd = 0;
        }
    }
}

function stepMinions(s: MobaState, dt: number) {
    const sec = dt / 1000;
    let died = false;
    for (const m of s.minions) {
        if (m.hp <= 0) {
            died = true;
            continue;
        }
        m.cd -= dt;
        m.rt -= dt;
        if (m.tg && (m.tg.hp <= 0 || (m.tg.k >= 2 && (m.tg as Struct).prot))) m.tg = null;
        if (!m.tg || m.rt <= 0) {
            m.rt = 400;
            m.tg = nearest(s, m.x, m.y, m.team, M_AGGRO);
        }
        const range = m.ranged ? 150 : 16;
        const tg = m.tg;
        if (tg) {
            const dx = tg.x - m.x;
            const dy = tg.y - m.y;
            const d = Math.sqrt(dx * dx + dy * dy);
            const edge = d - tg.r - m.r;
            if (edge > M_AGGRO + 60) m.tg = null;
            else if (edge > range) {
                const v = Math.min(M_SPEED * sec, edge - range + 1);
                m.x += (dx / d) * v;
                m.y += (dy / d) * v;
            } else if (m.cd <= 0) {
                m.cd = m.ranged ? 1000 : 800;
                if (m.ranged) addShot(s, m.x, m.y, tg.x, tg.y, 4 + m.team);
                damage(s, m.team, null, tg, tg.k >= 2 ? m.dmg * 1.6 : m.dmg);
            }
            continue;
        }
        const path = s.paths[m.team]![m.lane]!;
        let wp = path[m.wp];
        if (!wp) continue;
        let tx = wp[0] + m.ox;
        let ty = wp[1] + m.oy;
        const next = path[m.wp + 1];
        if (next && (Math.hypot(tx - m.x, ty - m.y) < 50 || Math.hypot(next[0] - m.x, next[1] - m.y) < Math.hypot(next[0] - wp[0], next[1] - wp[1]))) {
            m.wp++;
            wp = next;
            tx = wp[0] + m.ox;
            ty = wp[1] + m.oy;
        }
        const dx = tx - m.x;
        const dy = ty - m.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > 2) {
            const v = Math.min(d, M_SPEED * sec);
            m.x += (dx / d) * v;
            m.y += (dy / d) * v;
        }
    }
    if (died || s.minions.some((m) => m.hp <= 0)) s.minions = s.minions.filter((m) => m.hp > 0);
}

function stepStructs(s: MobaState, dt: number) {
    for (const t of s.structs) {
        if (t.hp <= 0) continue;
        t.cd -= dt;
        if (t.cd > 0) continue;
        const core = t.k === 3;
        const tg = nearest(s, t.x, t.y, t.team, core ? C_RANGE : T_RANGE, true);
        if (!tg) {
            t.cd = 0;
            continue;
        }
        t.cd = core ? 800 : 1000;
        addShot(s, t.x, t.y - (core ? 30 : 40), tg.x, tg.y, 2 + t.team);
        if (tg.k === 0) s.fx.push({ p: (tg as Hero).id, s: "zap" });
        damage(s, t.team, null, tg, tg.k === 0 ? (core ? 150 : 105) : core ? 110 : 80);
    }
}

// ------------------------------------------------------------------ game

function makeStatic(s: MobaState): MobaStatic {
    if (s.stat && s.statVer === s.ver) return s.stat;
    const st: number[] = [];
    for (const t of s.structs) st.push(Math.round(t.x), Math.round(t.y), t.team, t.lane, t.tier);
    s.stat = {
        w: MW,
        h: MH,
        l: s.lanes,
        st,
        tr: s.trees,
        p: s.heroes.map((h) => [h.id, h.color, h.av, h.team]),
    };
    s.statVer = s.ver;
    return s.stat;
}

export const moba: ArenaGame<MobaState, MobaView> = {
    id: "moba",
    label: "Lane battle",
    kind: "arena",
    teams: true,
    randomTeams: true,
    timeLimitSec: LIMIT_SEC,
    help: "Move: drag / arrows · auto-attack is automatic · Space / tap = dash strike (tap aims) · X / two-finger = recall home · Break towers, destroy the core!",
    sounds,

    init(seed, players, demo) {
        const rng = new Rng(seed);
        const n = players.length;
        const lanes = n >= 8 ? [TOP, MID, BOT] : [TOP, BOT];
        const rev = (l: number[]) => {
            const out: [number, number][] = [];
            for (let i = l.length - 2; i >= 0; i -= 2) out.push([l[i]!, l[i + 1]!]);
            return out;
        };
        const fwd = (l: number[]) => {
            const out: [number, number][] = [];
            for (let i = 0; i < l.length; i += 2) out.push([l[i]!, l[i + 1]!]);
            return out;
        };
        const s: MobaState = {
            rng,
            demo,
            lanes,
            paths: [lanes.map(fwd), lanes.map(rev)],
            trees: genTrees(rng, lanes),
            heroes: [],
            minions: [],
            structs: [],
            smult: 1 + (0.25 * Math.max(1, n)) / lanes.length,
            waveT: 1500,
            waves: 0,
            time: 0,
            sd: [0, 0],
            winner: -1,
            resetT: 0,
            msg: null,
            shots: [],
            grid: Array.from({ length: GX * GY }, () => []),
            fx: [],
            ver: 1,
            stat: null,
            statVer: -1,
        };
        resetMap(s);
        let bal = 0;
        for (const p of players) {
            if (!p || typeof p.id !== "string" || s.heroes.some((h) => h.id === p.id)) continue;
            const team = p.team === 0 || p.team === 1 ? p.team : bal++ % 2;
            const h = newHero(p, team);
            s.heroes.push(h);
            placeHome(s, h);
        }
        return s;
    },

    join(s, p) {
        if (!p || s.heroes.some((h) => h.id === p.id)) return;
        let team = p.team;
        if (team !== 0 && team !== 1) team = heroCount(s, 0) <= heroCount(s, 1) ? 0 : 1;
        const h = newHero(p, team);
        s.heroes.push(h);
        placeHome(s, h);
        s.ver++;
    },

    leave(s, id) {
        const i = s.heroes.findIndex((h) => h.id === id);
        if (i < 0) return;
        const h = s.heroes[i]!;
        h.hp = 0; // anything still targeting it lets go
        s.heroes.splice(i, 1);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const h = s.heroes.find((q) => q.id === id);
        if (!h || !ev) return;
        switch (ev.k) {
            case "stick":
                if (!Number.isFinite(ev.a) || !Number.isFinite(ev.m)) return;
                if (ev.m > 0) {
                    h.ma = ev.a;
                    h.mm = Math.min(1, Math.max(0.35, ev.m));
                    h.glide = false;
                    h.recall = 0;
                } else {
                    h.glide = h.lastSrc === "swipe" && h.mm > 0;
                    h.mm = h.glide ? 1 : 0;
                }
                break;
            case "dir":
            case "flick":
                if (ev.k === "dir") h.lastSrc = ev.src;
                if (ev.k === "flick" || ev.src === "swipe") {
                    if (h.mm === 0 || h.glide || ev.k === "flick") {
                        h.ma = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 }[ev.d] ?? h.ma;
                        h.mm = 1;
                        h.glide = true;
                        h.recall = 0;
                    }
                }
                break;
            case "dirUp":
                h.lastSrc = "key";
                break;
            case "tap": {
                if (!Number.isFinite(ev.x) || !Number.isFinite(ev.y)) return;
                const [cx, cy] = camFor(h.x, h.y, MW, MH);
                const wx = cx + ev.x - 500;
                const wy = cy + ev.y - 500;
                if (Math.hypot(wx - h.x, wy - h.y) < 70) {
                    h.mm = 0;
                    h.glide = false;
                    h.aim = null;
                    h.skipAct = true;
                } else h.aim = [wx, wy];
                break;
            }
            case "act":
                if (h.skipAct) {
                    h.skipAct = false;
                    break;
                }
                startDash(s, h);
                h.aim = null;
                break;
            case "act2":
                if (h.dead <= 0 && h.recall <= 0 && h.dashT <= 0 && s.winner < 0) {
                    h.recall = RECALL_MS;
                    h.mm = 0;
                    h.glide = false;
                }
                break;
        }
    },

    step(s, dt) {
        if (!(dt > 0)) return;
        dt = Math.min(dt, 100);
        s.time += dt;
        if (s.shots.length && s.time - s.shots[0]![5]! > 130) s.shots = s.shots.filter((z) => s.time - z[5]! <= 130);
        if (s.msg && s.time - s.msg.t > 3000 && s.winner < 0) s.msg = null;
        if (s.winner >= 0) {
            if (s.demo) {
                s.resetT -= dt;
                if (s.resetT <= 0) resetMap(s);
            }
            return;
        }
        if (!s.demo && s.time >= LIMIT_SEC * 1000 - 200) {
            endRound(s, leader(s), 3);
            return;
        }
        s.waveT -= dt;
        if (s.waveT <= 0) {
            s.waveT += WAVE_MS;
            spawnWave(s);
        }
        buildGrid(s);
        stepHeroes(s, dt);
        stepMinions(s, dt);
        stepStructs(s, dt);
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const w = leader(s);
        const out: Record<string, number> = {};
        for (const h of s.heroes) out[h.id] = Math.round(h.pts) + (w === h.team ? WIN_BONUS : w === 2 ? DRAW_BONUS : 0);
        return out;
    },

    alive: () => true,
    over: (s) => !s.demo && s.winner >= 0,

    view(s) {
        const h: number[] = [];
        for (const p of s.heroes) {
            const dead = p.dead > 0;
            h.push(
                Math.round(p.x),
                Math.round(p.y),
                dead ? 0 : Math.max(1, Math.ceil((p.hp / p.mhp) * 100)),
                (dead ? 1 : 0) | (p.dashT > 0 ? 2 : 0) | (p.recall > 0 ? 4 : 0),
                Math.ceil((dead ? p.dead : p.acd) / 100),
            );
        }
        const m: [number[], number[]] = [[], []];
        for (const q of s.minions) {
            if (q.hp <= 0) continue;
            m[q.team]!.push(Math.round(q.x), Math.round(q.y), Math.ceil((q.hp / q.mhp) * 100) * 2 + (q.ranged ? 1 : 0));
        }
        const z: number[] = [];
        for (const sh of s.shots) z.push(sh[0]!, sh[1]!, sh[2]!, sh[3]!, sh[4]!);
        return {
            h,
            m,
            s: s.structs.map((t) => (t.hp > 0 ? Math.max(1, Math.ceil((t.hp / t.mhp) * 100)) : 0)),
            z,
            sd: [Math.round(s.sd[0] / 10), Math.round(s.sd[1] / 10)],
            tl: s.demo ? -1 : Math.max(0, Math.ceil((LIMIT_SEC * 1000 - s.time) / 1000)),
            w: s.winner,
            e: s.msg ? [s.msg.k, s.msg.team, Math.floor((s.time - s.msg.t) / 100)] : 0,
            static: { ver: s.ver, data: makeStatic(s) },
        };
    },

    preview() {
        const avs: Avatar[] = [
            { bg: 2, fg: 11, pat: 1 },
            { bg: 4, fg: 10, pat: 2 },
            { bg: 8, fg: 10, pat: 7 },
            { bg: 1, fg: 11, pat: 3 },
            { bg: 3, fg: 7, pat: 5 },
            { bg: 9, fg: 10, pat: 4 },
            { bg: 10, fg: 6, pat: 6 },
            { bg: 5, fg: 2, pat: 0 },
            { bg: 7, fg: 2, pat: 1 },
            { bg: 0, fg: 10, pat: 2 },
        ];
        const ps: ArenaPlayer[] = avs.map((av, i) => ({ id: `p${i}`, name: "", color: "#fff", av, team: i % 2 }));
        const s = moba.init(4242, ps, false);
        // Everyone heads for the middle lane's front line and brawls there.
        for (let i = 0; i < 560; i++) {
            for (const h of s.heroes) {
                const tx = h.team === 0 ? 1450 + (h.x % 7) * 10 : 1550 - (h.x % 7) * 10;
                const ty = 900 + ((s.heroes.indexOf(h) % 5) - 2) * 50;
                const d = Math.hypot(tx - h.x, ty - h.y);
                moba.input(s, h.id, d > 60 ? { k: "stick", a: Math.atan2(ty - h.y, tx - h.x), m: 1 } : { k: "stick", a: 0, m: 0 });
                if (i % 90 === 45) moba.input(s, h.id, { k: "act" });
            }
            moba.step(s, 50);
        }
        // A red hero mid dash, a blue one heading home.
        const red = s.heroes[0]!;
        red.dashT = 60;
        if (s.heroes[3]!.dead <= 0) s.heroes[3]!.recall = 900;
        // Knock the blue mid outer tower about.
        const blueOuter = s.structs.find((t) => t.lane === 1 && t.team === 1 && t.tier === 0)!;
        blueOuter.hp = Math.round(blueOuter.mhp * 0.45);
        moba.fx(s);
        const v = moba.view(s);
        const { static: st, ...rest } = v;
        // Look at the thick of the mid-lane fight.
        const mid = s.minions.filter((m) => m.lane === 1);
        const cx = mid.length ? mid.reduce((a, m) => a + m.x, 0) / mid.length : 1500;
        return { ...rest, cam: [Math.round(cx), 900], staticData: st!.data as MobaStatic };
    },

    render(ctx, v, { t, me, tile }) {
        const sd = v.staticData;
        clear(ctx, "#0b1310");
        if (!sd) {
            text(ctx, "LOADING", 500, 500, 30, "#fff");
            return;
        }
        const W = sd.w;
        const H = sd.h;
        const ps = sd.p;
        const hv = v.h ?? [];
        const meIdx = me === null ? -1 : ps.findIndex((q) => q[0] === me);
        const myTeam = meIdx >= 0 ? ps[meIdx]![3] : -1;
        const meDead = meIdx >= 0 && ((hv[meIdx * 5 + 3] ?? 0) & 1) === 1;
        let sc = 1;
        let cx: number;
        let cy: number;
        if (meIdx >= 0 && hv.length >= meIdx * 5 + 5) [cx, cy] = camFor(hv[meIdx * 5]!, hv[meIdx * 5 + 1]!, W, H);
        else if (v.cam) [cx, cy] = camFor(v.cam[0], v.cam[1], W, H);
        else {
            sc = Math.min(1000 / W, 1000 / H);
            cx = W / 2;
            cy = H / 2;
        }
        const half = 500 / sc;
        const vis = (x: number, y: number, pad: number) => Math.abs(x - cx) < half + pad && Math.abs(y - cy) < half + pad;

        ctx.save();
        ctx.translate(500, 500);
        ctx.scale(sc, sc);
        ctx.translate(-cx, -cy);

        // Field
        ctx.fillStyle = "#14261e";
        ctx.fillRect(0, 0, W, H);
        if (!tile) {
            ctx.fillStyle = "#172c23";
            for (let gx = 0; gx < W; gx += 200)
                for (let gy = (gx / 200) % 2 ? 0 : 200; gy < H; gy += 400)
                    if (vis(gx + 100, gy + 100, 200)) ctx.fillRect(gx, gy, 200, 200);
        }
        // Bases
        for (let team = 0; team < 2; team++) {
            const [bx, by] = BASE[team]!;
            circle(ctx, bx, by, FOUNT_R + 20, TEAM_DARK[team]!);
            if (!tile) {
                ctx.strokeStyle = TEAM_COL[team] + "55";
                ctx.lineWidth = 6;
                ctx.setLineDash([22, 16]);
                ctx.beginPath();
                ctx.arc(bx, by, FOUNT_R, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
            }
            const [fx, fy] = FOUNT[team]!;
            circle(ctx, fx, fy, 70, TEAM_COL[team] + "33");
        }
        // Lanes
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        const stroke = (l: number[], w: number, c: string) => {
            ctx.strokeStyle = c;
            ctx.lineWidth = w;
            ctx.beginPath();
            for (let i = 0; i + 1 < l.length; i += 2) {
                if (i === 0) ctx.moveTo(l[0]!, l[1]!);
                else ctx.lineTo(l[i]!, l[i + 1]!);
            }
            ctx.stroke();
        };
        for (const l of sd.l) stroke(l, 150, "#3a3326");
        if (!tile) for (const l of sd.l) stroke(l, 110, "#47402f");
        // Trees
        const tr = sd.tr ?? [];
        for (let i = 0; i + 2 < tr.length; i += 3) {
            const x = tr[i]!;
            const y = tr[i + 1]!;
            const r = tr[i + 2]!;
            if (!vis(x, y, r)) continue;
            if (!tile) circle(ctx, x + 6, y + 8, r, "#0a1410");
            circle(ctx, x, y, r, "#1f4a33");
            if (!tile) circle(ctx, x - r * 0.25, y - r * 0.25, r * 0.55, "#2a5e41");
        }

        const bar = (x: number, y: number, w: number, pct: number, col: string) => {
            ctx.fillStyle = "rgba(0,0,0,0.7)";
            ctx.fillRect(x - w / 2 - 2, y - 2, w + 4, 10);
            ctx.fillStyle = col;
            ctx.fillRect(x - w / 2, y, (w * Math.max(0, Math.min(100, pct))) / 100, 6);
        };

        // Structures
        const st = sd.st ?? [];
        const ns = Math.floor(st.length / 5);
        const hpOf = (i: number) => v.s?.[i] ?? 0;
        const findS = (team: number, lane: number, tier: number) => {
            for (let i = 0; i < ns; i++) if (st[i * 5 + 2] === team && st[i * 5 + 3] === lane && st[i * 5 + 4] === tier) return i;
            return -1;
        };
        const prot = (i: number) => {
            const team = st[i * 5 + 2]!;
            const lane = st[i * 5 + 3]!;
            const tier = st[i * 5 + 4]!;
            if (tier === 0) return false;
            if (tier === 1) return hpOf(findS(team, lane, 0)) > 0;
            for (let j = 0; j < ns; j++) if (st[j * 5 + 2] === team && st[j * 5 + 4] === 1 && hpOf(j) <= 0) return false;
            return true;
        };
        for (let i = 0; i < ns; i++) {
            const x = st[i * 5]!;
            const y = st[i * 5 + 1]!;
            const team = st[i * 5 + 2]!;
            const tier = st[i * 5 + 4]!;
            if (!vis(x, y, 120)) continue;
            const hp = hpOf(i);
            const col = TEAM_COL[team]!;
            if (hp <= 0) {
                circle(ctx, x, y, tier === 2 ? 50 : 30, "#2c2a2a");
                circle(ctx, x - 8, y + 4, tier === 2 ? 22 : 12, "#454040");
                continue;
            }
            if (tier === 2) {
                circle(ctx, x, y, C_R + 10, "rgba(0,0,0,0.45)");
                const spin = tile ? 0 : t / 900;
                ctx.save();
                ctx.translate(x, y);
                ctx.rotate(spin);
                ctx.beginPath();
                ctx.moveTo(0, -C_R);
                ctx.lineTo(C_R * 0.7, 0);
                ctx.lineTo(0, C_R);
                ctx.lineTo(-C_R * 0.7, 0);
                ctx.closePath();
                ctx.fillStyle = col;
                ctx.fill();
                ctx.lineWidth = 5;
                ctx.strokeStyle = TEAM_LITE[team]!;
                ctx.stroke();
                ctx.restore();
                circle(ctx, x, y, 14, "#fff");
                bar(x, y - C_R - 26, 120, hp, col);
            } else {
                circle(ctx, x + 4, y + 6, T_R + 4, "rgba(0,0,0,0.45)");
                ctx.fillStyle = "#57586a";
                roundRect(ctx, x - T_R, y - T_R, T_R * 2, T_R * 2, 8);
                ctx.fill();
                ctx.fillStyle = col;
                roundRect(ctx, x - T_R + 8, y - T_R - 22, T_R * 2 - 16, T_R + 10, 6);
                ctx.fill();
                circle(ctx, x, y - 26, 9, TEAM_LITE[team]!);
                bar(x, y - T_R - 40, 74, hp, col);
            }
            if (prot(i) && !tile) {
                ctx.strokeStyle = "rgba(220,240,255,0.35)";
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(x, y, (tier === 2 ? C_R : T_R) + 16, 0, Math.PI * 2);
                ctx.stroke();
            }
        }

        // Minions
        for (let team = 0; team < 2; team++) {
            const arr = v.m?.[team] ?? [];
            const col = TEAM_COL[team]!;
            for (let i = 0; i + 2 < arr.length; i += 3) {
                const x = arr[i]!;
                const y = arr[i + 1]!;
                if (!vis(x, y, 30)) continue;
                const ranged = (arr[i + 2]! & 1) === 1;
                const hp = arr[i + 2]! >> 1;
                ctx.fillStyle = col;
                ctx.strokeStyle = "#0008";
                ctx.lineWidth = 3;
                ctx.beginPath();
                if (ranged) {
                    ctx.moveTo(x, y - 14);
                    ctx.lineTo(x + 12, y);
                    ctx.lineTo(x, y + 14);
                    ctx.lineTo(x - 12, y);
                    ctx.closePath();
                } else ctx.arc(x, y, M_R, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
                if (!tile && hp < 100) {
                    ctx.fillStyle = "#000a";
                    ctx.fillRect(x - 13, y - 23, 26, 5);
                    ctx.fillStyle = TEAM_LITE[team]!;
                    ctx.fillRect(x - 13, y - 23, (26 * hp) / 100, 5);
                }
            }
        }

        // Shots
        const z = v.z ?? [];
        for (let i = 0; i + 4 < z.length; i += 5) {
            const x1 = z[i]!;
            const y1 = z[i + 1]!;
            const x2 = z[i + 2]!;
            const y2 = z[i + 3]!;
            const k = z[i + 4]!;
            if (!vis(x1, y1, 400)) continue;
            const team = k & 1;
            if (k >= 6) {
                ctx.strokeStyle = TEAM_LITE[team]!;
                ctx.lineWidth = 8;
                ctx.beginPath();
                ctx.arc(x1, y1, x2, 0, Math.PI * 2);
                ctx.stroke();
                circle(ctx, x1, y1, x2, TEAM_COL[team] + "33");
                continue;
            }
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            if (k >= 4) {
                ctx.strokeStyle = TEAM_LITE[team]!;
                ctx.lineWidth = 3;
                ctx.stroke();
            } else if (k >= 2) {
                ctx.strokeStyle = TEAM_COL[team]!;
                ctx.lineWidth = 12;
                ctx.stroke();
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = 4;
                ctx.stroke();
                if (!tile) circle(ctx, x2, y2, 16, "#fff8");
            } else {
                ctx.strokeStyle = TEAM_LITE[team]!;
                ctx.lineWidth = 4;
                ctx.stroke();
                circle(ctx, x2, y2, 6, "#fff");
            }
        }

        // Heroes
        const drawHero = (i: number) => {
            const b = i * 5;
            const x = hv[b]!;
            const y = hv[b + 1]!;
            const hp = hv[b + 2]!;
            const fl = hv[b + 3]!;
            const info = ps[i];
            if (!info || !vis(x, y, 80)) return;
            const team = info[3];
            const isMe = i === meIdx;
            if (fl & 1) {
                if (isMe) {
                    ctx.globalAlpha = 0.35;
                    circle(ctx, x, y, H_R, TEAM_COL[team]!);
                    ctx.globalAlpha = 1;
                }
                return;
            }
            if (fl & 2) {
                circle(ctx, x, y, H_R + 18, TEAM_LITE[team] + "55");
            }
            if (fl & 4 && !tile) {
                ctx.strokeStyle = "#aef";
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.arc(x, y, H_R + 16 + Math.sin(t / 80) * 4, 0, Math.PI * 2);
                ctx.stroke();
            }
            // team ring
            ctx.lineWidth = 7;
            ctx.strokeStyle = TEAM_COL[team]!;
            ctx.beginPath();
            ctx.arc(x, y, H_R + 6, 0, Math.PI * 2);
            ctx.stroke();
            // badge body
            ctx.fillStyle = avatarFill(ctx, info[2], 14);
            ctx.beginPath();
            ctx.arc(x, y, H_R, 0, Math.PI * 2);
            ctx.fill();
            ctx.lineWidth = 3;
            ctx.strokeStyle = avatarAccent(info[2]);
            ctx.stroke();
            if (isMe) {
                const k = tile ? 2 : 1;
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = 4 * k;
                ctx.beginPath();
                ctx.arc(x, y, H_R + 16 * k + (tile ? 0 : Math.sin(t / 130) * 3), 0, Math.PI * 2);
                ctx.stroke();
                ctx.fillStyle = "#fff";
                ctx.beginPath();
                ctx.moveTo(x, y - H_R - 34 * k);
                ctx.lineTo(x - 12 * k, y - H_R - 52 * k);
                ctx.lineTo(x + 12 * k, y - H_R - 52 * k);
                ctx.closePath();
                ctx.fill();
            }
            bar(x, y - H_R - 22, 56, hp, isMe ? "#7dff6a" : team === myTeam ? "#4be0a0" : TEAM_COL[team]!);
        };
        const nh = Math.min(ps.length, Math.floor(hv.length / 5));
        for (let i = 0; i < nh; i++) if (i !== meIdx) drawHero(i);
        if (meIdx >= 0 && meIdx < nh) drawHero(meIdx);
        ctx.restore();

        // ------------------------------------------------ HUD
        ctx.fillStyle = "rgba(6,9,14,0.78)";
        ctx.fillRect(0, 0, 1000, tile ? 90 : 76);
        const tl = v.tl ?? -1;
        const clock = tl < 0 ? "PRACTICE" : `${Math.floor(tl / 60)}:${String(tl % 60).padStart(2, "0")}`;
        text(ctx, clock, 500, tile ? 34 : 26, tile ? 44 : (tl < 0 ? 20 : 28), tl >= 0 && tl <= 20 ? "#ffd84d" : "#fff");
        const [d0, d1] = v.sd ?? [0, 0];
        const tot = d0 + d1;
        const frac = tot > 0 ? d0 / tot : 0.5;
        const bw = tile ? 600 : 360;
        const bx0 = 500 - bw / 2;
        const byy = tile ? 66 : 54;
        ctx.fillStyle = TEAM_COL[1]!;
        ctx.fillRect(bx0, byy, bw, tile ? 16 : 12);
        ctx.fillStyle = TEAM_COL[0]!;
        ctx.fillRect(bx0, byy, bw * frac, tile ? 16 : 12);
        ctx.fillStyle = "#fff";
        ctx.fillRect(bx0 + bw * frac - 2, byy - 3, 4, tile ? 22 : 18);
        if (!tile) {
            // towers left per team
            for (let team = 0; team < 2; team++) {
                let alive = 0;
                let total = 0;
                for (let i = 0; i < ns; i++)
                    if (st[i * 5 + 2] === team && st[i * 5 + 4]! < 2) {
                        total++;
                        if (hpOf(i) > 0) alive++;
                    }
                const x0 = team === 0 ? 24 : 976;
                text(ctx, TEAM_NAME[team]!, x0, 24, 20, TEAM_COL[team]!, team === 0 ? "left" : "right");
                for (let k = 0; k < total; k++) {
                    const x = team === 0 ? 30 + k * 22 : 970 - k * 22;
                    ctx.fillStyle = k < alive ? TEAM_COL[team]! : "#333";
                    ctx.fillRect(x - 8, 46, 16, 18);
                }
            }
            if (myTeam >= 0) {
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = 3;
                if (myTeam === 0) ctx.strokeRect(14, 8, 110, 30);
                else ctx.strokeRect(876, 8, 110, 30);
            }
        }

        // Minimap
        if (!tile) {
            const mw = 264;
            const k = mw / W;
            const mh = H * k;
            const mx = 1000 - mw - 14;
            const my = 1000 - mh - 14;
            ctx.fillStyle = "rgba(8,14,12,0.85)";
            ctx.fillRect(mx - 4, my - 4, mw + 8, mh + 8);
            ctx.save();
            ctx.translate(mx, my);
            ctx.scale(k, k);
            ctx.fillStyle = "#1a3127";
            ctx.fillRect(0, 0, W, H);
            for (let team = 0; team < 2; team++) circle(ctx, BASE[team]![0], BASE[team]![1], FOUNT_R, TEAM_DARK[team]!);
            for (const l of sd.l) stroke(l, 70, "#5a5040");
            for (let i = 0; i < ns; i++) {
                const tier = st[i * 5 + 4]!;
                const alive = hpOf(i) > 0;
                const s2 = tier === 2 ? 110 : 70;
                ctx.fillStyle = alive ? TEAM_COL[st[i * 5 + 2]!]! : "#444";
                ctx.fillRect(st[i * 5]! - s2 / 2, st[i * 5 + 1]! - s2 / 2, s2, s2);
            }
            for (let i = 0; i < nh; i++) {
                if (hv[i * 5 + 3]! & 1) continue;
                const info = ps[i]!;
                circle(ctx, hv[i * 5]!, hv[i * 5 + 1]!, i === meIdx ? 70 : 45, i === meIdx ? "#fff" : TEAM_LITE[info[3]]!);
            }
            if (sc === 1) {
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = 14;
                ctx.strokeRect(cx - 500, cy - 500, 1000, 1000);
            }
            ctx.restore();
        }

        // My ability + badge
        if (meIdx >= 0 && meIdx < nh) {
            const info = ps[meIdx]!;
            const cdT = meDead ? 0 : hv[meIdx * 5 + 4]!;
            if (!tile) {
                drawAvatar(ctx, info[2], 50, 950, 30);
                ctx.lineWidth = 5;
                ctx.strokeStyle = TEAM_COL[info[3]]!;
                ctx.beginPath();
                ctx.arc(50, 950, 34, 0, Math.PI * 2);
                ctx.stroke();
                const ready = cdT <= 0;
                circle(ctx, 140, 940, 40, ready ? TEAM_COL[info[3]]! : "#333a");
                if (!ready) {
                    ctx.strokeStyle = "#fff";
                    ctx.lineWidth = 6;
                    ctx.beginPath();
                    ctx.arc(140, 940, 40, -Math.PI / 2, -Math.PI / 2 + (1 - cdT / (DASH_CD / 100)) * Math.PI * 2);
                    ctx.stroke();
                }
                text(ctx, ready ? "DASH" : String(Math.ceil(cdT / 10)), 140, 940, ready ? 14 : 24, "#fff");
            }
        }

        // Dead overlay
        if (meDead && (v.w ?? -1) < 0) {
            ctx.fillStyle = "rgba(0,0,0,0.45)";
            ctx.fillRect(0, 0, 1000, 1000);
            const secs = Math.max(1, Math.ceil(hv[meIdx * 5 + 4]! / 10));
            text(ctx, "KNOCKED OUT", 500, 430, tile ? 70 : 46, "#ff8a8a", "center", tile ? 0 : 12);
            text(ctx, `BACK IN ${secs}`, 500, 520, tile ? 90 : 60, "#fff", "center", tile ? 0 : 10);
        }

        // Event flash
        const ev = v.e;
        if (ev && (v.w ?? -1) < 0) {
            const [k, team, age] = ev as number[];
            const msg = k === 1 ? `${TEAM_NAME[team!]} TOWER DOWN!` : `${TEAM_NAME[team!]} CORE DOWN!`;
            const a = Math.max(0, Math.min(1, (30 - age!) / 6));
            ctx.globalAlpha = a;
            ctx.fillStyle = "rgba(0,0,0,0.55)";
            ctx.fillRect(0, 110, 1000, 74);
            text(ctx, msg, 500, 147, tile ? 56 : 36, TEAM_COL[team!] ?? "#fff", "center", tile ? 0 : 14);
            ctx.globalAlpha = 1;
        }

        // End banner
        const w = v.w ?? -1;
        if (w >= 0) {
            const title = myTeam >= 0 ? (w === 2 ? "DRAW" : w === myTeam ? "YOU WIN" : "DEFEAT") : w === 2 ? "DRAW" : `${TEAM_NAME[w]} WINS`;
            const col = w === 2 ? "#fff" : myTeam >= 0 ? (w === myTeam ? "#ffe066" : "#ff6a6a") : TEAM_COL[w]!;
            ctx.fillStyle = "rgba(0,0,0,0.7)";
            ctx.fillRect(0, 380, 1000, 240);
            text(ctx, title, 500, 470, tile ? 110 : 90, col, "center", tile ? 0 : 24);
            const sub = ev && (ev as number[])[0] === 3 ? "TIME! MOST TOWER DAMAGE" : "CORE DESTROYED";
            text(ctx, sub, 500, 565, tile ? 44 : 26, "#fff");
        }
        if (!tile) scanlines(ctx, 0.05);
    },
};
