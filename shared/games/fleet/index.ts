// Co-op fixed shooter: every player has a small cannon sliding along the bottom of one
// shared screen. A marching alien formation steps down at the edges and speeds up as it
// thins; aliens drop bombs, a ringed saucer crosses the top now and then, and later waves
// bring armored 2-hit aliens and swoopers that dive at the cannons.
import { circle, clear, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { AVATAR_COLORS, drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, badgeFill, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";

// ------------------------------------------------------------------ tuning

const TOP = 64; // HUD height
const SAUCER_Y = 108;
const CANNON_Y = 922; // cannon center
const GROUND_Y = 948;
const CW = 64; // formation cell
const CH = 50;
const AHW = 22; // alien half-size (hitbox)
const AHH = 16;
const INVADE_Y = 880; // alien bottom edge reaching this = invasion
const STEP_DOWN = 20;
const SH_COLS = 8;
const SH_ROWS = 4;
const SH_CW = 14;
const SH_CH = 12;
const SH_TOP = 784;
const SH_FULL = shieldShape();

const LIVES = 3;
const OUT_MS = 3000; // knocked out after a hit
const INV_MS = 1200; // blinking grace after coming back
const FIRE_MS = 600; // auto-fire
const ZAP_CD = 1200; // act: extra shot
const BUB_MS = 2000; // act2 / flick up: shield bubble
const BUB_CD = 12000;
const BUB_R = 44;
const MOVE = 430; // px/s at full stick
const SHOT_V = 950;
const HIT_PENALTY = 60;
const ANNOUNCE_MS = 2500;
const MAX_SHOTS = 160;
const MAX_BOMBS = 60;
const MAX_BURSTS = 40;
const MAX_PLAYERS = 64;

// Alien types: base hits, points, color
const AT = [
    { hp: 1, pts: 10 }, // jelly
    { hp: 1, pts: 20 }, // wing
    { hp: 2, pts: 30 }, // shell (armored)
    { hp: 1, pts: 40 }, // swooper (dives)
] as const;
const ACOL = ["#3ef0c8", "#ff5fd2", "#ffb53a", "#b6ff4a"];
const ADARK = ["#137a68", "#8a2475", "#8a5410", "#5b8a14"];

// ------------------------------------------------------------------ types

interface FP {
    id: string;
    av: Avatar;
    x: number;
    vx: number; // stick x component -1..1
    out: number; // knocked-out ms left
    inv: number; // grace ms left
    bub: number; // bubble ms left
    cd1: number; // extra-shot cooldown
    cd2: number; // bubble cooldown
    fireT: number; // ms to next auto shot
    lives: number;
    dead: boolean;
    pts: number;
    kills: number;
}

interface Diver {
    slot: number;
    x: number;
    y: number;
    tx: number;
    t: number;
    ph: 0 | 1; // diving, returning
    bombed: boolean;
}

interface Shot {
    x: number;
    y: number;
    o: string; // owner id
}

export interface FleetState {
    rng: Rng;
    demo: boolean;
    ps: FP[];
    roster: [string, Badge][];
    ver: number;
    ph: 0 | 1 | 2; // announce, play, over
    phT: number;
    end: 0 | 1 | 2; // 1 invaded, 2 all ships down
    wave: number;
    cleared: number;
    rows: number;
    cols: number;
    rt: number[]; // row types
    hp: number[]; // per slot (0 = gone)
    max: number[];
    diving: boolean[];
    total: number;
    ox: number;
    oy: number;
    dir: 1 | -1;
    marchAcc: number; // px since last march frame flip
    frame: number;
    divers: Diver[];
    diveT: number;
    shots: Shot[];
    bombs: number[]; // flat x, y
    saucer: { x: number; dir: number; hp: number; max: number } | null;
    saucerT: number;
    shields: number[];
    bursts: { x: number; y: number; k: number; t: number }[];
    time: number;
    fx: { p?: string; s: string }[];
}

export interface FleetStatic {
    n: [string, Badge][];
}

export interface FleetView {
    ph: number;
    end: number;
    w: number;
    an: number; // announce age tenths, -1 none
    dm: number; // 1 practice
    c: number; // formation cols
    R: number[]; // row types (top to bottom)
    a: number[]; // alive mask per row
    d: number[]; // damaged mask per row
    ox: number;
    oy: number;
    f: number; // march frame 0/1
    v: number[]; // divers flat [x, y, type]
    s: number[]; // shots flat [x, y]
    b: number[]; // bombs flat [x, y]
    u: number[]; // saucer [x, hp 0..10] or []
    sh: number[]; // shield masks
    P: number[][]; // [x, state, lives, score, zap cd tenths, bubble cd tenths]
    x: number[]; // bursts flat [x, y, kind, age tenths]
    staticData?: FleetStatic;
    fx?: unknown;
}

interface FleetDiff {
    c: Partial<FleetView>;
    p?: [number, number[]][];
}

// ------------------------------------------------------------------ sounds

const sounds: SoundTable = {
    shot: [{ f: 1400, to: 700, d: 0.05, w: "square", v: 0.05 }],
    zap: [{ f: 1800, to: 500, d: 0.1, w: "sawtooth", v: 0.1 }],
    pop: [{ f: 500, to: 120, d: 0.08, noise: true, v: 0.12 }],
    kill: [{ f: 990, to: 1480, d: 0.06, w: "triangle", v: 0.12 }],
    clank: [{ f: 260, d: 0.04, w: "square", v: 0.08 }],
    hit: [
        { f: 300, to: 40, d: 0.5, noise: true, v: 0.35 },
        { f: 180, to: 60, d: 0.4, w: "sawtooth", v: 0.15 },
    ],
    bubble: [
        { f: 400, to: 1200, d: 0.18, w: "sine", v: 0.15 },
        { f: 600, to: 1600, d: 0.12, w: "triangle", v: 0.08, at: 0.06 },
    ],
    block: [{ f: 1600, to: 900, d: 0.08, w: "sine", v: 0.12 }],
    saucer: [
        { f: 520, to: 780, d: 0.25, w: "sine", v: 0.08 },
        { f: 780, to: 520, d: 0.25, w: "sine", v: 0.08, at: 0.25 },
    ],
    bonus: [
        { f: 784, d: 0.08, w: "square", v: 0.12 },
        { f: 1047, d: 0.08, w: "square", v: 0.12, at: 0.08 },
        { f: 1568, d: 0.2, w: "square", v: 0.12, at: 0.16 },
    ],
    dive: [{ f: 1200, to: 300, d: 0.45, w: "triangle", v: 0.08 }],
    wave: [
        { f: 330, d: 0.12, w: "square", v: 0.14 },
        { f: 440, d: 0.12, w: "square", v: 0.14, at: 0.15 },
        { f: 659, d: 0.3, w: "square", v: 0.14, at: 0.3 },
    ],
    clear: [
        { f: 659, d: 0.08, w: "triangle" },
        { f: 880, d: 0.08, w: "triangle", at: 0.08 },
        { f: 1319, d: 0.25, w: "triangle", at: 0.16 },
    ],
    back: [{ f: 440, to: 880, d: 0.15, w: "triangle", v: 0.1 }],
    out: [{ f: 400, to: 60, d: 0.9, w: "sawtooth", v: 0.25 }],
    invade: [{ f: 220, to: 40, d: 1.2, w: "sawtooth", v: 0.3 }],
};

// ------------------------------------------------------------------ helpers

function shieldShape(): number {
    // 8x4 cells, bit r*8+c. Rounded top corners, an arch cut from the bottom middle.
    let m = 0;
    for (let r = 0; r < SH_ROWS; r++)
        for (let c = 0; c < SH_COLS; c++) {
            if (r === 0 && (c === 0 || c === SH_COLS - 1)) continue;
            if (r === SH_ROWS - 1 && c >= 2 && c <= 5) continue;
            if (r === SH_ROWS - 2 && c >= 3 && c <= 4) continue;
            m = (m | (1 << (r * SH_COLS + c))) >>> 0;
        }
    return m;
}

function shieldCount(n: number) {
    return n > 12 ? 5 : 4;
}

function shieldX(i: number, count: number) {
    return Math.round(((i + 0.5) * 1000) / count - (SH_COLS * SH_CW) / 2);
}

/** Rounded, never -0 or NaN (views must survive a JSON round trip unchanged). */
function ri(v: number) {
    return Math.round(v) || 0;
}

function clamp(v: number, a: number, b: number) {
    return v < a ? a : v > b ? b : v;
}

function num(v: unknown, d = 0): number {
    return typeof v === "number" && Number.isFinite(v) ? v : d;
}

function formationSize(n: number) {
    if (n <= 4) return { rows: 4, cols: 8 };
    if (n <= 14) return { rows: 5, cols: 10 };
    return { rows: 6, cols: 11 };
}

function hpMul(n: number) {
    return 1 + Math.floor(Math.max(0, n - 1) / 5);
}

function waveLevel(s: FleetState) {
    return Math.min(s.wave, 10);
}

function rowTypes(w: number, rows: number): number[] {
    const head = w <= 1 ? [1] : w === 2 ? [2, 1] : w === 3 ? [3, 2, 1] : w === 4 ? [3, 2, 2, 1] : [3, 3, 2, 2, 1];
    const out: number[] = [];
    for (let r = 0; r < rows; r++) out.push(head[r] ?? 0);
    return out;
}

function alienX(s: FleetState, c: number) {
    return s.ox + c * CW + CW / 2;
}

function alienY(s: FleetState, r: number) {
    return s.oy + r * CH + CH / 2;
}

function alive(s: FleetState, i: number) {
    return (s.hp[i] ?? 0) > 0 && !s.diving[i];
}

function aliensLeft(s: FleetState) {
    let n = 0;
    for (let i = 0; i < s.hp.length; i++) if ((s.hp[i] ?? 0) > 0) n++;
    return n;
}

function living(s: FleetState) {
    return s.ps.filter((p) => !p.dead);
}

function burst(s: FleetState, x: number, y: number, k: number) {
    if (s.bursts.length >= MAX_BURSTS) s.bursts.shift();
    s.bursts.push({ x, y, k, t: s.time });
}

function newPlayer(p: ArenaPlayer, x: number, i: number): FP {
    return {
        id: p.id,
        av: p.av,
        x,
        vx: 0,
        out: 0,
        inv: 0,
        bub: 0,
        cd1: 0,
        cd2: 0,
        fireT: (i * 97) % FIRE_MS,
        lives: LIVES,
        dead: false,
        pts: 0,
        kills: 0,
    };
}

function rebuildRoster(s: FleetState) {
    s.roster = s.ps.map((p) => [p.id, toBadge(p.av)]);
    s.ver++;
}

function setupWave(s: FleetState) {
    const n = Math.max(1, s.ps.length);
    const { rows, cols } = formationSize(n);
    s.rows = rows;
    s.cols = cols;
    s.rt = rowTypes(s.wave, rows);
    const mul = hpMul(n);
    s.hp = [];
    s.max = [];
    s.diving = [];
    for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
            const h = AT[s.rt[r]!]!.hp * mul;
            s.hp.push(h);
            s.max.push(h);
            s.diving.push(false);
        }
    s.total = rows * cols;
    s.ox = Math.round((1000 - cols * CW) / 2);
    s.oy = TOP + 86 + Math.min(s.wave - 1, 5) * 22;
    s.dir = s.rng.next() < 0.5 ? 1 : -1;
    s.divers = [];
    s.diveT = 3000;
    s.bombs = [];
    const sc = shieldCount(s.ps.length);
    s.shields = [];
    for (let i = 0; i < sc; i++) s.shields.push(SH_FULL);
    s.ph = 0;
    s.phT = 0;
    s.fx.push({ s: "wave" });
}

function nextWave(s: FleetState) {
    s.wave++;
    setupWave(s);
}

// ------------------------------------------------------------------ combat

function knock(s: FleetState, p: FP) {
    p.out = OUT_MS;
    p.vx = 0;
    p.pts -= HIT_PENALTY;
    burst(s, p.x, CANNON_Y, 1);
    s.fx.push({ s: "hit" });
    if (!s.demo) {
        p.lives--;
        if (p.lives <= 0) {
            p.lives = 0;
            p.dead = true;
            p.out = 0;
            s.fx.push({ p: p.id, s: "out" });
        }
    }
}

function vulnerable(p: FP) {
    return !p.dead && p.out <= 0 && p.inv <= 0 && p.bub <= 0;
}

function award(s: FleetState, id: string, pts: number, kill: boolean) {
    const p = s.ps.find((q) => q.id === id);
    if (!p) return;
    p.pts += pts;
    if (kill) {
        p.kills++;
        s.fx.push({ p: p.id, s: "kill" });
    }
}

function eraseShieldBox(s: FleetState, x0: number, y0: number, x1: number, y1: number) {
    if (y1 < SH_TOP || y0 > SH_TOP + SH_ROWS * SH_CH) return false;
    let hit = false;
    const count = s.shields.length;
    for (let i = 0; i < count; i++) {
        const sx = shieldX(i, count);
        if (x1 < sx || x0 > sx + SH_COLS * SH_CW) continue;
        const c0 = clamp(Math.floor((x0 - sx) / SH_CW), 0, SH_COLS - 1);
        const c1 = clamp(Math.floor((x1 - sx) / SH_CW), 0, SH_COLS - 1);
        const r0 = clamp(Math.floor((y0 - SH_TOP) / SH_CH), 0, SH_ROWS - 1);
        const r1 = clamp(Math.floor((y1 - SH_TOP) / SH_CH), 0, SH_ROWS - 1);
        let m = s.shields[i]!;
        for (let r = r0; r <= r1; r++)
            for (let c = c0; c <= c1; c++) {
                const bit = r * SH_COLS + c;
                if ((m >>> bit) & 1) {
                    m = (m & ~(1 << bit)) >>> 0;
                    hit = true;
                }
            }
        s.shields[i] = m;
    }
    return hit;
}

/** A bomb at (x, y): hits a shield cell? Erases it and a neighbour below. */
function bombShield(s: FleetState, x: number, y: number) {
    if (y < SH_TOP || y > SH_TOP + SH_ROWS * SH_CH) return false;
    const count = s.shields.length;
    for (let i = 0; i < count; i++) {
        const sx = shieldX(i, count);
        if (x < sx || x >= sx + SH_COLS * SH_CW) continue;
        const c = Math.floor((x - sx) / SH_CW);
        const r = Math.floor((y - SH_TOP) / SH_CH);
        if (r < 0 || r >= SH_ROWS || c < 0 || c >= SH_COLS) return false;
        const m = s.shields[i]!;
        if (!((m >>> (r * SH_COLS + c)) & 1)) return false;
        eraseShieldBox(s, x - 4, y, x + 4, y + SH_CH);
        return true;
    }
    return false;
}

function dropBomb(s: FleetState, x: number, y: number) {
    if (s.bombs.length / 2 >= MAX_BOMBS) return;
    s.bombs.push(x, y);
}

function fire(s: FleetState, p: FP, dx = 0) {
    if (s.shots.length >= MAX_SHOTS) return;
    s.shots.push({ x: p.x + dx, y: CANNON_Y - 22, o: p.id });
}

/** Shot at (x, y) against the formation. Returns true when it hit something. */
function shotHitsFormation(s: FleetState, sh: Shot): boolean {
    const c = Math.floor((sh.x - s.ox) / CW);
    const r = Math.floor((sh.y - s.oy) / CH);
    if (c < 0 || c >= s.cols || r < 0 || r >= s.rows) return false;
    const i = r * s.cols + c;
    if (!alive(s, i)) return false;
    if (Math.abs(sh.x - alienX(s, c)) > AHW + 3 || Math.abs(sh.y - alienY(s, r)) > AHH) return false;
    s.hp[i] = s.hp[i]! - 1;
    const t = s.rt[r]!;
    if (s.hp[i]! <= 0) {
        s.hp[i] = 0;
        award(s, sh.o, AT[t]!.pts, true);
        burst(s, alienX(s, c), alienY(s, r), 0);
        s.fx.push({ s: "pop" });
    } else {
        award(s, sh.o, 2, false);
        if (t === 2) s.fx.push({ p: sh.o, s: "clank" });
    }
    return true;
}

function shotHitsDiver(s: FleetState, sh: Shot): boolean {
    for (let k = 0; k < s.divers.length; k++) {
        const d = s.divers[k]!;
        if (Math.abs(sh.x - d.x) > AHW || Math.abs(sh.y - d.y) > AHH) continue;
        s.hp[d.slot] = (s.hp[d.slot] ?? 1) - 1;
        if (s.hp[d.slot]! <= 0) {
            s.hp[d.slot] = 0;
            s.diving[d.slot] = false;
            const t = s.rt[Math.floor(d.slot / s.cols)] ?? 3;
            award(s, sh.o, AT[t]!.pts * 2, true);
            burst(s, d.x, d.y, 0);
            s.fx.push({ s: "pop" });
            s.divers.splice(k, 1);
        } else award(s, sh.o, 2, false);
        return true;
    }
    return false;
}

function shotHitsSaucer(s: FleetState, sh: Shot): boolean {
    const u = s.saucer;
    if (!u || Math.abs(sh.x - u.x) > 40 || Math.abs(sh.y - SAUCER_Y) > 18) return false;
    u.hp--;
    if (u.hp <= 0) {
        award(s, sh.o, 150, true);
        burst(s, u.x, SAUCER_Y, 2);
        s.fx.push({ s: "bonus" });
        s.saucer = null;
    } else award(s, sh.o, 5, false);
    return true;
}

function marchSpeed(s: FleetState) {
    const left = aliensLeft(s);
    const gone = s.total ? 1 - left / s.total : 0;
    return 30 * (1 + 0.11 * (waveLevel(s) - 1)) * (1 + 4 * gone * gone);
}

function bombRate(s: FleetState) {
    const n = Math.max(1, living(s).length);
    return Math.min(4.5, (0.45 + 0.09 * n) * (1 + 0.12 * (waveLevel(s) - 1)));
}

function bombSpeed(s: FleetState) {
    return Math.min(420, 270 + 15 * waveLevel(s));
}

function alienBomb(s: FleetState) {
    // Aim at a random living cannon: drop from the column nearest it (± one).
    const targets = living(s);
    let col = -1;
    if (targets.length) {
        const t = targets[s.rng.int(targets.length)]!;
        let best = 1e9;
        for (let c = 0; c < s.cols; c++) {
            let any = false;
            for (let r = 0; r < s.rows; r++) if (alive(s, r * s.cols + c)) any = true;
            if (!any) continue;
            const d = Math.abs(alienX(s, c) - t.x) + s.rng.next() * 90;
            if (d < best) {
                best = d;
                col = c;
            }
        }
    }
    if (col < 0) col = s.rng.int(s.cols);
    for (let r = s.rows - 1; r >= 0; r--) {
        if (alive(s, r * s.cols + col)) {
            dropBomb(s, alienX(s, col), alienY(s, r) + AHH);
            return;
        }
    }
}

function startDive(s: FleetState) {
    const cands: number[] = [];
    for (let i = 0; i < s.hp.length; i++) {
        const t = s.rt[Math.floor(i / s.cols)]!;
        if (alive(s, i) && (t === 3 || (s.wave >= 7 && t === 1))) cands.push(i);
    }
    const targets = living(s);
    if (!cands.length) return;
    const slot = cands[s.rng.int(cands.length)]!;
    const r = Math.floor(slot / s.cols);
    const c = slot % s.cols;
    const tx = targets.length ? targets[s.rng.int(targets.length)]!.x : 100 + s.rng.int(800);
    s.diving[slot] = true;
    s.divers.push({ slot, x: alienX(s, c), y: alienY(s, r), tx, t: 0, ph: 0, bombed: false });
    s.fx.push({ s: "dive" });
}

function stepDivers(s: FleetState, sec: number) {
    for (let k = s.divers.length - 1; k >= 0; k--) {
        const d = s.divers[k]!;
        d.t += sec;
        if (d.ph === 0) {
            d.y += (260 + 12 * waveLevel(s)) * sec;
            const lim = 230 * sec;
            d.x += clamp(d.tx - d.x, -lim, lim) + Math.sin(d.t * 5) * 160 * sec;
            d.x = clamp(d.x, 20, 980);
            if (!d.bombed && d.y > 480) {
                d.bombed = true;
                dropBomb(s, d.x, d.y + AHH);
            }
            if (d.y > SH_TOP - AHH && d.y < SH_TOP + SH_ROWS * SH_CH + AHH) {
                if (eraseShieldBox(s, d.x - AHW, d.y - AHH, d.x + AHW, d.y + AHH)) burst(s, d.x, d.y, 3);
            }
            // Ram a cannon (a bubble pops the diver instead).
            if (Math.abs(d.y - CANNON_Y) < 30) {
                let gone = false;
                for (const p of s.ps) {
                    if (p.dead || p.out > 0 || Math.abs(p.x - d.x) > 36) continue;
                    if (p.bub > 0) {
                        s.hp[d.slot] = 0;
                        s.diving[d.slot] = false;
                        p.pts += 80;
                        p.kills++;
                        burst(s, d.x, d.y, 0);
                        s.fx.push({ p: p.id, s: "block" });
                        gone = true;
                        break;
                    }
                    if (p.inv > 0) continue;
                    knock(s, p);
                    s.hp[d.slot] = 0;
                    s.diving[d.slot] = false;
                    burst(s, d.x, d.y, 0);
                    gone = true;
                    break;
                }
                if (gone) {
                    s.divers.splice(k, 1);
                    continue;
                }
            }
            if (d.y > 1040) {
                d.ph = 1;
                d.y = -40;
            }
        } else {
            const slotC = d.slot % s.cols;
            const slotR = Math.floor(d.slot / s.cols);
            const tx = alienX(s, slotC);
            const ty = alienY(s, slotR);
            const dx = tx - d.x;
            const dy = ty - d.y;
            const dist = Math.hypot(dx, dy);
            const v = 300 * sec;
            if (dist <= v + 1) {
                s.diving[d.slot] = false;
                s.divers.splice(k, 1);
            } else {
                d.x += (dx / dist) * v;
                d.y += (dy / dist) * v;
            }
        }
    }
}

function invaded(s: FleetState) {
    burst(s, 500, INVADE_Y, 2);
    s.fx.push({ s: "invade" });
    if (s.demo) {
        // Practice: the wave starts over from the top.
        setupWave(s);
        return;
    }
    s.ph = 2;
    s.end = 1;
}

function stepFormation(s: FleetState, sec: number) {
    let minC = 99;
    let maxC = -1;
    let maxR = -1;
    for (let r = 0; r < s.rows; r++)
        for (let c = 0; c < s.cols; c++)
            if (alive(s, r * s.cols + c)) {
                if (c < minC) minC = c;
                if (c > maxC) maxC = c;
                if (r > maxR) maxR = r;
            }
    if (maxC < 0) return;
    const dx = marchSpeed(s) * sec * s.dir;
    s.ox += dx;
    s.marchAcc += Math.abs(dx);
    if (s.marchAcc >= 18) {
        s.marchAcc = 0;
        s.frame ^= 1;
    }
    const left = alienX(s, minC) - AHW;
    const right = alienX(s, maxC) + AHW;
    if ((s.dir < 0 && left <= 14) || (s.dir > 0 && right >= 986)) {
        s.ox += s.dir < 0 ? 14 - left : 986 - right;
        s.dir = s.dir < 0 ? 1 : -1;
        s.oy += STEP_DOWN;
    }
    const bottom = alienY(s, maxR) + AHH;
    if (bottom >= SH_TOP) {
        for (let r = 0; r < s.rows; r++)
            for (let c = 0; c < s.cols; c++)
                if (alive(s, r * s.cols + c)) {
                    const x = alienX(s, c);
                    const y = alienY(s, r);
                    eraseShieldBox(s, x - AHW, y - AHH, x + AHW, y + AHH);
                }
    }
    if (bottom >= INVADE_Y) invaded(s);
}

function waveCleared(s: FleetState) {
    s.cleared++;
    const bonus = 50 + 50 * s.wave;
    for (const p of s.ps) if (!p.dead) p.pts += bonus;
    s.fx.push({ s: "clear" });
    s.shots = [];
    nextWave(s);
}

// ------------------------------------------------------------------ diff/patch

function fleetDiff(prev: FleetView, next: FleetView): FleetDiff | null {
    const c: Record<string, unknown> = {};
    const pv = prev as unknown as Record<string, unknown>;
    const nv = next as unknown as Record<string, unknown>;
    for (const k of Object.keys(nv)) {
        if (k === "P") continue;
        if (JSON.stringify(pv[k]) !== JSON.stringify(nv[k])) c[k] = nv[k];
    }
    for (const k of Object.keys(pv)) if (!(k in nv)) return null;
    const out: FleetDiff = { c: c as Partial<FleetView> };
    if (!Array.isArray(prev.P) || prev.P.length !== next.P.length) {
        out.c.P = next.P;
        return out;
    }
    const p: [number, number[]][] = [];
    for (let i = 0; i < next.P.length; i++) {
        const a = prev.P[i]!;
        const b = next.P[i]!;
        if (a.length !== b.length || a.some((x, j) => x !== b[j])) p.push([i, b]);
    }
    if (p.length) out.p = p;
    return out;
}

function fleetPatch(prev: FleetView, d: FleetDiff): FleetView {
    const out = { ...prev, ...(d?.c ?? {}) } as FleetView;
    if (d?.p && !d.c?.P) {
        out.P = prev.P.slice();
        for (const [i, row] of d.p) if (i >= 0 && i < out.P.length) out.P[i] = row;
    }
    return out;
}

// ------------------------------------------------------------------ game

export const fleet: ArenaGame<FleetState, FleetView> = {
    id: "fleet",
    label: "Co-op alien fleet shooter",
    kind: "arena",
    badge: "SOLO/CO-OP",
    timeLimitSec: 150,
    help: "Move: ← → or drag · auto-fire · Space / tap = extra shot · Shift / flick up = shield bubble",
    sounds,

    init(seed, players, demo) {
        const rng = new Rng(seed);
        const list = players.slice(0, MAX_PLAYERS);
        const n = Math.max(1, list.length);
        const s: FleetState = {
            rng,
            demo,
            ps: list.map((p, i) => newPlayer(p, Math.round(60 + ((i + 0.5) * 880) / n), i)),
            roster: [],
            ver: 0,
            ph: 0,
            phT: 0,
            end: 0,
            wave: 1,
            cleared: 0,
            rows: 0,
            cols: 0,
            rt: [],
            hp: [],
            max: [],
            diving: [],
            total: 0,
            ox: 0,
            oy: 0,
            dir: 1,
            marchAcc: 0,
            frame: 0,
            divers: [],
            diveT: 0,
            shots: [],
            bombs: [],
            saucer: null,
            saucerT: 12000 + rng.int(8000),
            shields: [],
            bursts: [],
            time: 0,
            fx: [],
        };
        rebuildRoster(s);
        setupWave(s);
        return s;
    },

    join(s, pl) {
        const old = s.ps.find((p) => p.id === pl.id);
        if (old) {
            old.av = pl.av;
            rebuildRoster(s);
            return;
        }
        if (s.ps.length >= MAX_PLAYERS) return;
        // Drop the newcomer into the widest gap on the line.
        const xs = s.ps.map((p) => p.x).sort((a, b) => a - b);
        let bx = 500;
        let bw = -1;
        let prev = 30;
        for (const x of [...xs, 970]) {
            if (x - prev > bw) {
                bw = x - prev;
                bx = (x + prev) / 2;
            }
            prev = x;
        }
        const p = newPlayer(pl, Math.round(bx), s.ps.length);
        p.inv = INV_MS;
        s.ps.push(p);
        rebuildRoster(s);
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        s.ps.splice(i, 1);
        rebuildRoster(s);
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p || p.dead || s.ph === 2 || !ev || typeof ev !== "object") return;
        switch (ev.k) {
            case "stick": {
                const m = clamp(num(ev.m), 0, 1);
                const x = Math.cos(num(ev.a)) * m;
                p.vx = Math.abs(x) < 0.12 ? 0 : clamp(x, -1, 1);
                break;
            }
            case "flick":
                if (ev.d === "up") bubble(s, p);
                break;
            case "dir":
                if (ev.d === "up" && ev.src === "key") bubble(s, p);
                break;
            case "act":
                if (p.out > 0 || p.cd1 > 0) break;
                p.cd1 = ZAP_CD;
                fire(s, p);
                s.fx.push({ p: p.id, s: "zap" });
                break;
            case "act2":
                bubble(s, p);
                break;
        }
    },

    step(s, dt) {
        dt = clamp(num(dt), 0, 200);
        const sec = dt / 1000;
        s.time += dt;
        s.phT += dt;
        while (s.bursts.length && s.time - s.bursts[0]!.t > 700) s.bursts.shift();
        if (s.ph === 2) return;

        // Cannons
        for (const p of s.ps) {
            p.cd1 = Math.max(0, p.cd1 - dt);
            p.cd2 = Math.max(0, p.cd2 - dt);
            p.bub = Math.max(0, p.bub - dt);
            p.inv = Math.max(0, p.inv - dt);
            if (p.dead) continue;
            if (p.out > 0) {
                p.out -= dt;
                if (p.out <= 0) {
                    p.out = 0;
                    p.inv = INV_MS;
                    s.fx.push({ p: p.id, s: "back" });
                }
                continue;
            }
            p.x = clamp(p.x + p.vx * MOVE * sec, 28, 972);
            p.fireT -= dt;
            if (p.fireT <= 0) {
                p.fireT += FIRE_MS;
                if (p.fireT < 0) p.fireT = FIRE_MS;
                fire(s, p);
            }
        }

        // Shots: three sub-steps so fast shots can't skip over an alien.
        const dy = (SHOT_V * sec) / 3;
        const keep: Shot[] = [];
        for (const sh of s.shots) {
            let hit = false;
            for (let k = 0; k < 3 && !hit; k++) {
                sh.y -= dy;
                if (s.ph === 1) hit = shotHitsFormation(s, sh) || shotHitsDiver(s, sh);
                if (!hit) hit = shotHitsSaucer(s, sh);
            }
            if (!hit && sh.y > TOP) keep.push(sh);
        }
        s.shots = keep;

        // Saucer
        if (s.saucer) {
            const u = s.saucer;
            u.x += u.dir * 170 * sec;
            if (u.x < -60 || u.x > 1060) s.saucer = null;
        } else if (s.ph === 1) {
            s.saucerT -= dt;
            if (s.saucerT <= 0) {
                s.saucerT = 16000 + s.rng.int(10000);
                const dir = s.rng.next() < 0.5 ? 1 : -1;
                const hp = 1 + Math.floor(s.ps.length / 4);
                s.saucer = { x: dir > 0 ? -50 : 1050, dir, hp, max: hp };
                s.fx.push({ s: "saucer" });
            }
        }

        if (s.ph === 0) {
            if (s.phT >= ANNOUNCE_MS) {
                s.ph = 1;
                s.phT = 0;
            }
        } else {
            stepFormation(s, sec);
            if (s.ph !== 1) return;
            stepDivers(s, sec);
            // Bombs from the formation
            if (s.rng.next() < bombRate(s) * sec) alienBomb(s);
            // Dives
            s.diveT -= dt;
            if (s.diveT <= 0) {
                const n = Math.max(1, s.ps.length);
                s.diveT = Math.max(700, 4500 / (1 + 0.04 * n) / (1 + 0.1 * Math.max(0, waveLevel(s) - 3)));
                if (s.divers.length < 2 + Math.floor(n / 5)) startDive(s);
            }
        }

        // Bombs fall
        const bv = bombSpeed(s) * sec;
        const nb: number[] = [];
        for (let i = 0; i + 1 < s.bombs.length; i += 2) {
            const x = s.bombs[i]!;
            const y = s.bombs[i + 1]! + bv;
            if (y > GROUND_Y + 8) {
                burst(s, x, GROUND_Y, 3);
                continue;
            }
            if (bombShield(s, x, y)) {
                burst(s, x, y, 3);
                continue;
            }
            let gone = false;
            for (const p of s.ps) {
                if (p.dead || p.out > 0) continue;
                if (p.bub > 0 && Math.hypot(x - p.x, y - (CANNON_Y - 6)) < BUB_R + 6) {
                    burst(s, x, y, 3);
                    s.fx.push({ p: p.id, s: "block" });
                    gone = true;
                    break;
                }
                if (vulnerable(p) && Math.abs(x - p.x) < 24 && y > CANNON_Y - 18 && y < CANNON_Y + 16) {
                    knock(s, p);
                    gone = true;
                    break;
                }
            }
            if (!gone) nb.push(x, y);
        }
        s.bombs = nb;

        if (s.ph === 1 && aliensLeft(s) === 0) waveCleared(s);

        if (!s.demo && s.ps.length > 0 && s.ps.every((p) => p.dead)) {
            s.ph = 2;
            s.end = 2;
        }
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const p of s.ps) out[p.id] = Math.max(0, Math.round(p.pts));
        return out;
    },

    alive(s, id) {
        const p = s.ps.find((q) => q.id === id);
        return !!p && !p.dead;
    },

    over: (s) => !s.demo && s.ph === 2,

    view(s) {
        const a: number[] = [];
        const d: number[] = [];
        for (let r = 0; r < s.rows; r++) {
            let am = 0;
            let dm = 0;
            for (let c = 0; c < s.cols; c++) {
                const i = r * s.cols + c;
                if (alive(s, i)) {
                    am |= 1 << c;
                    if (s.hp[i]! < s.max[i]!) dm |= 1 << c;
                }
            }
            a.push(am);
            d.push(dm);
        }
        const v: number[] = [];
        for (const dv of s.divers) v.push(ri(dv.x), ri(dv.y), s.rt[Math.floor(dv.slot / s.cols)] ?? 3);
        const sh: number[] = [];
        for (const x of s.shots) sh.push(ri(x.x), ri(x.y));
        const b = s.bombs.map((n) => ri(n));
        const x: number[] = [];
        for (const k of s.bursts) x.push(ri(k.x), ri(k.y), k.k, Math.min(9, Math.floor((s.time - k.t) / 100)));
        const u = s.saucer ? [ri(s.saucer.x), Math.ceil((s.saucer.hp / s.saucer.max) * 10)] : [];
        return {
            ph: s.ph,
            end: s.end,
            w: s.wave,
            an: s.ph === 0 ? Math.floor(s.phT / 100) : -1,
            dm: s.demo ? 1 : 0,
            c: s.cols,
            R: s.rt.slice(),
            a,
            d,
            ox: ri(s.ox),
            oy: ri(s.oy),
            f: s.frame,
            v,
            s: sh,
            b,
            u,
            sh: s.shields.slice(),
            P: s.ps.map((p) => [
                ri(p.x),
                p.dead ? 3 : p.out > 0 ? 1 : p.bub > 0 ? 2 : p.inv > 0 ? 4 : 0,
                p.lives,
                Math.max(0, ri(p.pts)),
                Math.ceil(p.cd1 / 100),
                Math.ceil(p.cd2 / 100),
            ]),
            x,
            static: { ver: s.ver, data: { n: s.roster } as FleetStatic },
        };
    },

    diff: (prev, next) => fleetDiff(prev, next),
    patch: (prev, d) => fleetPatch(prev, d as FleetDiff),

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
        const s = fleet.init(
            4242,
            badges.map(([bg, fg, pat], i) => ({ id: `p${i}`, name: "", color: AVATAR_COLORS[bg]!, av: { bg, fg, pat } })),
            false,
        );
        s.wave = 3;
        setupWave(s);
        s.ph = 1;
        s.ps.forEach((p, i) => {
            p.x = 120 + i * 105 + ((i * 37) % 30);
            p.pts = 300 + i * 85;
        });
        // A believable mid-wave field: a few holes, some cracked shells, one diver.
        for (const i of [3, 7, 12, 14, 21, 25, 26, 33, 38, 41, 46]) if (i < s.hp.length) s.hp[i] = 0;
        for (let i = s.cols; i < s.cols * 2; i++) if (s.hp[i]! > 1) s.hp[i] = 1;
        s.ox = 170;
        s.oy = 210;
        s.frame = 1;
        s.diving[5] = true;
        s.divers.push({ slot: 5, x: 610, y: 560, tx: 600, t: 0, ph: 0, bombed: false });
        s.saucer = { x: 300, dir: 1, hp: 2, max: 3 };
        s.shots = [
            { x: 120, y: 700, o: "p0" },
            { x: 225, y: 520, o: "p1" },
            { x: 330, y: 760, o: "p2" },
            { x: 435, y: 610, o: "p3" },
            { x: 540, y: 450, o: "p4" },
            { x: 645, y: 800, o: "p5" },
            { x: 750, y: 380, o: "p6" },
            { x: 855, y: 660, o: "p7" },
        ];
        s.bombs = [280, 640, 700, 520, 470, 760];
        s.shields[0] = (s.shields[0]! & ~0b111 & ~(1 << 9)) >>> 0;
        s.shields[2] = (s.shields[2]! & ~(0b11 << 4)) >>> 0;
        s.ps[2]!.bub = 1200;
        s.ps[5]!.out = 1500;
        s.ps[5]!.lives = 2;
        s.ps[1]!.cd1 = 600;
        s.time = 10000;
        s.bursts.push({ x: 490, y: 330, k: 0, t: s.time - 200 });
        const v = fleet.view(s);
        const { static: st, ...rest } = v;
        return { ...rest, staticData: st!.data as FleetStatic };
    },

    render(ctx, v, { t, me, tile }) {
        renderFleet(ctx, v, num(t), me, tile);
    },
};

