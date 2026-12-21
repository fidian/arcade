// Vector duel: wireframe ships in glowing line art. Rotate, thrust with inertia, shoot,
// wrap around the edges. A hungry star (or four, in a big sky) pulls everyone in, and
// drifting rocks split when shot. The size of space grows with the number of players;
// when it is bigger than the screen the camera follows you and a minimap shows the rest.
import { AVATAR_COLORS, avatarAccent, avatarFill, drawAvatar, type Avatar } from "../../avatar";
import { clear, text } from "../../draw";
import { Rng } from "../../rng";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";

// ------------------------------------------------------------------ tuning

const TURN = 4.6; // rad/s
const ACC = 400; // px/s² at full thrust
const VMAX = 480; // px/s
const DRAG = 0.22; // 1/s (a little friction keeps it playable on a phone)
const BRAKE = 2.4; // 1/s extra drag while "down" is held
const G = 3.4e6; // star pull: a = G / r²
const G_RANGE2 = 720 * 720;
const STAR_R = 26; // touching the star = death
const SHIP_R = 17;
const BUL_V = 640;
const BUL_MS = 1000;
const FIRE_CD = 170;
const MAX_BUL = 4; // per player
const BUL_CAP = 200; // whole game
const ROCK_R = [44, 25, 13] as const;
const ROCK_PTS = [10, 20, 30] as const;
const ROCK_CAP = 48;
const ROCK_EVERY = 2500; // ms between rock refills
const DEAD_MS = 900; // explosion shown
const RESPAWN_MS = 1500;
const INV_MS = 2500; // spawn protection
const HYPER_MS = 600;
const HYPER_CD = 4000;
const LIVES = 3;
const KILL_PTS = 100;
const SURV_PTS = 2; // per second in play
const STICK_AIM = 0.15; // stick magnitude that starts steering
const STICK_THRUST = 0.45; // ...and thrusting
const MIN_W = 1000;
const MAX_W = 4000;

// Key bits
const K_L = 1;
const K_R = 2;
const K_U = 4;
const K_D = 8;
const KEY_BIT = { left: K_L, right: K_R, up: K_U, down: K_D } as const;

/** Side of the square world for n players: ∝ sqrt(n), 1000 up to 3 players, 4000 max. */
export function worldSize(n: number): number {
    const w = Math.round((1000 * Math.sqrt(Math.max(1, n) / 3)) / 50) * 50;
    return Math.max(MIN_W, Math.min(MAX_W, w));
}

/** Star positions for a world size (one in the middle, four in a big sky). */
export function starsFor(W: number): [number, number][] {
    if (W < 2000) return [[W / 2, W / 2]];
    const a = W / 4;
    const b = (W * 3) / 4;
    return [
        [a, a],
        [b, a],
        [a, b],
        [b, b],
    ];
}

/** Shortest wrapped delta in [-W/2, W/2). */
function wd(d: number, W: number): number {
    const h = W / 2;
    if (d >= h) return d - W;
    if (d < -h) return d + W;
    return d;
}

function wrap(x: number, W: number): number {
    if (x < 0) return (x % W) + W;
    if (x >= W) return x % W;
    return x;
}

function angDiff(to: number, from: number): number {
    let d = (to - from) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
}

/** Squared distance from the origin to segment (x0,y0)-(x1,y1). */
function segD2(x0: number, y0: number, x1: number, y1: number): number {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? -(x0 * dx + y0 * dy) / l2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;
    return cx * cx + cy * cy;
}

// ------------------------------------------------------------------ state

interface Ship {
    id: string;
    color: string;
    av: Avatar;
    x: number;
    y: number;
    vx: number;
    vy: number;
    px: number; // position before this tick's move
    py: number;
    a: number; // facing, radians
    st: 0 | 1 | 2; // flying, dead (waiting), out
    deadT: number;
    hyp: number; // ms left in hyperspace (hidden)
    hcd: number;
    inv: number;
    cd: number;
    fire: boolean;
    keys: number;
    sa: number;
    sm: number;
    thr: number;
    thrSnd: number;
    lives: number;
    kills: number;
    rockPts: number;
    surv: number; // ms in play
}

interface Bullet {
    o: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    px: number;
    py: number;
    life: number;
}

interface Rock {
    x: number;
    y: number;
    vx: number;
    vy: number;
    px: number;
    py: number;
    z: number; // 0 big, 1 medium, 2 small
    sh: number; // shape 0..7
    dead: boolean;
}

interface Boom {
    x: number;
    y: number;
    t: number;
    k: number; // >= 0 ship (player index at the time), -1 rock dust, -2 warp
    id: string;
}

export interface SpaceState {
    rng: Rng;
    demo: boolean;
    W: number;
    stars: [number, number][];
    ps: Ship[];
    bs: Bullet[];
    rocks: Rock[];
    booms: Boom[];
    time: number;
    rockT: number;
    started: number;
    ver: number;
    fx: { p?: string; s: string }[];
    boomed: boolean;
}

// ------------------------------------------------------------------ view

/** Per player: [x, y, angle 0..63, st, thrust, lives, score]. st: 0 fly, 1 shielded, 2 exploding, 3 hidden, 4 out. */
export type PV = [number, number, number, number, number, number, number];

export interface SpaceStatic {
    /** id, badge color, badge [bg, fg, pat] (same order as view.p). */
    n: [string, string, [number, number, number]][];
}

export interface SpaceView {
    W: number;
    d: number; // 1 = practice
    p: PV[];
    b: number[]; // bullets flat [x, y, owner idx]
    r: number[]; // rocks flat [x, y, size*8+shape]
    e: number[]; // effects flat [x, y, age tenths, kind]
    staticData?: SpaceStatic;
}

const sounds: SoundTable = {
    shot: [{ f: 1400, to: 380, d: 0.09, w: "square", v: 0.1 }],
    thrust: [{ f: 140, to: 90, d: 0.22, noise: true, v: 0.07 }],
    boom: [
        { f: 300, to: 40, d: 0.5, noise: true, v: 0.3 },
        { f: 120, to: 40, d: 0.4, w: "sawtooth", v: 0.15 },
    ],
    rock: [{ f: 220, to: 60, d: 0.18, noise: true, v: 0.18 }],
    hyper: [
        { f: 200, to: 1800, d: 0.18, w: "sine", v: 0.2 },
        { f: 1800, to: 300, d: 0.25, w: "sine", v: 0.15, at: 0.2 },
    ],
    kill: [
        { f: 880, d: 0.06, w: "triangle", v: 0.25 },
        { f: 1320, d: 0.14, w: "triangle", v: 0.25, at: 0.06 },
    ],
    die: [{ f: 500, to: 70, d: 0.7, w: "sawtooth", v: 0.2 }],
    spawn: [{ f: 300, to: 900, d: 0.2, w: "triangle", v: 0.15 }],
    out: [
        { f: 392, d: 0.18, w: "triangle", v: 0.2 },
        { f: 294, d: 0.18, w: "triangle", v: 0.2, at: 0.18 },
        { f: 196, d: 0.4, w: "triangle", v: 0.2, at: 0.36 },
    ],
};

// ------------------------------------------------------------------ logic

function newShip(p: ArenaPlayer): Ship {
    const av: Avatar = p.av && typeof p.av === "object" ? p.av : { bg: 10, fg: 0, pat: 0 };
    return {
        id: p.id,
        color: typeof p.color === "string" ? p.color : (AVATAR_COLORS[av.bg] ?? "#fff"),
        av: { bg: av.bg | 0, fg: av.fg | 0, pat: av.pat | 0 },
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        px: 0,
        py: 0,
        a: 0,
        st: 0,
        deadT: 0,
        hyp: 0,
        hcd: 0,
        inv: 0,
        cd: 0,
        fire: false,
        keys: 0,
        sa: 0,
        sm: 0,
        thr: 0,
        thrSnd: 0,
        lives: LIVES,
        kills: 0,
        rockPts: 0,
        surv: 0,
    };
}

function score(p: Ship): number {
    return p.kills * KILL_PTS + p.rockPts + Math.floor(p.surv / 1000) * SURV_PTS;
}

function flying(p: Ship): boolean {
    return p.st === 0 && p.hyp <= 0;
}

/** A spot far from ships, stars and rocks (best of a few random tries). */
function safeSpot(s: SpaceState, tries = 10): [number, number] {
    const W = s.W;
    let best: [number, number] = [s.rng.next() * W, s.rng.next() * W];
    let bestD = -1;
    for (let i = 0; i < tries; i++) {
        const x = s.rng.next() * W;
        const y = s.rng.next() * W;
        let m = 1e12;
        for (const [sx, sy] of s.stars) {
            const dx = wd(sx - x, W);
            const dy = wd(sy - y, W);
            m = Math.min(m, Math.max(0, Math.sqrt(dx * dx + dy * dy) - 160) ** 2 * 1.5);
        }
        for (const q of s.ps) {
            if (!flying(q)) continue;
            const dx = wd(q.x - x, W);
            const dy = wd(q.y - y, W);
            const d2 = dx * dx + dy * dy;
            if (d2 < m) m = d2;
        }
        for (const r of s.rocks) {
            const dx = wd(r.x - x, W);
            const dy = wd(r.y - y, W);
            const d = Math.max(0, Math.sqrt(dx * dx + dy * dy) - ROCK_R[r.z]!);
            if (d * d < m) m = d * d;
        }
        if (m > bestD) {
            bestD = m;
            best = [x, y];
        }
    }
    return best;
}

function nearestStarAngle(s: SpaceState, x: number, y: number): number {
    let bd = 1e12;
    let a = 0;
    for (const [sx, sy] of s.stars) {
        const dx = wd(x - sx, s.W);
        const dy = wd(y - sy, s.W);
        const d = dx * dx + dy * dy;
        if (d < bd) {
            bd = d;
            a = Math.atan2(dy, dx);
        }
    }
    return a;
}

function spawn(s: SpaceState, p: Ship) {
    const [x, y] = safeSpot(s);
    p.x = p.px = x;
    p.y = p.py = y;
    p.vx = p.vy = 0;
    p.a = nearestStarAngle(s, x, y); // face away from the star
    p.st = 0;
    p.deadT = 0;
    p.hyp = 0;
    p.inv = INV_MS;
    p.cd = 0;
    p.fire = false;
    p.thr = 0;
}

function addRock(s: SpaceState, z: number, x: number, y: number, a: number) {
    const sp = [[30, 70], [60, 110], [90, 150]][z]!;
    const v = s.rng.range(sp[0]!, sp[1]!);
    s.rocks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, px: x, py: y, z, sh: s.rng.int(8), dead: false });
}

function rockTarget(n: number): number {
    return Math.max(3, Math.min(20, 3 + Math.floor(n / 2)));
}

function boom(s: SpaceState, x: number, y: number, k: number, id = "") {
    s.booms.push({ x, y, t: s.time, k, id });
    if (s.booms.length > 24) s.booms.shift();
}

function kill(s: SpaceState, p: Ship, killer: Ship | null) {
    if (p.st !== 0) return;
    boom(s, p.x, p.y, 0, p.id);
    if (!s.boomed) s.fx.push({ s: "boom" });
    s.boomed = true;
    s.fx.push({ p: p.id, s: "die" });
    p.deadT = 0;
    p.thr = 0;
    p.hyp = 0;
    p.fire = false;
    if (!s.demo) p.lives = Math.max(0, p.lives - 1);
    if (!s.demo && p.lives <= 0) {
        p.st = 2;
        s.fx.push({ p: p.id, s: "out" });
    } else p.st = 1;
    if (killer && killer !== p) {
        killer.kills++;
        s.fx.push({ p: killer.id, s: "kill" });
    }
}