function bubble(s: FleetState, p: FP) {
    if (p.dead || p.out > 0 || p.cd2 > 0) return;
    p.bub = BUB_MS;
    p.cd2 = BUB_CD;
    s.fx.push({ p: p.id, s: "bubble" });
}

// ------------------------------------------------------------------ render

const STARS: number[] = (() => {
    const r = new Rng(99);
    const out: number[] = [];
    for (let i = 0; i < 70; i++) out.push(r.int(1000), TOP + r.int(GROUND_Y - TOP), 1 + r.int(3));
    return out;
})();

function arr(x: unknown, max: number): number[] {
    if (!Array.isArray(x)) return [];
    return x.length > max ? (x.slice(0, max) as number[]) : (x as number[]);
}

function drawAlien(ctx: CanvasRenderingContext2D, ty: number, x: number, y: number, fr: number, dmg: boolean, tile: boolean, t: number) {
    const col = dmg ? ADARK[ty] ?? "#888" : ACOL[ty] ?? "#fff";
    ctx.fillStyle = col;
    ctx.beginPath();
    if (ty === 0) {
        // Jelly: a dome with wavy tentacles that swap every march step.
        ctx.arc(x, y - 2, 17, Math.PI, 0);
        ctx.lineTo(x + 17, y + 6);
        for (let k = 0; k < 4; k++) {
            const x0 = x + 17 - k * 8.5;
            ctx.lineTo(x0 - 4.25, y + (fr ^ (k & 1) ? 15 : 9));
            ctx.lineTo(x0 - 8.5, y + 6);
        }
        ctx.closePath();
        ctx.fill();
    } else if (ty === 1) {
        // Wing: arrowhead body with flapping side fins.
        const w = fr ? 22 : 18;
        const lift = fr ? -6 : 4;
        ctx.moveTo(x, y - 15);
        ctx.lineTo(x + 9, y + 2);
        ctx.lineTo(x + w, y + lift);
        ctx.lineTo(x + 8, y + 14);
        ctx.lineTo(x, y + 8);
        ctx.lineTo(x - 8, y + 14);
        ctx.lineTo(x - w, y + lift);
        ctx.lineTo(x - 9, y + 2);
        ctx.closePath();
        ctx.fill();
    } else if (ty === 2) {
        // Shell: an armored hexagon with stubby legs.
        for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
            ctx.lineTo(x + Math.cos(a) * 19, y + Math.sin(a) * 15);
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillRect(x - 16, y + 10, 5, fr ? 8 : 5);
        ctx.fillRect(x + 11, y + 10, 5, fr ? 5 : 8);
        if (dmg && !tile) {
            ctx.strokeStyle = "#ffe2a8";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x - 6, y - 13);
            ctx.lineTo(x - 1, y - 4);
            ctx.lineTo(x - 7, y + 2);
            ctx.lineTo(x - 2, y + 10);
            ctx.stroke();
        }
    } else {
        // Swooper: a crescent with swept horns.
        const spread = fr ? 22 : 19;
        ctx.moveTo(x - spread, y - 12);
        ctx.quadraticCurveTo(x - 10, y + 2, x, y - 4);
        ctx.quadraticCurveTo(x + 10, y + 2, x + spread, y - 12);
        ctx.quadraticCurveTo(x + 14, y + 16, x, y + 14);
        ctx.quadraticCurveTo(x - 14, y + 16, x - spread, y - 12);
        ctx.closePath();
        ctx.fill();
    }
    if (!tile) {
        // Eyes (shell gets one big visor eye).
        const blink = Math.floor(t / 1700 + x * 0.013) % 7 === 0;
        if (ty === 2) {
            ctx.fillStyle = "#2a1500";
            ctx.fillRect(x - 9, y - 5, 18, 7);
            ctx.fillStyle = "#fff6c0";
            ctx.fillRect(x - 6 + fr * 6, y - 4, 6, blink ? 1 : 5);
        } else {
            const ey = ty === 0 ? y - 5 : ty === 1 ? y : y + 4;
            const ex = ty === 1 ? 4 : 6;
            ctx.fillStyle = "#fff";
            ctx.fillRect(x - ex - 3, ey - 3, 6, blink ? 1 : 6);
            ctx.fillRect(x + ex - 3, ey - 3, 6, blink ? 1 : 6);
            if (!blink) {
                ctx.fillStyle = "#101020";
                ctx.fillRect(x - ex - 1, ey - 1, 3, 3);
                ctx.fillRect(x + ex - 1, ey - 1, 3, 3);
            }
        }
    }
}