function breakRock(s: SpaceState, r: Rock, by: Ship | null, add: Rock[]) {
    r.dead = true;
    boom(s, r.x, r.y, -1);
    if (by) {
        by.rockPts += ROCK_PTS[r.z]!;
        s.fx.push({ p: by.id, s: "rock" });
    }
    if (r.z >= 2) return;
    const base = Math.atan2(r.vy, r.vx);
    for (const side of [-1, 1]) {
        if (s.rocks.length + add.length >= ROCK_CAP) break;
        const a = base + side * s.rng.range(0.4, 1.1);
        const z = r.z + 1;
        const sp = [[30, 70], [60, 110], [90, 150]][z]!;
        const v = s.rng.range(sp[0]!, sp[1]!);
        add.push({
            x: r.x,
            y: r.y,
            vx: Math.cos(a) * v,
            vy: Math.sin(a) * v,
            px: r.x,
            py: r.y,
            z,
            sh: s.rng.int(8),
            dead: false,
        });
    }
}

function resize(s: SpaceState, W: number) {
    if (W === s.W) return;
    s.W = W;
    s.stars = starsFor(W);
    const fix = (o: { x: number; y: number; px: number; py: number }) => {
        o.x = o.px = wrap(o.x, W);
        o.y = o.py = wrap(o.y, W);
    };
    s.ps.forEach(fix);
    s.bs.forEach(fix);
    s.rocks.forEach(fix);
}

function physics(s: SpaceState, dt: number) {
    const W = s.W;
    const sec = dt / 1000;
    const drag = Math.exp(-DRAG * sec);
    const brake = Math.exp(-BRAKE * sec);
    const stars = s.stars;

    // Ships: controls, gravity, motion, firing.
    for (const p of s.ps) {
        p.px = p.x;
        p.py = p.y;
        if (!flying(p)) {
            p.thr = 0;
            continue;
        }
        let thr = 0;
        if (p.keys) {
            const turn = (p.keys & K_R ? 1 : 0) - (p.keys & K_L ? 1 : 0);
            p.a += turn * TURN * sec;
            if (p.keys & K_U) thr = 1;
        } else if (p.sm > STICK_AIM) {
            const d = angDiff(p.sa, p.a);
            const stp = TURN * sec;
            p.a = Math.abs(d) <= stp ? p.sa : p.a + Math.sign(d) * stp;
            if (p.sm >= STICK_THRUST && Math.abs(d) < 0.9) thr = Math.min(1, (p.sm - 0.25) / 0.5);
        }
        p.a = angDiff(p.a, 0);
        p.thr = thr;
        let ax = 0;
        let ay = 0;
        if (thr > 0) {
            ax += Math.cos(p.a) * ACC * thr;
            ay += Math.sin(p.a) * ACC * thr;
            p.thrSnd -= dt;
            if (p.thrSnd <= 0) {
                s.fx.push({ p: p.id, s: "thrust" });
                p.thrSnd = 220;
            }
        } else p.thrSnd = 0;
        for (const st of stars) {
            const dx = wd(st[0] - p.x, W);
            const dy = wd(st[1] - p.y, W);
            const r2 = dx * dx + dy * dy;
            if (r2 > G_RANGE2) continue;
            const r = Math.sqrt(r2) || 1;
            const g = G / Math.max(r2, 2500);
            ax += (dx / r) * g;
            ay += (dy / r) * g;
        }
        p.vx = (p.vx + ax * sec) * drag;
        p.vy = (p.vy + ay * sec) * drag;
        if (p.keys & K_D) {
            p.vx *= brake;
            p.vy *= brake;
        }
        const sp = Math.hypot(p.vx, p.vy);
        if (sp > VMAX) {
            p.vx *= VMAX / sp;
            p.vy *= VMAX / sp;
        }
        p.x = wrap(p.x + p.vx * sec, W);
        p.y = wrap(p.y + p.vy * sec, W);

        if (p.fire) {
            p.fire = false;
            if (p.cd <= 0 && s.bs.length < BUL_CAP) {
                let mine = 0;
                for (const b of s.bs) if (b.o === p.id) mine++;
                if (mine < MAX_BUL) {
                    const c = Math.cos(p.a);
                    const sn = Math.sin(p.a);
                    const bx = wrap(p.x + c * 26, W);
                    const by = wrap(p.y + sn * 26, W);
                    s.bs.push({ o: p.id, x: bx, y: by, px: bx, py: by, vx: p.vx + c * BUL_V, vy: p.vy + sn * BUL_V, life: BUL_MS });
                    p.cd = FIRE_CD;
                    p.inv = 0; // shooting drops the spawn shield
                    s.fx.push({ p: p.id, s: "shot" });
                }
            }
        }
    }

    for (const b of s.bs) {
        b.px = b.x;
        b.py = b.y;
        b.x = wrap(b.x + b.vx * sec, W);
        b.y = wrap(b.y + b.vy * sec, W);
        b.life -= dt;
    }
    for (const r of s.rocks) {
        r.px = r.x;
        r.py = r.y;
        r.x = wrap(r.x + r.vx * sec, W);
        r.y = wrap(r.y + r.vy * sec, W);
    }
}