function drawCannon(
    ctx: CanvasRenderingContext2D,
    x: number,
    st: number,
    badge: Badge | undefined,
    isMe: boolean,
    tile: boolean,
    t: number,
) {
    const y = CANNON_Y;
    const col = badgeColor(badge);
    if (st === 1) {
        // Knocked out: a smoking dark husk that flickers.
        if (Math.floor(t / 120) % 2) return;
        ctx.fillStyle = "#3a3f4f";
        ctx.fillRect(x - 22, y, 44, 12);
        ctx.fillStyle = col;
        ctx.fillRect(x - 4, y - 8, 8, 8);
        if (!tile) {
            ctx.fillStyle = "rgba(255,140,60,0.8)";
            for (let k = 0; k < 3; k++) {
                const ph = ((t / 400 + k / 3) % 1) * 30;
                circle(ctx, x - 8 + k * 8, y - 6 - ph, 3 + ph / 8, `rgba(150,150,170,${0.6 - ph / 60})`);
            }
        }
        return;
    }
    if (st === 4 && Math.floor(t / 90) % 2) return;
    // Hull: a low wedge in the badge colors, with a twin-rail barrel.
    if (isMe && !tile) {
        ctx.save();
        ctx.shadowColor = col;
        ctx.shadowBlur = 24;
    }
    ctx.fillStyle = tile ? col : badgeFill(ctx, badge, 14, x, y);
    ctx.beginPath();
    ctx.moveTo(x - 26, y + 14);
    ctx.lineTo(x - 18, y - 2);
    ctx.lineTo(x - 8, y - 8);
    ctx.lineTo(x + 8, y - 8);
    ctx.lineTo(x + 18, y - 2);
    ctx.lineTo(x + 26, y + 14);
    ctx.closePath();
    ctx.fill();
    if (isMe && !tile) ctx.restore();
    ctx.fillStyle = "#e8f0ff";
    ctx.fillRect(x - 6, y - 22, 4, 16);
    ctx.fillRect(x + 2, y - 22, 4, 16);
    ctx.fillStyle = col;
    ctx.fillRect(x - 7, y - 10, 14, 5);
    if (!tile) {
        ctx.strokeStyle = badgeAccent(badge);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x - 26, y + 14);
        ctx.lineTo(x - 18, y - 2);
        ctx.lineTo(x - 8, y - 8);
        ctx.lineTo(x + 8, y - 8);
        ctx.lineTo(x + 18, y - 2);
        ctx.lineTo(x + 26, y + 14);
        ctx.stroke();
    }
    if (st === 2) {
        const pulse = tile ? 0 : Math.sin(t / 80) * 3;
        ctx.strokeStyle = "rgba(140,230,255,0.9)";
        ctx.lineWidth = tile ? 6 : 3;
        ctx.beginPath();
        ctx.arc(x, y - 6, BUB_R + pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "rgba(120,220,255,0.18)";
        ctx.fill();
    }
}