function collide(s: SpaceState) {
    const W = s.W;
    const ps = s.ps;
    const n = ps.length;
    const added: Rock[] = [];
    let byId: Map<string, Ship> | null = null;
    const owner = (id: string) => {
        byId ??= new Map(ps.map((p) => [p.id, p]));
        return byId.get(id) ?? null;
    };

    // Bullets vs ships and rocks (swept, relative motion).
    const hitR2 = (SHIP_R + 2) * (SHIP_R + 2);
    for (const b of s.bs) {
        if (b.life <= 0) continue;
        let hit = false;
        for (let i = 0; i < n; i++) {
            const q = ps[i]!;
            if (q.st !== 0 || q.hyp > 0 || q.id === b.o) continue;
            const x1 = wd(b.x - q.x, W);
            if (x1 > 90 || x1 < -90) continue;
            const y1 = wd(b.y - q.y, W);
            if (y1 > 90 || y1 < -90) continue;
            const x0 = wd(b.px - q.px, W);
            const y0 = wd(b.py - q.py, W);
            if (segD2(x0, y0, x1, y1) > hitR2) continue;
            if (q.inv > 0) continue; // shielded: bullets pass through
            kill(s, q, owner(b.o));
            hit = true;
            break;
        }
        if (hit) {
            b.life = 0;
            continue;
        }
        for (const r of s.rocks) {
            if (r.dead) continue;
            const rr = ROCK_R[r.z]! + 2;
            const x1 = wd(b.x - r.x, W);
            if (x1 > 100 || x1 < -100) continue;
            const y1 = wd(b.y - r.y, W);
            if (y1 > 100 || y1 < -100) continue;
            const x0 = wd(b.px - r.px, W);
            const y0 = wd(b.py - r.py, W);
            if (segD2(x0, y0, x1, y1) > rr * rr) continue;
            breakRock(s, r, owner(b.o), added);
            b.life = 0;
            break;
        }
    }

    // Ships vs stars, rocks, ships.
    for (let i = 0; i < n; i++) {
        const p = ps[i]!;
        if (!flying(p)) continue;
        for (const st of s.stars) {
            const dx = wd(st[0] - p.x, W);
            const dy = wd(st[1] - p.y, W);
            if (dx * dx + dy * dy < (STAR_R + SHIP_R - 4) ** 2) {
                kill(s, p, null);
                break;
            }
        }
        if (p.st !== 0 || p.inv > 0) continue;
        for (const r of s.rocks) {
            if (r.dead) continue;
            const rr = ROCK_R[r.z]! + SHIP_R - 4;
            const dx = wd(r.x - p.x, W);
            if (dx > rr || dx < -rr) continue;
            const dy = wd(r.y - p.y, W);
            if (dx * dx + dy * dy > rr * rr) continue;
            breakRock(s, r, null, added);
            kill(s, p, null);
            break;
        }
        if (p.st !== 0) continue;
        const cr = SHIP_R * 2 - 6;
        for (let j = i + 1; j < n; j++) {
            const q = ps[j]!;
            if (!flying(q) || q.inv > 0) continue;
            const dx = wd(q.x - p.x, W);
            if (dx > cr || dx < -cr) continue;
            const dy = wd(q.y - p.y, W);
            if (dx * dx + dy * dy > cr * cr) continue;
            kill(s, p, null);
            kill(s, q, null);
            break;
        }
    }

    if (s.bs.some((b) => b.life <= 0)) s.bs = s.bs.filter((b) => b.life > 0);
    if (added.length || s.rocks.some((r) => r.dead)) s.rocks = s.rocks.filter((r) => !r.dead).concat(added);
}

function refillRocks(s: SpaceState) {
    if (s.rocks.length >= rockTarget(s.ps.length) || s.rocks.length >= ROCK_CAP) return;
    const want = rockTarget(s.ps.length);
    for (let i = s.rocks.length < want / 2 ? 2 : 1; i > 0 && s.rocks.length < ROCK_CAP; i--) {
        const [x, y] = safeSpot(s, 6);
        addRock(s, 0, x, y, s.rng.next() * Math.PI * 2);
    }
}

function warp(s: SpaceState, p: Ship) {
    let x = 0;
    let y = 0;
    for (let i = 0; i < 6; i++) {
        x = s.rng.next() * s.W;
        y = s.rng.next() * s.W;
        let ok = true;
        for (const [sx, sy] of s.stars) {
            const dx = wd(sx - x, s.W);
            const dy = wd(sy - y, s.W);
            if (dx * dx + dy * dy < 160 * 160) ok = false;
        }
        if (ok) break;
    }
    p.x = p.px = x;
    p.y = p.py = y;
    p.vx *= 0.3;
    p.vy *= 0.3;
    boom(s, x, y, -2);
}

function view(s: SpaceState): SpaceView & { static: { ver: number; data: SpaceStatic } } {
    const idx = new Map<string, number>();
    s.ps.forEach((p, i) => idx.set(p.id, i));
    const p: PV[] = s.ps.map((q) => {
        let st: number;
        if (q.st === 2) st = q.deadT < DEAD_MS ? 2 : 4;
        else if (q.st === 1) st = q.deadT < DEAD_MS ? 2 : 3;
        else if (q.hyp > 0) st = 3;
        else st = q.inv > 0 ? 1 : 0;
        const a = (Math.round((q.a / (Math.PI * 2)) * 64) + 64) & 63;
        return [Math.round(q.x), Math.round(q.y), a, st, q.thr > 0 ? 1 : 0, s.demo ? 0 : q.lives, score(q)];
    });
    const b: number[] = [];
    for (const x of s.bs) b.push(Math.round(x.x), Math.round(x.y), idx.get(x.o) ?? 0);
    const r: number[] = [];
    for (const x of s.rocks) r.push(Math.round(x.x), Math.round(x.y), x.z * 8 + x.sh);
    const e: number[] = [];
    for (const x of s.booms) {
        const age = Math.floor((s.time - x.t) / 100);
        if (age > 9) continue;
        const k = x.k >= 0 ? (idx.get(x.id) ?? -1) : x.k;
        e.push(Math.round(x.x), Math.round(x.y), age, k);
    }
    return {
        W: s.W,
        d: s.demo ? 1 : 0,
        p,
        b,
        r,
        e,
        static: {
            ver: s.ver,
            data: { n: s.ps.map((q) => [q.id, q.color, [q.av.bg, q.av.fg, q.av.pat]]) },
        },
    };
}

// ------------------------------------------------------------------ drawing

// Ship hull, nose along +x. An original swept "arrowhead with tail fins".
const HULL: [number, number][] = [
    [21, 0],
    [-3, -7],
    [-13, -16],
    [-9, -4],
    [-9, 4],
    [-13, 16],
    [-3, 7],
];
const COCKPIT: [number, number][] = [
    [9, 0],
    [2, -3],
    [-2, 0],
    [2, 3],
];

// Rock outlines: 8 shapes x 11 radius factors (immutable, built once).
const ROCK_SHAPES: number[][] = (() => {
    const g = new Rng(90210);
    return Array.from({ length: 8 }, () => Array.from({ length: 11 }, () => 0.72 + g.next() * 0.34));
})();

// Background star field in screen space (immutable).
const DUST: [number, number, number][] = (() => {
    const g = new Rng(4242);
    return Array.from({ length: 70 }, () => [g.next() * 1000, g.next() * 1000, 0.2 + g.next() * 0.6] as [number, number, number]);
})();

/** Dark badge colors would vanish on black: lift them. */
function lit(c: string): string {
    return c === "#3a3a4a" || c === "#000000" ? "#a0a0c0" : c;
}

function accentOf(av: Avatar, color: string): string {
    return av.pat === 0 ? lit(color) : lit(avatarAccent(av));
}

function poly(ctx: CanvasRenderingContext2D, pts: [number, number][]) {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
        const [x, y] = pts[i]!;
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
    }
    ctx.closePath();
}