function renderFleet(ctx: CanvasRenderingContext2D, v: FleetView, t: number, me: string | null, tile: boolean) {
    const names = Array.isArray(v?.staticData?.n) ? v.staticData!.n.slice(0, MAX_PLAYERS) : [];
    const P = Array.isArray(v?.P) ? v.P.slice(0, MAX_PLAYERS) : [];
    const meIdx = me === null ? -1 : names.findIndex((n) => Array.isArray(n) && n[0] === me);
    const mine = meIdx >= 0 ? P[meIdx] : undefined;

    // Sky
    clear(ctx, "#0a0620");
    if (!tile) {
        ctx.fillStyle = "#120a33";
        ctx.fillRect(0, 600, 1000, 400);
        ctx.fillStyle = "#1a0f45";
        ctx.fillRect(0, 780, 1000, 220);
        for (let i = 0; i + 2 < STARS.length; i += 3) {
            const tw = 0.4 + 0.6 * Math.abs(Math.sin(t / 700 + i));
            ctx.fillStyle = `rgba(200,210,255,${tw.toFixed(2)})`;
            ctx.fillRect(STARS[i]!, STARS[i + 1]!, STARS[i + 2]!, STARS[i + 2]!);
        }
    }
    // Ground
    ctx.fillStyle = "#24164f";
    ctx.fillRect(0, GROUND_Y, 1000, 1000 - GROUND_Y);
    ctx.fillStyle = "#7c5cff";
    ctx.fillRect(0, GROUND_Y, 1000, 3);
    // Invasion line
    ctx.fillStyle = "rgba(255,70,110,0.35)";
    for (let x = 0; x < 1000; x += 40) ctx.fillRect(x, INVADE_Y, 22, 2);

    // Shields
    const sh = arr(v.sh, 8);
    for (let i = 0; i < sh.length; i++) {
        const m = num(sh[i]) >>> 0;
        const sx = shieldX(i, sh.length);
        for (let r = 0; r < SH_ROWS; r++)
            for (let c = 0; c < SH_COLS; c++) {
                if (!((m >>> (r * SH_COLS + c)) & 1)) continue;
                ctx.fillStyle = r === 0 ? "#7ef9ff" : (r + c) & 1 ? "#2bb5d6" : "#39cbe8";
                ctx.fillRect(sx + c * SH_CW, SH_TOP + r * SH_CH, SH_CW - (tile ? 0 : 1), SH_CH - (tile ? 0 : 1));
            }
    }

    // Formation
    const cols = clamp(Math.floor(num(v.c)), 0, 16);
    const R = arr(v.R, 8);
    const A = arr(v.a, 8);
    const D = arr(v.d, 8);
    const ox = clamp(num(v.ox), -500, 1500);
    const oy = clamp(num(v.oy), -500, 1500);
    const fr = num(v.f) ? 1 : 0;
    for (let r = 0; r < R.length; r++) {
        const am = num(A[r]);
        const dm = num(D[r]);
        const ty = clamp(Math.floor(num(R[r])), 0, 3);
        for (let c = 0; c < cols; c++) {
            if (!((am >> c) & 1)) continue;
            drawAlien(ctx, ty, ox + c * CW + CW / 2, oy + r * CH + CH / 2, fr, !!((dm >> c) & 1), tile, t);
        }
    }
    // Divers (with a little exhaust trail)
    const dv = arr(v.v, 90);
    for (let i = 0; i + 2 < dv.length; i += 3) {
        const x = num(dv[i]);
        const y = num(dv[i + 1]);
        const ty = clamp(Math.floor(num(dv[i + 2])), 0, 3);
        if (!tile) {
            ctx.fillStyle = "rgba(182,255,74,0.25)";
            ctx.fillRect(x - 3, y - 40, 6, 26);
        }
        drawAlien(ctx, ty, x, y, Math.floor(t / 120) % 2, false, tile, t);
    }

    // Saucer: a ringed orb with chasing lights.
    const u = arr(v.u, 2);
    if (u.length === 2) {
        const x = clamp(num(u[0]), -100, 1100);
        const y = SAUCER_Y;
        if (!tile) {
            ctx.save();
            ctx.shadowColor = "#ff6a3d";
            ctx.shadowBlur = 20;
        }
        circle(ctx, x, y, 16, "#ff6a3d");
        if (!tile) ctx.restore();
        ctx.strokeStyle = "#ffd0a0";
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.ellipse(x, y + 2, 38, 9, 0, 0, Math.PI * 2);
        ctx.stroke();
        if (!tile) {
            for (let k = 0; k < 5; k++) {
                const a = t / 200 + (k / 5) * Math.PI * 2;
                const c = Math.cos(a);
                if (Math.sin(a) < 0) continue;
                circle(ctx, x + c * 38, y + 2 + Math.sin(a) * 9, 3, k === Math.floor(t / 150) % 5 ? "#fff" : "#ffee88");
            }
        }
        const hp = clamp(num(u[1]), 0, 10);
        if (hp < 10) {
            ctx.fillStyle = "#401010";
            ctx.fillRect(x - 25, y - 30, 50, 5);
            ctx.fillStyle = "#ffcf5a";
            ctx.fillRect(x - 25, y - 30, 5 * hp, 5);
        }
    }

    // Player shots
    const S = arr(v.s, 400);
    ctx.fillStyle = tile ? "#fffbe0" : "rgba(255,245,170,0.35)";
    if (!tile) for (let i = 0; i + 1 < S.length; i += 2) ctx.fillRect(num(S[i]) - 4, num(S[i + 1]) - 4, 8, 22);
    ctx.fillStyle = "#fffbe0";
    for (let i = 0; i + 1 < S.length; i += 2) ctx.fillRect(num(S[i]) - 2, num(S[i + 1]), 4, 16);

    // Bombs: crackling zig-zags
    const B = arr(v.b, 200);
    ctx.strokeStyle = "#ff4f6a";
    ctx.lineWidth = tile ? 6 : 4;
    const zz = Math.floor(t / 80) % 2 ? 1 : -1;
    ctx.beginPath();
    for (let i = 0; i + 1 < B.length; i += 2) {
        const x = num(B[i]);
        const y = num(B[i + 1]);
        ctx.moveTo(x, y - 18);
        ctx.lineTo(x + 5 * zz, y - 12);
        ctx.lineTo(x - 5 * zz, y - 6);
        ctx.lineTo(x, y);
    }
    ctx.stroke();
    if (!tile) for (let i = 0; i + 1 < B.length; i += 2) circle(ctx, num(B[i]), num(B[i + 1]), 3, "#ffd0d8");

    // Bursts
    const X = arr(v.x, 4 * MAX_BURSTS);
    for (let i = 0; i + 3 < X.length; i += 4) {
        const x = num(X[i]);
        const y = num(X[i + 1]);
        const k = num(X[i + 2]);
        const age = clamp(num(X[i + 3]) / 7, 0, 1);
        const col = k === 1 ? "255,120,60" : k === 2 ? "255,200,90" : k === 3 ? "255,90,120" : "160,255,230";
        ctx.strokeStyle = `rgba(${col},${(1 - age).toFixed(2)})`;
        ctx.lineWidth = k === 3 ? 2 : 4;
        const rr = (k === 2 ? 30 : k === 3 ? 6 : 12) + age * (k === 2 ? 80 : k === 3 ? 12 : 34);
        ctx.beginPath();
        ctx.arc(x, y, rr, 0, Math.PI * 2);
        ctx.stroke();
        if (!tile && k !== 3) {
            ctx.fillStyle = `rgba(${col},${(1 - age).toFixed(2)})`;
            for (let j = 0; j < 6; j++) {
                const a = (j / 6) * Math.PI * 2 + k;
                ctx.fillRect(x + Math.cos(a) * rr * 1.2 - 2, y + Math.sin(a) * rr * 1.2 - 2, 4, 4);
            }
        }
    }

    // Cannons: everyone semi-transparent, mine last and solid.
    ctx.globalAlpha = me === null ? 0.8 : 0.5;
    for (let i = 0; i < P.length; i++) {
        if (i === meIdx) continue;
        const row = P[i];
        if (!Array.isArray(row)) continue;
        const st = num(row[1]);
        if (st === 3) continue;
        drawCannon(ctx, clamp(num(row[0]), 0, 1000), st, names[i]?.[1], false, tile, t + i * 37);
    }
    ctx.globalAlpha = 1;
    if (mine) {
        const x = clamp(num(mine[0]), 0, 1000);
        const st = num(mine[1]);
        if (st !== 3) {
            drawCannon(ctx, x, st, names[meIdx]?.[1], true, tile, t);
            const bob = Math.sin(t / 150) * 5;
            const ay = CANNON_Y - (st === 2 ? 64 : 36) + bob;
            ctx.fillStyle = "#fff";
            ctx.beginPath();
            ctx.moveTo(x, ay);
            ctx.lineTo(x - 13, ay - 20);
            ctx.lineTo(x + 13, ay - 20);
            ctx.closePath();
            ctx.fill();
        }
    }

    // Bottom strip: my cooldowns, or the roster with lives for the host.
    const dm = num(v.dm) === 1;
    if (mine) {
        const z = clamp(num(mine[4]), 0, ZAP_CD / 100);
        const b = clamp(num(mine[5]), 0, BUB_CD / 100);
        const meter = (x: number, label: string, frac: number, col: string) => {
            ctx.fillStyle = "#120a33";
            ctx.fillRect(x, 962, 300, 26);
            ctx.fillStyle = frac >= 1 ? col : "rgba(255,255,255,0.35)";
            ctx.fillRect(x, 962, 300 * frac, 26);
            text(ctx, frac >= 1 ? `${label} READY` : label, x + 150, 976, tile ? 22 : 16, frac >= 1 ? "#1a1040" : "#fff");
        };
        meter(120, "ZAP", 1 - z / (ZAP_CD / 100), "#ffe066");
        meter(580, "SHIELD", 1 - b / (BUB_CD / 100), "#7ef9ff");
    } else if (me === null && !tile && P.length) {
        const n = P.length;
        const sp = Math.min(60, 960 / n);
        const r = clamp(sp * 0.36, 6, 14);
        for (let i = 0; i < n; i++) {
            const row = P[i]!;
            const x = 500 - (sp * n) / 2 + sp * (i + 0.5);
            const out = num(row[1]) === 3;
            ctx.globalAlpha = out ? 0.3 : 1;
            drawAvatar(ctx, badgeAv(names[i]?.[1]), x, 966, r);
            ctx.globalAlpha = 1;
            if (!dm) {
                const lv = clamp(Math.floor(num(row[2])), 0, LIVES);
                for (let k = 0; k < LIVES; k++) {
                    ctx.fillStyle = k < lv ? "#ff6b8a" : "#3a2a5a";
                    ctx.fillRect(x - 9 + k * 7, 985, 5, 6);
                }
            }
        }
    }

    // HUD
    ctx.fillStyle = "#06031a";
    ctx.fillRect(0, 0, 1000, TOP);
    ctx.fillStyle = "#7c5cff";
    ctx.fillRect(0, TOP - 4, 1000, 4);
    const fs = tile ? 38 : 28;
    const w = clamp(Math.floor(num(v.w)), 0, 999);
    text(ctx, `WAVE ${w}`, 22, TOP / 2, fs, "#ffd166", "left");
    let alive = 0;
    let lives = 0;
    for (const row of P) {
        if (num(row?.[1]) !== 3) alive++;
        lives += clamp(num(row?.[2]), 0, LIVES);
    }
    if (mine) {
        if (dm) text(ctx, "PRACTICE", 500, TOP / 2, tile ? 30 : 22, "#9be7ff");
        else {
            const lv = clamp(Math.floor(num(mine[2])), 0, LIVES);
            for (let k = 0; k < LIVES; k++) drawHeart(ctx, 455 + k * 45, TOP / 2, k < lv ? "#ff6b8a" : "#3a2a5a");
        }
        text(ctx, String(clamp(Math.floor(num(mine[3])), 0, 9999999)), 978, TOP / 2, fs, "#fff", "right");
    } else {
        text(ctx, dm ? `SHIPS ${alive}` : `SHIPS ${alive}/${P.length}  LIVES ${lives}`, 500, TOP / 2, tile ? 30 : 22, "#9be7ff");
        let left = 0;
        for (let r = 0; r < A.length; r++) {
            let m = num(A[r]) >>> 0;
            for (let k = 0; k < 16 && m; k++, m >>>= 1) left += m & 1;
        }
        text(ctx, `ALIENS ${left + Math.floor(dv.length / 3)}`, 978, TOP / 2, tile ? 30 : 22, "#b6ff4a", "right");
    }

    // Overlays
    const an = num(v.an, -1);
    const ph = num(v.ph);
    if (ph === 0 && an >= 0) {
        const k = an / 10;
        ctx.globalAlpha = clamp(Math.min(k * 4, (ANNOUNCE_MS / 1000 - k) * 3), 0, 1);
        text(ctx, `WAVE ${w}`, 500, 470, tile ? 110 : 90, "#fff", "center", tile ? 0 : 20);
        const tag = w >= 4 ? "THEY DIVE!" : w === 3 ? "SWOOPERS!" : w === 2 ? "ARMOR UP!" : "HOLD THE LINE!";
        text(ctx, tag, 500, 560, tile ? 54 : 40, "#ffd166", "center", tile ? 0 : 12);
        ctx.globalAlpha = 1;
    } else if (ph === 2) {
        ctx.fillStyle = "rgba(0,0,0,0.65)";
        ctx.fillRect(0, 400, 1000, 200);
        text(ctx, num(v.end) === 1 ? "THE FLEET LANDED" : "ALL SHIPS DOWN", 500, 500, tile ? 64 : 54, "#ff5a7a", "center", tile ? 0 : 20);
    }
    if (mine && num(mine[1]) === 3 && ph !== 2) {
        text(ctx, "OUT · WATCHING", 500, 680, tile ? 50 : 36, "#ff9db0", "center", tile ? 0 : 10);
    } else if (mine && num(mine[1]) === 1) {
        text(ctx, "HIT!", 500, 680, tile ? 60 : 44, "#ff8a5a", "center", tile ? 0 : 10);
    }
    if (!tile) scanlines(ctx, 0.06);
}

function drawHeart(ctx: CanvasRenderingContext2D, x: number, y: number, col: string) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x, y + 12);
    ctx.bezierCurveTo(x - 20, y - 2, x - 10, y - 16, x, y - 6);
    ctx.bezierCurveTo(x + 10, y - 16, x + 20, y - 2, x, y + 12);
    ctx.fill();
}