function drawShip(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    a: number,
    sc: number,
    color: string,
    av: Avatar,
    thr: boolean,
    bright: boolean,
    tile: boolean,
    t: number,
) {
    const col = lit(color);
    const acc = accentOf(av, color);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.scale(sc * 1.3, sc * 1.3);
    ctx.lineJoin = "round";
    if (thr) {
        const f = 10 + ((Math.floor(t / 40) * 7) % 9);
        ctx.beginPath();
        ctx.moveTo(-9, -4);
        ctx.lineTo(-9 - f, 0);
        ctx.lineTo(-9, 4);
        ctx.strokeStyle = acc;
        ctx.lineWidth = tile ? 4 : 2.5;
        ctx.stroke();
    }
    poly(ctx, HULL);
    ctx.globalAlpha = tile ? 0.9 : 0.6;
    ctx.fillStyle = tile ? col : avatarFill(ctx, av, 9);
    ctx.fill();
    ctx.globalAlpha = 1;
    if (!tile) {
        ctx.strokeStyle = col;
        ctx.globalAlpha = bright ? 0.45 : 0.25;
        ctx.lineWidth = bright ? 9 : 7;
        ctx.stroke();
        ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = bright ? "#ffffff" : col;
    ctx.lineWidth = tile ? 4 : bright ? 2.6 : 2.2;
    ctx.stroke();
    if (!tile) {
        poly(ctx, COCKPIT);
        ctx.strokeStyle = acc;
        ctx.lineWidth = 1.6;
        ctx.stroke();
    }
    ctx.restore();
}

function drawStar(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, t: number, tile: boolean) {
    const rays = 12;
    const spin = t / 2600;
    ctx.save();
    ctx.translate(x, y);
    ctx.lineCap = "round";
    if (!tile) {
        for (let i = 3; i >= 1; i--) {
            ctx.beginPath();
            ctx.arc(0, 0, (STAR_R + i * 14) * k, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(255,150,60,${0.05 * (4 - i)})`;
            ctx.fill();
        }
    }
    ctx.strokeStyle = "#ffe9a8";
    ctx.lineWidth = (tile ? 5 : 2.5) * Math.max(0.6, k);
    ctx.beginPath();
    for (let i = 0; i < rays; i++) {
        const ang = spin * (i % 2 ? 1 : -1.4) + (i / rays) * Math.PI * 2;
        const len = (STAR_R + 6 + Math.sin(t / 90 + i * 2.1) * 8 + (i % 2 ? 0 : 10)) * k;
        ctx.moveTo(Math.cos(ang) * 5 * k, Math.sin(ang) * 5 * k);
        ctx.lineTo(Math.cos(ang) * len, Math.sin(ang) * len);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 7 * Math.max(0.6, k), 0, Math.PI * 2);
    ctx.fillStyle = "#fff6dc";
    ctx.fill();
    ctx.restore();
}

function drawRock(ctx: CanvasRenderingContext2D, x: number, y: number, z: number, sh: number, k: number, t: number, tile: boolean) {
    const shape = ROCK_SHAPES[sh & 7]!;
    const R = (ROCK_R[z] ?? 13) * k;
    const rot = (t / 1000) * (((sh % 3) - 1) * 0.5 + 0.25);
    ctx.beginPath();
    for (let i = 0; i < shape.length; i++) {
        const ang = rot + (i / shape.length) * Math.PI * 2;
        const rr = R * shape[i]!;
        const px = x + Math.cos(ang) * rr;
        const py = y + Math.sin(ang) * rr;
        if (i) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
    }
    ctx.closePath();
    if (!tile) {
        ctx.strokeStyle = "rgba(150,200,255,0.18)";
        ctx.lineWidth = 7;
        ctx.stroke();
    }
    ctx.strokeStyle = "#9fd0ff";
    ctx.lineWidth = tile ? 4 : 2;
    ctx.stroke();
}

function drawEffect(ctx: CanvasRenderingContext2D, x: number, y: number, age: number, kind: number, col: string, k: number, tile: boolean) {
    const f = Math.min(1, age / 9);
    ctx.save();
    ctx.globalAlpha = 1 - f;
    ctx.lineWidth = tile ? 4 : 2;
    if (kind === -2) {
        ctx.strokeStyle = "#c6a8ff";
        for (let i = 0; i < 3; i++) {
            ctx.beginPath();
            ctx.arc(x, y, (8 + f * 60 * (1 - i * 0.25)) * k, 0, Math.PI * 2);
            ctx.stroke();
        }
    } else if (kind === -1) {
        ctx.fillStyle = "#9fd0ff";
        for (let i = 0; i < 8; i++) {
            const ang = i * 0.785 + 0.3;
            const d = (6 + f * 46) * k;
            ctx.fillRect(x + Math.cos(ang) * d - 2, y + Math.sin(ang) * d - 2, 4, 4);
        }
    } else {
        // Ship break-up: hull shards flying apart.
        ctx.strokeStyle = col;
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
            const ang = i * 0.628 + 0.2;
            const d = (6 + f * 80) * k;
            const cx = x + Math.cos(ang) * d;
            const cy = y + Math.sin(ang) * d;
            const sa = ang * 3 + f * 6;
            const l = 8 * k;
            ctx.moveTo(cx - Math.cos(sa) * l, cy - Math.sin(sa) * l);
            ctx.lineTo(cx + Math.cos(sa) * l, cy + Math.sin(sa) * l);
        }
        ctx.stroke();
        ctx.strokeStyle = "#fff";
        ctx.beginPath();
        ctx.arc(x, y, (4 + f * 40) * k, 0, Math.PI * 2);
        ctx.stroke();
    }
    ctx.restore();
}

function badgeOf(b: [number, number, number] | undefined): Avatar {
    return b ? { bg: b[0], fg: b[1], pat: b[2] } : { bg: 10, fg: 0, pat: 0 };
}

// ------------------------------------------------------------------ game

export const space: ArenaGame<SpaceState, SpaceView> = {
    id: "space",
    label: "Vector space duel",
    kind: "arena",
    badge: "SOLO/MULTI",
    timeLimitSec: 150,
    help: "Up = thrust, Left/Right = turn (or drag: short = aim, far = fly) · Space/tap = fire · Shift/2 fingers = hyperspace",
    sounds,

    init(seed, players, demo) {
        const W = worldSize(players.length);
        const s: SpaceState = {
            rng: new Rng(seed),
            demo,
            W,
            stars: starsFor(W),
            ps: [],
            bs: [],
            rocks: [],
            booms: [],
            time: 0,
            rockT: 0,
            started: 0,
            ver: 1,
            fx: [],
            boomed: false,
        };
        const seen = new Set<string>();
        for (const pl of players) {
            if (!pl || typeof pl.id !== "string" || seen.has(pl.id)) continue;
            seen.add(pl.id);
            const p = newShip(pl);
            s.ps.push(p);
            spawn(s, p);
        }
        s.started = s.ps.length;
        const nr = rockTarget(s.ps.length);
        for (let i = 0; i < nr; i++) {
            const [x, y] = safeSpot(s, 6);
            addRock(s, 0, x, y, s.rng.next() * Math.PI * 2);
        }
        return s;
    },

    join(s, pl) {
        if (!pl || typeof pl.id !== "string" || s.ps.some((p) => p.id === pl.id)) return;
        const p = newShip(pl);
        s.ps.push(p);
        if (!s.demo) {
            // Never expected in a scored round; join as already out.
            p.st = 2;
            p.lives = 0;
            p.deadT = DEAD_MS;
        }
        resize(s, Math.max(s.W, worldSize(s.ps.length)));
        if (s.demo) spawn(s, p);
        s.fx.push({ p: p.id, s: "spawn" });
        s.ver++;
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        s.ps.splice(i, 1);
        s.bs = s.bs.filter((b) => b.o !== id);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p || p.st === 2 || !ev) return;
        switch (ev.k) {
            case "dir":
                // Keyboard: classic rotate/thrust. Swipes come with stick events; those steer.
                if (ev.src === "key") p.keys |= KEY_BIT[ev.d] ?? 0;
                break;
            case "dirUp":
                p.keys &= ~(KEY_BIT[ev.d] ?? 0);
                break;
            case "stick":
                // Held arrow keys also send stick events: ignore those while keys are down.
                if (p.keys) break;
                if (!Number.isFinite(ev.a) || !Number.isFinite(ev.m)) break;
                p.sa = ev.a;
                p.sm = Math.max(0, Math.min(1, ev.m));
                break;
            case "act":
            case "flick":
                if (flying(p)) p.fire = true;
                break;
            case "act2":
                if (flying(p) && p.hcd <= 0) {
                    p.hyp = HYPER_MS;
                    p.hcd = HYPER_CD;
                    p.inv = 0;
                    p.thr = 0;
                    boom(s, p.x, p.y, -2);
                    s.fx.push({ p: p.id, s: "hyper" });
                }
                break;
        }
    },

    step(s, dt) {
        if (!Number.isFinite(dt) || dt <= 0) return;
        dt = Math.min(dt, 100);
        s.time += dt;
        s.boomed = false;
        for (const p of s.ps) {
            p.cd = Math.max(0, p.cd - dt);
            p.hcd = Math.max(0, p.hcd - dt);
            p.inv = Math.max(0, p.inv - dt);
            if (p.st !== 2) p.surv += dt;
            if (p.st !== 0) p.deadT += dt;
            if (p.st === 1 && p.deadT >= RESPAWN_MS) {
                spawn(s, p);
                s.fx.push({ p: p.id, s: "spawn" });
            }
            if (p.st === 0 && p.hyp > 0) {
                p.hyp -= dt;
                if (p.hyp <= 0) {
                    p.hyp = 0;
                    warp(s, p);
                }
            }
        }
        physics(s, dt);
        collide(s);
        s.rockT += dt;
        if (s.rockT >= ROCK_EVERY) {
            s.rockT = 0;
            refillRocks(s);
        }
        if (s.booms.length && s.time - s.booms[0]!.t > 1000) s.booms = s.booms.filter((b) => s.time - b.t <= 1000);
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const p of s.ps) out[p.id] = score(p);
        return out;
    },

    alive(s, id) {
        const p = s.ps.find((q) => q.id === id);
        return !!p && p.st !== 2;
    },

    over(s) {
        if (s.demo || s.started === 0) return false;
        let n = 0;
        for (const p of s.ps) if (p.st !== 2) n++;
        return s.started >= 2 ? n <= 1 : n === 0;
    },

    view,

    preview() {
        const badges: [number, number, number][] = [
            [5, 10, 1],
            [0, 2, 2],
            [3, 11, 3],
            [8, 10, 7],
            [2, 7, 5],
        ];
        // x, y, angle (0..63), st, thrust, lives, score
        const p: PV[] = [
            [250, 260, 5, 0, 1, 3, 420],
            [760, 300, 37, 0, 0, 2, 310],
            [700, 740, 44, 1, 1, 3, 120],
            [230, 700, 58, 0, 1, 1, 260],
            [560, 140, 0, 2, 0, 0, 90],
        ];
        const b: number[] = [];
        const shots: [number, number[]][] = [
            [0, [60, 125, 190]],
            [1, [70, 150]],
            [3, [80, 160, 240]],
        ];
        for (const [i, ds] of shots) {
            const [x, y, a] = p[i]!;
            const ang = (a / 64) * Math.PI * 2;
            for (const d of ds) b.push(Math.round(x + Math.cos(ang) * d), Math.round(y + Math.sin(ang) * d), i);
        }
        return {
            W: 1000,
            d: 0,
            p,
            b,
            r: [850, 160, 1, 130, 470, 3, 840, 560, 10, 420, 880, 18, 480, 900, 21, 880, 860, 14, 600, 330, 20],
            e: [560, 140, 3, 4, 830, 540, 2, -1, 700, 740, 6, -2],
            staticData: { n: badges.map((bd, i) => [`p${i}`, AVATAR_COLORS[bd[0]]!, bd] as [string, string, [number, number, number]]) },
        };
    },

    render(ctx, v, { t, me, tile }) {
        const W = Math.max(1, v.W || 1000);
        const ros = v.staticData?.n ?? [];
        const meIdx = me ? ros.findIndex((r) => r[0] === me) : -1;
        const mrow = meIdx >= 0 ? v.p[meIdx] : undefined;
        const cam = W > 1000 && !!mrow && mrow[3] !== 4;
        const k = cam ? 1 : 1000 / W;
        const cx = cam ? mrow![0] : W / 2;
        const cy = cam ? mrow![1] : W / 2;
        const sx = (x: number) => (cam ? 500 + wd(x - cx, W) : x * k);
        const sy = (y: number) => (cam ? 500 + wd(y - cy, W) : y * k);
        const on = (x: number, y: number, m: number) => x > -m && y > -m && x < 1000 + m && y < 1000 + m;
        const shipK = (cam ? 1 : Math.max(0.5, k)) * (tile ? 1.5 : 1);

        clear(ctx, "#02030b");
        // Dust (parallax in camera mode).
        if (!tile) {
            const ox = cam ? cx * 0.3 : 0;
            const oy = cam ? cy * 0.3 : 0;
            for (const [dx, dy, b] of DUST) {
                const x = (((dx - ox) % 1000) + 1000) % 1000;
                const y = (((dy - oy) % 1000) + 1000) % 1000;
                ctx.fillStyle = `rgba(200,215,255,${b * (0.6 + 0.4 * Math.sin(t / 700 + dx))})`;
                ctx.fillRect(x, y, 2, 2);
            }
        }
        if (!cam && W > 1000) {
            ctx.strokeStyle = "rgba(120,140,255,0.25)";
            ctx.lineWidth = 2;
            ctx.strokeRect(1, 1, 998, 998);
        }

        for (const [x, y] of starsFor(W)) {
            const X = sx(x);
            const Y = sy(y);
            if (on(X, Y, 120)) drawStar(ctx, X, Y, cam ? 1 : Math.max(0.5, k), t, tile);
        }

        const r = v.r ?? [];
        for (let i = 0; i + 2 < r.length; i += 3) {
            const X = sx(r[i]!);
            const Y = sy(r[i + 1]!);
            if (!on(X, Y, 60)) continue;
            const c = r[i + 2]!;
            drawRock(ctx, X, Y, Math.min(2, c >> 3), c & 7, k, t, tile);
        }

        const e = v.e ?? [];
        for (let i = 0; i + 3 < e.length; i += 4) {
            const X = sx(e[i]!);
            const Y = sy(e[i + 1]!);
            if (!on(X, Y, 100)) continue;
            const kind = e[i + 3]!;
            const col = kind >= 0 ? lit(ros[kind]?.[1] ?? "#ffffff") : "#fff";
            drawEffect(ctx, X, Y, e[i + 2]!, kind, col, Math.max(0.5, k) * (tile ? 1.4 : 1), tile);
        }

        const b = v.b ?? [];
        const bs = (tile ? 7 : 5) * Math.max(0.7, k);
        for (let i = 0; i + 2 < b.length; i += 3) {
            const X = sx(b[i]!);
            const Y = sy(b[i + 1]!);
            if (!on(X, Y, 10)) continue;
            const ro = ros[b[i + 2]!];
            const col = ro ? accentOf(badgeOf(ro[2]), ro[1]) : "#fff";
            if (!tile) {
                ctx.fillStyle = col;
                ctx.globalAlpha = 0.3;
                ctx.fillRect(X - bs, Y - bs, bs * 2, bs * 2);
                ctx.globalAlpha = 1;
            }
            ctx.fillStyle = tile ? col : "#fff";
            ctx.fillRect(X - bs / 2, Y - bs / 2, bs, bs);
            if (!tile) {
                ctx.strokeStyle = col;
                ctx.lineWidth = 1.5;
                ctx.strokeRect(X - bs, Y - bs, bs * 2, bs * 2);
            }
        }

        // Ships, me last.
        const order = v.p.map((_, i) => i);
        if (meIdx >= 0) order.push(order.splice(meIdx, 1)[0]!);
        for (const i of order) {
            const q = v.p[i]!;
            const st = q[3];
            if (st >= 2) continue;
            const X = sx(q[0]);
            const Y = sy(q[1]);
            if (!on(X, Y, 40)) continue;
            const ro = ros[i];
            const color = ro?.[1] ?? "#ffffff";
            const av = badgeOf(ro?.[2]);
            const isMe = i === meIdx;
            if (st === 1 && Math.floor(t / 110) % 2 === 0) ctx.globalAlpha = 0.45;
            drawShip(ctx, X, Y, (q[2] / 64) * Math.PI * 2, shipK, color, av, q[4] === 1, isMe, tile, t);
            ctx.globalAlpha = 1;
            if (st === 1) {
                ctx.strokeStyle = "rgba(160,230,255,0.6)";
                ctx.lineWidth = tile ? 4 : 2;
                ctx.setLineDash([6, 6]);
                ctx.beginPath();
                ctx.arc(X, Y, 26 * shipK, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
            }
            if (isMe) {
                const pulse = Math.sin(t / 150) * 3;
                const yy = Y - 34 * shipK - pulse;
                ctx.fillStyle = "#fff";
                ctx.beginPath();
                ctx.moveTo(X, yy + 8);
                ctx.lineTo(X - 9 * shipK, yy - 6 * shipK);
                ctx.lineTo(X + 9 * shipK, yy - 6 * shipK);
                ctx.closePath();
                ctx.fill();
                if (!tile) text(ctx, "YOU", X, yy - 20, 14, "#ffffff");
                if (!cam) {
                    ctx.strokeStyle = "rgba(255,255,255,0.5)";
                    ctx.lineWidth = tile ? 4 : 2;
                    ctx.beginPath();
                    ctx.arc(X, Y, 30 * shipK + 4 + pulse, 0, Math.PI * 2);
                    ctx.stroke();
                }
            }
        }

        // Minimap.
        if (cam && !tile) {
            const M = 170;
            const mx = 1000 - M - 14;
            const my = 1000 - M - 14;
            const mk = M / W;
            ctx.fillStyle = "rgba(2,4,16,0.8)";
            ctx.fillRect(mx, my, M, M);
            ctx.strokeStyle = "rgba(140,160,255,0.6)";
            ctx.lineWidth = 2;
            ctx.strokeRect(mx, my, M, M);
            ctx.save();
            ctx.beginPath();
            ctx.rect(mx, my, M, M);
            ctx.clip();
            ctx.fillStyle = "#ffd88a";
            for (const [x, y] of starsFor(W)) ctx.fillRect(mx + x * mk - 3, my + y * mk - 3, 6, 6);
            ctx.fillStyle = "rgba(159,208,255,0.5)";
            for (let i = 0; i + 2 < r.length; i += 3) ctx.fillRect(mx + r[i]! * mk - 1, my + r[i + 1]! * mk - 1, 2, 2);
            v.p.forEach((q, i) => {
                if (q[3] >= 2 || i === meIdx) return;
                ctx.fillStyle = lit(ros[i]?.[1] ?? "#fff");
                ctx.fillRect(mx + q[0] * mk - 2, my + q[1] * mk - 2, 4, 4);
            });
            const vx = mx + (cx - 500) * mk;
            const vy = my + (cy - 500) * mk;
            ctx.strokeStyle = "rgba(255,255,255,0.35)";
            ctx.lineWidth = 1;
            for (const ox of [-M, 0, M]) for (const oy of [-M, 0, M]) ctx.strokeRect(vx + ox, vy + oy, 1000 * mk, 1000 * mk);
            ctx.fillStyle = "#fff";
            ctx.fillRect(mx + cx * mk - 3, my + cy * mk - 3, 6, 6);
            ctx.restore();
        }

        // HUD.
        const fs = tile ? 44 : 22;
        if (mrow) {
            text(ctx, `${mrow[6]}`, 24, 34, fs, "#ffffff", "left", tile ? 0 : 8);
            if (!v.d) {
                const av = badgeOf(ros[meIdx]?.[2]);
                const color = ros[meIdx]?.[1] ?? "#fff";
                for (let i = 0; i < mrow[5]; i++) drawShip(ctx, (tile ? 50 : 36) + i * (tile ? 56 : 34), tile ? 100 : 72, -Math.PI / 2, tile ? 1.4 : 0.8, color, av, false, false, tile, t);
            }
            if (mrow[3] === 4) text(ctx, "OUT - WATCHING", 500, 930, tile ? 56 : 28, "#ff8a8a", "center", tile ? 0 : 10);
        }
        if (v.d) {
            if (!tile) text(ctx, "PRACTICE", 976, 34, 18, "#8fa0d0", "right");
        } else {
            let alive = 0;
            for (const q of v.p) if (q[3] !== 4) alive++;
            text(ctx, `${alive}/${v.p.length}`, 976, 34, fs, "#9fd0ff", "right", tile ? 0 : 8);
        }
        // Top three badges.
        if (!tile && v.p.length > 1) {
            const top = v.p
                .map((q, i) => [i, q[6]] as [number, number])
                .sort((a, c) => c[1] - a[1] || a[0] - c[0])
                .slice(0, 3);
            top.forEach(([i, sc], n) => {
                const y = 72 + n * 30;
                drawAvatar(ctx, badgeOf(ros[i]?.[2]), 830, y, 11);
                text(ctx, `${sc}`, 976, y, 16, i === meIdx ? "#fff" : "#b8c4e8", "right");
            });
        }
    },
};
