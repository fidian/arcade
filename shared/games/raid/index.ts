// Boss raid (co-op): one giant machine, the GEARHEART, sits in the middle of a round
// arena. Everyone attacks it together while dodging its telegraphed patterns (red first,
// then it hits): rotating laser sweeps, shockwave rings, homing orbs, ground slams and
// chasing minions. Three phases. Downed players are revived by standing next to them.
//
// The boss's patterns come from a seeded RNG at fixed times, so the view only carries
// pattern ids, ages and parameters; render() draws the shapes.
import { circle, clear, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAv, badgeColor, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Dir, Fx, Input, SoundTable } from "../../types";

const TAU = Math.PI * 2;
const CX = 500;
const CY = 548; // arena centre (HUD above)
const AR = 432; // arena radius
const BR = 96; // boss radius
const PR = 19; // player radius
const SPEED = 290; // px/s at full stick
const DASH_V = 680;
const DASH_MS = 210;
const IFRAME_MS = 400;
const DASH_CD = 950;
const HURT_INV = 1400;
const HEARTS = 3;
const REVIVE_MS = 2000;
const REVIVE_R = 64;
const OUT_MS = 15000;
const DEMO_UP_MS = 6000;
const MELEE_R = 80; // reach from the boss's surface
const SWING_CD = 280;
const COMBO_MS = 650;
const SWING_R = 90; // swing reach for orbs / minions
const COMBO_DMG = [9, 11, 20];
const SHOT_MS = 420;
const SHOT_DMG = 4;
const SHOT_R = 270; // auto-shot reach from the boss's surface
const HP_BASE = 1500;
const HP_PER = 2200;
const INTRO_MS = 3000;
const TRANS_MS = 2600;
const WIN_MS = 3500;
const LOSE_MS = 2500;
const DEMO_WIN_MS = 6500;
const WP_OPEN = 2600;
const WP_ARC = 0.5; // half-width (rad) of the weak-point side
const SURV_PER_S = 3;
const REVIVE_PTS = 150;
const WIN_PTS = 1000;
const MINION_PTS = 25;
const ORB_PTS = 10;
const MAX_ATT = 16;
const MAX_ORBS = 20;
const MAX_MIN = 18;
const MAX_VFX = 16;
const ORB_R = 15;
const MIN_R = 17;
const MIN_HP = 30;
const BEAM_HALF = 15;
const RING_HALF = 12;
const RING_TEL = 1100;

// Attack (pattern) ids.
const LASER = 0;
const RING = 1;
const SLAM = 2;
const ORBS = 3;
const PORTAL = 4;

// Phases of the fight.
const PH_INTRO = 0;
const PH_FIGHT = 1;
const PH_TRANS = 2;
const PH_WIN = 3;
const PH_LOSE = 4;

interface RP {
    id: string;
    av: Avatar;
    x: number;
    y: number;
    sa: number;
    sm: number;
    face: number;
    st: 0 | 1 | 2; // up, downed, out
    hearts: number;
    inv: number; // ms of hurt invulnerability
    dash: number; // ms of dash movement left
    ifr: number; // ms of dash i-frames left
    dashCd: number;
    dvx: number;
    dvy: number;
    swingT: number; // ms since last swing
    swingCd: number;
    combo: number;
    shotT: number;
    shotVis: number;
    shots: number;
    downT: number;
    rv: number; // revive progress ms
    dmg: number;
    revives: number;
    surv: number; // ms spent up while fighting
    extra: number; // minion / orb points
    bonus: number;
}

interface Att {
    ty: number;
    t0: number;
    tel: number;
    dur: number;
    a: number;
    b: number;
    c: number;
    live: boolean;
    fired: boolean;
}

interface Orb {
    x: number;
    y: number;
    a: number;
    sp: number;
    life: number;
    tgt: string;
}

interface Minion {
    x: number;
    y: number;
    hp: number;
    life: number;
}

interface Vfx {
    x: number;
    y: number;
    k: number; // 0 dmg number, 1 crit number, 2 orb pop, 3 minion pop, 4 player hit, 5 revive, 6 slam impact
    t: number;
    v: number;
}

export interface RaidState {
    rng: Rng;
    demo: boolean;
    ps: RP[];
    ph: number;
    phT: number;
    bp: number; // boss phase 1..3
    hp: number;
    max: number;
    time: number;
    att: Att[];
    orbs: Orb[];
    mins: Minion[];
    vfx: Vfx[];
    nextAt: number;
    lastPat: number;
    wpA: number;
    wpEnd: number;
    wpNext: number;
    hitT: number;
    eye: number;
    endAt: number;
    won: boolean;
    fights: number;
    ver: number;
    fx: Fx[];
    once: Set<string>;
}

export interface RaidStatic {
    n: [string, Badge][];
}

/**
 * Player row: [x, y, st, hearts, face 0..15, flags, score, revive tenths 0..20, seconds to out].
 * flags: 1 dashing, 2 hurt-blink, 4 shooting, 8 swinging, 16/32 combo step.
 */
type PV = number[];

export interface RaidView {
    ph: number;
    bp: number;
    hp: number; // permille
    pt: number; // phase time, tenths (capped)
    tl: number; // seconds left (scored)
    dm: number; // 1 = practice
    ey: number; // eye angle 0..63
    hf: number; // boss hit flash
    wp: number[]; // [angle 0..63, tenths left] while the weak point is open
    a: number[]; // attacks, 6 each: [type, age/10ms, tel/10ms, p1, p2, p3]
    o: number[]; // orbs [x, y, ...]
    m: number[]; // minions [x, y, ...]
    p: PV[];
    e: number[]; // effects, 5 each: [x, y, kind, age tenths, value]
    staticData?: RaidStatic;
    fx?: unknown;
}

const sounds: SoundTable = {
    warn: [
        { f: 880, to: 660, d: 0.1, v: 0.1 },
        { f: 880, to: 660, d: 0.1, v: 0.1, at: 0.15 },
    ],
    laser: [
        { f: 110, to: 220, d: 0.5, w: "sawtooth", v: 0.13 },
        { f: 900, to: 1400, d: 0.3, w: "square", v: 0.04 },
    ],
    ring: [
        { f: 190, to: 50, d: 0.45, w: "sine", v: 0.32 },
        { f: 500, d: 0.18, noise: true, v: 0.1 },
    ],
    slam: [
        { f: 200, d: 0.35, noise: true, v: 0.3 },
        { f: 95, to: 35, d: 0.4, w: "sine", v: 0.4 },
    ],
    orb: [{ f: 420, to: 950, d: 0.18, w: "triangle", v: 0.14 }],
    portal: [{ f: 320, to: 120, d: 0.35, w: "square", v: 0.09 }],
    hit: [
        { f: 240, to: 110, d: 0.06, v: 0.18 },
        { f: 1200, d: 0.04, noise: true, v: 0.1 },
    ],
    crit: [
        { f: 880, to: 1500, d: 0.08, v: 0.16 },
        { f: 220, to: 90, d: 0.12, w: "sawtooth", v: 0.16, at: 0.03 },
    ],
    swing: [{ f: 2400, d: 0.05, noise: true, v: 0.07 }],
    zap: [{ f: 1300, to: 700, d: 0.04, w: "triangle", v: 0.05 }],
    dash: [{ f: 300, to: 900, d: 0.1, w: "sawtooth", v: 0.1 }],
    hurt: [{ f: 420, to: 90, d: 0.28, v: 0.22 }],
    down: [{ f: 520, to: 55, d: 0.7, w: "sawtooth", v: 0.2 }],
    revive: [
        { f: 523, d: 0.08, w: "triangle", v: 0.2 },
        { f: 659, d: 0.08, w: "triangle", v: 0.2, at: 0.08 },
        { f: 1047, d: 0.2, w: "triangle", v: 0.2, at: 0.16 },
    ],
    pop: [{ f: 700, to: 1500, d: 0.07, v: 0.12 }],
    open: [
        { f: 660, d: 0.08, w: "triangle", v: 0.2 },
        { f: 990, d: 0.14, w: "triangle", v: 0.2, at: 0.08 },
    ],
    roar: [
        { f: 85, to: 38, d: 1.1, w: "sawtooth", v: 0.3 },
        { f: 300, d: 0.9, noise: true, v: 0.14 },
    ],
    go: [
        { f: 660, d: 0.08, v: 0.22 },
        { f: 1320, d: 0.25, v: 0.22, at: 0.08 },
    ],
    win: [
        { f: 523, d: 0.12, w: "triangle", v: 0.25 },
        { f: 659, d: 0.12, w: "triangle", v: 0.25, at: 0.12 },
        { f: 784, d: 0.12, w: "triangle", v: 0.25, at: 0.24 },
        { f: 1047, d: 0.5, w: "triangle", v: 0.25, at: 0.36 },
        { f: 200, d: 0.6, noise: true, v: 0.2 },
    ],
    lose: [
        { f: 392, d: 0.25, w: "triangle", v: 0.22 },
        { f: 330, d: 0.25, w: "triangle", v: 0.22, at: 0.25 },
        { f: 262, d: 0.6, w: "triangle", v: 0.22, at: 0.5 },
    ],
};

// ------------------------------------------------------------------ helpers

function angDiff(a: number, b: number) {
    let d = (a - b) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    return d;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

function newPlayer(p: ArenaPlayer): RP {
    return {
        id: p.id,
        av: p.av,
        x: CX,
        y: CY + AR * 0.72,
        sa: 0,
        sm: 0,
        face: -Math.PI / 2,
        st: 0,
        hearts: HEARTS,
        inv: 0,
        dash: 0,
        ifr: 0,
        dashCd: 0,
        dvx: 0,
        dvy: 0,
        swingT: 1e6,
        swingCd: 0,
        combo: 0,
        shotT: 0,
        shotVis: 0,
        shots: 0,
        downT: 0,
        rv: 0,
        dmg: 0,
        revives: 0,
        surv: 0,
        extra: 0,
        bonus: 0,
    };
}

function emit(s: RaidState, snd: string, p?: string) {
    if (p) {
        s.fx.push({ p, s: snd });
        return;
    }
    if (s.once.has(snd)) return;
    s.once.add(snd);
    s.fx.push({ s: snd });
}

function vfx(s: RaidState, x: number, y: number, k: number, v = 0) {
    if (s.vfx.length >= MAX_VFX) s.vfx.shift();
    s.vfx.push({ x, y, k, t: s.time, v });
}

/** Players counting toward difficulty (everyone not out). */
function scaleN(s: RaidState) {
    let n = 0;
    for (const p of s.ps) if (p.st !== 2) n++;
    return Math.max(1, n);
}

function upPlayers(s: RaidState) {
    return s.ps.filter((p) => p.st === 0);
}

function placeRing(s: RaidState) {
    const n = s.ps.length;
    const off = -Math.PI / 2;
    s.ps.forEach((p, i) => {
        const a = off + (i / Math.max(1, n)) * TAU;
        const rr = AR * (n > 24 ? (i % 2 ? 0.62 : 0.78) : 0.72);
        p.x = CX + Math.cos(a) * rr;
        p.y = CY + Math.sin(a) * rr;
        p.face = a + Math.PI;
    });
}

function resetFighter(p: RP) {
    p.st = 0;
    p.hearts = HEARTS;
    p.inv = 0;
    p.dash = p.ifr = p.dashCd = 0;
    p.downT = 0;
    p.rv = 0;
    p.swingT = 1e6;
}

function startFight(s: RaidState) {
    s.fights++;
    s.ph = PH_INTRO;
    s.phT = 0;
    s.bp = 1;
    s.max = HP_BASE + HP_PER * scaleN(s);
    s.hp = s.max;
    s.att = [];
    s.orbs = [];
    s.mins = [];
    s.wpEnd = 0;
    s.lastPat = -1;
    for (const p of s.ps) resetFighter(p);
    placeRing(s);
}

// ------------------------------------------------------------------ patterns

function add(s: RaidState, ty: number, delay: number, tel: number, dur: number, a = 0, b = 0, c = 0) {
    if (s.att.length >= MAX_ATT) return;
    s.att.push({ ty, t0: s.time + delay, tel, dur, a, b, c, live: false, fired: false });
}

const ringDur = (speed: number) => Math.ceil(((AR + 40 - BR) / speed) * 1000);
const randAngle = (s: RaidState) => r2(s.rng.next() * TAU);

function sweep(s: RaidState, delay: number, arms: number, w: number, dur: number) {
    add(s, LASER, delay, 1300, dur, randAngle(s), r2((s.rng.next() < 0.5 ? -1 : 1) * w), arms);
    return delay + 1300 + dur;
}

function ring(s: RaidState, delay: number, speed: number, gap: boolean) {
    add(s, RING, delay, RING_TEL, ringDur(speed), gap ? randAngle(s) : -1, speed, 0.55);
    return delay + RING_TEL + ringDur(speed);
}

function slams(s: RaidState, delay: number, k: number, r: number, tel: number) {
    const ups = s.rng.shuffle(upPlayers(s));
    for (let i = 0; i < k; i++) {
        let x: number;
        let y: number;
        const p = ups[i];
        if (p) {
            x = p.x + s.rng.range(-25, 25);
            y = p.y + s.rng.range(-25, 25);
        } else {
            const a = s.rng.next() * TAU;
            const d = s.rng.range(BR + 70, AR - 50);
            x = CX + Math.cos(a) * d;
            y = CY + Math.sin(a) * d;
        }
        const d = Math.hypot(x - CX, y - CY);
        if (d > AR - 30) {
            x = CX + ((x - CX) / d) * (AR - 30);
            y = CY + ((y - CY) / d) * (AR - 30);
        }
        add(s, SLAM, delay, tel, 450, Math.round(x), Math.round(y), r);
    }
    return delay + tel + 450;
}

function orbs(s: RaidState, delay: number, count: number) {
    const ups = upPlayers(s);
    let a = randAngle(s);
    if (ups.length) {
        const p = ups[s.rng.int(ups.length)]!;
        a = r2(Math.atan2(p.y - CY, p.x - CX));
    }
    add(s, ORBS, delay, 850, 0, a, Math.min(8, count));
    return delay + 850 + 1500;
}

function portals(s: RaidState, delay: number, n: number, each: number) {
    for (let i = 0; i < n; i++) {
        const a = s.rng.next() * TAU;
        add(s, PORTAL, delay + i * 250, 1100, 0, Math.round(CX + Math.cos(a) * (AR - 45)), Math.round(CY + Math.sin(a) * (AR - 45)), Math.min(6, each));
    }
    return delay + n * 250 + 1100 + 1200;
}

/** Start the boss's next pattern (chosen with the seeded RNG). */
function schedule(s: RaidState) {
    const n = scaleN(s);
    const k = Math.min(8, 1 + Math.floor(n / 4));
    const extra = Math.floor(n / 8);
    const pick = (m: number) => {
        let i = s.rng.int(m);
        if (i === s.lastPat) i = (i + 1) % m;
        s.lastPat = i;
        return i;
    };
    let len = 0;
    if (s.bp === 1) {
        switch (pick(4)) {
            case 0:
                len = sweep(s, 0, n >= 10 ? 2 : 1, 0.85, 3600);
                break;
            case 1:
                len = ring(s, 0, 250, true);
                break;
            case 2:
                len = slams(s, 0, k, 115, 1500);
                break;
            default:
                len = orbs(s, 0, 2 + Math.floor(n / 10));
        }
        len += 2000;
    } else if (s.bp === 2) {
        switch (pick(5)) {
            case 0:
                len = sweep(s, 0, n >= 12 ? 3 : 2, 1.05, 4200);
                ring(s, 2200, 260, true);
                break;
            case 1:
                ring(s, 0, 280, true);
                len = ring(s, 800, 280, false);
                break;
            case 2:
                slams(s, 0, Math.min(8, k + 1), 125, 1300);
                len = slams(s, 900, k, 125, 1300);
                break;
            case 3:
                portals(s, 0, 2, 2 + extra);
                len = orbs(s, 600, 2 + extra);
                break;
            default:
                orbs(s, 0, 3 + extra);
                len = slams(s, 400, k, 110, 1400);
        }
        len += 1500;
    } else {
        switch (pick(5)) {
            case 0:
                len = sweep(s, 0, n >= 12 ? 4 : 3, 1.25, 4500);
                orbs(s, 1500, 2 + extra);
                break;
            case 1:
                ring(s, 0, 310, true);
                ring(s, 650, 310, false);
                len = ring(s, 1300, 310, true);
                break;
            case 2:
                slams(s, 0, k, 120, 1100);
                slams(s, 700, k, 120, 1100);
                len = slams(s, 1400, k, 120, 1100);
                break;
            case 3:
                portals(s, 0, 3, 2 + extra);
                len = Math.max(2600, ring(s, 800, 290, true));
                break;
            default:
                len = sweep(s, 0, 4, 0.7, 3800);
                slams(s, 1200, k, 110, 1200);
        }
        len += 1000;
    }
    s.nextAt = s.time + len;
    emit(s, "warn");
}

// ------------------------------------------------------------------ combat

function hurt(s: RaidState, p: RP) {
    if (p.st !== 0 || p.inv > 0 || p.ifr > 0) return false;
    p.hearts--;
    p.inv = HURT_INV;
    vfx(s, p.x, p.y, 4);
    if (p.hearts <= 0) {
        p.hearts = 0;
        p.st = 1;
        p.downT = 0;
        p.rv = 0;
        p.dash = 0;
        emit(s, "down");
    } else emit(s, "hurt", p.id);
    return true;
}

function bossHitAngleOk(s: RaidState, p: RP) {
    if (s.time >= s.wpEnd) return false;
    return Math.abs(angDiff(Math.atan2(p.y - CY, p.x - CX), s.wpA)) < WP_ARC;
}

/** Damage the boss. Returns the damage dealt (0 when it can't be hurt). */
function dealBoss(s: RaidState, p: RP, amount: number, popup: boolean) {
    if (s.ph !== PH_FIGHT || s.hp <= 0) return 0;
    const crit = bossHitAngleOk(s, p);
    const real = Math.min(s.hp, crit ? amount * 2 : amount);
    s.hp -= real;
    p.dmg += real;
    s.hitT = s.time;
    if (popup) {
        const a = Math.atan2(p.y - CY, p.x - CX);
        // numbers only for big hits (combo finisher or weak point), to keep it readable
        if (crit || p.combo === 2) vfx(s, CX + Math.cos(a) * (BR + 4), CY + Math.sin(a) * (BR + 4), crit ? 1 : 0, Math.round(real));
        emit(s, crit ? "crit" : "hit", p.id);
    }
    if (s.hp <= 0) {
        s.hp = 0;
        victory(s);
    } else if ((s.bp === 1 && s.hp <= (s.max * 2) / 3) || (s.bp === 2 && s.hp <= s.max / 3)) {
        s.bp++;
        s.ph = PH_TRANS;
        s.phT = 0;
        clearHazards(s);
        emit(s, "roar");
    }
    return real;
}

function clearHazards(s: RaidState) {
    for (const o of s.orbs) vfx(s, o.x, o.y, 2);
    for (const m of s.mins) vfx(s, m.x, m.y, 3);
    s.att = [];
    s.orbs = [];
    s.mins = [];
    s.wpEnd = 0;
    s.lastPat = -1;
}

function victory(s: RaidState) {
    s.ph = PH_WIN;
    s.phT = 0;
    s.won = true;
    clearHazards(s);
    for (const p of s.ps) if (p.st !== 2 && !s.demo) p.bonus += WIN_PTS;
    if (!s.demo) s.endAt = s.time + WIN_MS;
    emit(s, "win");
}

function swing(s: RaidState, p: RP) {
    if (p.st !== 0 || p.swingCd > 0 || s.ph === PH_WIN || s.ph === PH_LOSE) return;
    p.combo = p.swingT < COMBO_MS ? (p.combo + 1) % 3 : 0;
    p.swingT = 0;
    p.swingCd = SWING_CD;
    const dmg = COMBO_DMG[p.combo]!;
    const d = Math.hypot(p.x - CX, p.y - CY);
    let hit = false;
    if (d - BR < MELEE_R) {
        p.face = Math.atan2(CY - p.y, CX - p.x);
        if (dealBoss(s, p, dmg, true) > 0) hit = true;
    }
    for (let i = s.orbs.length - 1; i >= 0; i--) {
        const o = s.orbs[i]!;
        if (Math.hypot(o.x - p.x, o.y - p.y) < SWING_R) {
            vfx(s, o.x, o.y, 2);
            s.orbs.splice(i, 1);
            p.extra += ORB_PTS;
            hit = true;
            emit(s, "pop", p.id);
        }
    }
    for (let i = s.mins.length - 1; i >= 0; i--) {
        const m = s.mins[i]!;
        if (Math.hypot(m.x - p.x, m.y - p.y) < SWING_R) {
            m.hp -= dmg * 2;
            hit = true;
            if (m.hp <= 0) {
                vfx(s, m.x, m.y, 3);
                s.mins.splice(i, 1);
                p.extra += MINION_PTS;
                emit(s, "pop", p.id);
            }
        }
    }
    if (!hit) emit(s, "swing", p.id);
}

function dash(s: RaidState, p: RP, a: number) {
    if (p.st !== 0 || p.dashCd > 0 || s.ph === PH_WIN || s.ph === PH_LOSE || !Number.isFinite(a)) return;
    p.dvx = Math.cos(a) * DASH_V;
    p.dvy = Math.sin(a) * DASH_V;
    p.face = a;
    p.dash = DASH_MS;
    p.ifr = IFRAME_MS;
    p.dashCd = DASH_CD;
    emit(s, "dash", p.id);
}

function confine(p: RP) {
    const dx = p.x - CX;
    const dy = p.y - CY;
    const d = Math.hypot(dx, dy);
    if (d > AR - PR) {
        p.x = CX + (dx / d) * (AR - PR);
        p.y = CY + (dy / d) * (AR - PR);
    } else if (d < BR + PR) {
        const k = d > 0.01 ? 1 / d : 0;
        const nx = k ? dx * k : 0;
        const ny = k ? dy * k : 1;
        p.x = CX + nx * (BR + PR);
        p.y = CY + ny * (BR + PR);
    }
}

function trigger(s: RaidState, at: Att) {
    switch (at.ty) {
        case LASER:
            emit(s, "laser");
            break;
        case RING:
            emit(s, "ring");
            break;
        case SLAM:
            emit(s, "slam");
            vfx(s, at.a, at.b, 6, at.c);
            for (const p of s.ps) {
                if (p.st === 0 && Math.hypot(p.x - at.a, p.y - at.b) < at.c + PR * 0.5) hurt(s, p);
            }
            break;
        case ORBS: {
            emit(s, "orb");
            const n = Math.max(1, at.b);
            for (let i = 0; i < n && s.orbs.length < MAX_ORBS; i++) {
                const a = at.a + (i - (n - 1) / 2) * 0.45;
                const ups = upPlayers(s);
                const t = ups.length ? ups[(i + s.rng.int(ups.length)) % ups.length]!.id : "";
                s.orbs.push({
                    x: CX + Math.cos(a) * (BR + 10),
                    y: CY + Math.sin(a) * (BR + 10),
                    a,
                    sp: s.bp === 3 ? 200 : s.bp === 2 ? 175 : 150,
                    life: 6500,
                    tgt: t,
                });
            }
            break;
        }
        case PORTAL: {
            emit(s, "portal");
            for (let i = 0; i < at.c && s.mins.length < MAX_MIN; i++) {
                const a = (i / Math.max(1, at.c)) * TAU;
                s.mins.push({ x: at.a + Math.cos(a) * 18, y: at.b + Math.sin(a) * 18, hp: MIN_HP, life: 15000 });
            }
            break;
        }
    }
}

function laserHits(s: RaidState, at: Att, age: number) {
    const base = at.a + (at.b * (age - at.tel)) / 1000;
    const arms = Math.max(1, Math.min(6, at.c));
    for (const p of s.ps) {
        if (p.st !== 0) continue;
        const dx = p.x - CX;
        const dy = p.y - CY;
        const d = Math.hypot(dx, dy);
        if (d < BR - 5) continue;
        const pa = Math.atan2(dy, dx);
        for (let k = 0; k < arms; k++) {
            const rel = angDiff(pa, base + (k * TAU) / arms);
            if (Math.cos(rel) > 0 && d * Math.abs(Math.sin(rel)) < BEAM_HALF + PR * 0.7) {
                hurt(s, p);
                break;
            }
        }
    }
}

function ringHits(s: RaidState, at: Att, age: number) {
    const r = BR + (at.b * (age - at.tel)) / 1000;
    for (const p of s.ps) {
        if (p.st !== 0) continue;
        const dx = p.x - CX;
        const dy = p.y - CY;
        const d = Math.hypot(dx, dy);
        if (Math.abs(d - r) > RING_HALF + PR * 0.4) continue;
        if (at.a >= 0 && Math.abs(angDiff(Math.atan2(dy, dx), at.a)) < at.c) continue; // in the gap
        hurt(s, p);
    }
}

function nearestUp(s: RaidState, x: number, y: number): RP | null {
    let best: RP | null = null;
    let bd = 1e12;
    for (const p of s.ps) {
        if (p.st !== 0) continue;
        const d = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d < bd) {
            bd = d;
            best = p;
        }
    }
    return best;
}

function stepHazards(s: RaidState, dt: number) {
    const sec = dt / 1000;
    // Patterns
    for (const at of s.att) {
        const age = s.time - at.t0;
        if (age < 0) continue;
        if (!at.live) at.live = true;
        if (!at.fired && age >= at.tel) {
            at.fired = true;
            trigger(s, at);
        }
        if (age >= at.tel && age < at.tel + at.dur) {
            if (at.ty === LASER) laserHits(s, at, age);
            else if (at.ty === RING) ringHits(s, at, age);
        }
    }
    s.att = s.att.filter((at) => s.time - at.t0 < at.tel + at.dur);
    // Homing orbs
    for (let i = s.orbs.length - 1; i >= 0; i--) {
        const o = s.orbs[i]!;
        o.life -= dt;
        let tg = s.ps.find((p) => p.id === o.tgt && p.st === 0) ?? null;
        if (!tg) {
            tg = nearestUp(s, o.x, o.y);
            o.tgt = tg ? tg.id : "";
        }
        if (tg) {
            const want = Math.atan2(tg.y - o.y, tg.x - o.x);
            const d = angDiff(want, o.a);
            const turn = 2.0 * sec;
            o.a += Math.max(-turn, Math.min(turn, d));
        }
        o.x += Math.cos(o.a) * o.sp * sec;
        o.y += Math.sin(o.a) * o.sp * sec;
        let gone = o.life <= 0 || Math.hypot(o.x - CX, o.y - CY) > AR + 10;
        if (!gone) {
            for (const p of s.ps) {
                if (p.st === 0 && Math.hypot(p.x - o.x, p.y - o.y) < ORB_R + PR - 3 && hurt(s, p)) {
                    gone = true;
                    break;
                }
            }
        }
        if (gone) {
            vfx(s, o.x, o.y, 2);
            s.orbs.splice(i, 1);
        }
    }
    // Minions
    const msp = s.bp === 3 ? 160 : s.bp === 2 ? 140 : 120;
    for (let i = s.mins.length - 1; i >= 0; i--) {
        const m = s.mins[i]!;
        m.life -= dt;
        const tg = nearestUp(s, m.x, m.y);
        if (tg) {
            const d = Math.hypot(tg.x - m.x, tg.y - m.y);
            if (d > 1) {
                let ux = (tg.x - m.x) / d;
                let uy = (tg.y - m.y) / d;
                // walk around the boss instead of into it
                const rx = m.x - CX;
                const ry = m.y - CY;
                const rd = Math.hypot(rx, ry) || 1;
                const nx = rx / rd;
                const ny = ry / rd;
                const into = ux * nx + uy * ny;
                if (rd < BR + MIN_R + 40 && into < 0) {
                    ux -= into * nx;
                    uy -= into * ny;
                    let ul = Math.hypot(ux, uy);
                    if (ul < 0.2) {
                        ux = -ny;
                        uy = nx;
                        ul = 1;
                    }
                    ux /= ul;
                    uy /= ul;
                }
                m.x += ux * msp * sec;
                m.y += uy * msp * sec;
            }
        }
        // stay out of the boss and inside the arena
        const dx = m.x - CX;
        const dy = m.y - CY;
        const dc = Math.hypot(dx, dy) || 1;
        if (dc < BR + MIN_R) {
            m.x = CX + (dx / dc) * (BR + MIN_R);
            m.y = CY + (dy / dc) * (BR + MIN_R);
        } else if (dc > AR - MIN_R) {
            m.x = CX + (dx / dc) * (AR - MIN_R);
            m.y = CY + (dy / dc) * (AR - MIN_R);
        }
        let gone = m.life <= 0;
        if (!gone) {
            for (const p of s.ps) {
                if (p.st === 0 && Math.hypot(p.x - m.x, p.y - m.y) < MIN_R + PR - 2 && hurt(s, p)) {
                    gone = true;
                    break;
                }
            }
        }
        if (gone) {
            vfx(s, m.x, m.y, 3);
            s.mins.splice(i, 1);
        }
    }
}

function stepRevive(s: RaidState, dt: number) {
    for (const p of s.ps) {
        if (p.st !== 1) continue;
        p.downT += dt;
        let helper: RP | null = null;
        for (const q of s.ps) {
            if (q.st === 0 && Math.hypot(q.x - p.x, q.y - p.y) < REVIVE_R) {
                helper = q;
                break;
            }
        }
        if (helper) p.rv += dt;
        else p.rv = Math.max(0, p.rv - dt);
        if (p.rv >= REVIVE_MS || (s.demo && p.downT >= DEMO_UP_MS)) {
            if (helper && p.rv >= REVIVE_MS) helper.revives++;
            p.st = 0;
            p.hearts = p.rv >= REVIVE_MS ? 2 : HEARTS;
            p.inv = 1600;
            p.rv = 0;
            p.downT = 0;
            vfx(s, p.x, p.y, 5);
            emit(s, "revive");
        } else if (!s.demo && p.downT >= OUT_MS) {
            p.st = 2;
            p.rv = 0;
        }
    }
}

function stepFight(s: RaidState, dt: number) {
    if (s.time >= s.nextAt && s.att.length < MAX_ATT - 6) schedule(s);
    // Weak point
    if (s.time >= s.wpNext) {
        s.wpA = randAngle(s);
        s.wpEnd = s.time + WP_OPEN;
        s.wpNext = s.time + (s.bp === 3 ? 5500 : 7000);
        emit(s, "open");
    }
    stepHazards(s, dt);
    // Auto-shots and survival
    for (const p of s.ps) {
        if (p.st !== 0) continue;
        p.surv += dt;
        p.shotT -= dt;
        if (p.shotT <= 0 && p.swingT > 500) {
            const d = Math.hypot(p.x - CX, p.y - CY) - BR;
            if (d < SHOT_R) {
                p.shotT = SHOT_MS;
                p.shotVis = 160;
                p.shots++;
                if (p.shots % 2 === 0) emit(s, "zap", p.id);
                dealBoss(s, p, SHOT_DMG, false);
                if (s.ph !== PH_FIGHT) return;
            }
        }
    }
}

// ------------------------------------------------------------------ game

const DIR_A: Record<Dir, number> = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 };

export const raid: ArenaGame<RaidState, RaidView> = {
    id: "raid",
    label: "Boss raid",
    kind: "arena",
    badge: "CO-OP",
    timeLimitSec: 180,
    help: "Move: drag / arrows · Tap or Space = attack near the boss · Flick or Shift = dash · Revive friends!",
    sounds,

    init(seed, players, demo) {
        const s: RaidState = {
            rng: new Rng(seed),
            demo,
            ps: players.map(newPlayer),
            ph: PH_INTRO,
            phT: 0,
            bp: 1,
            hp: 1,
            max: 1,
            time: 0,
            att: [],
            orbs: [],
            mins: [],
            vfx: [],
            nextAt: 0,
            lastPat: -1,
            wpA: 0,
            wpEnd: 0,
            wpNext: 0,
            hitT: -1e9,
            eye: Math.PI / 2,
            endAt: 0,
            won: false,
            fights: 0,
            ver: 1,
            fx: [],
            once: new Set(),
        };
        startFight(s);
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
        const a = s.rng.next() * TAU;
        p.x = CX + Math.cos(a) * AR * 0.75;
        p.y = CY + Math.sin(a) * AR * 0.75;
        p.face = a + Math.PI;
        p.inv = 1500;
        s.ps.push(p);
        // a stronger boss for a bigger raid (keeps the same fraction of health)
        const f = s.hp / s.max;
        s.max += HP_PER;
        if (s.ph !== PH_WIN) s.hp = Math.max(1, Math.round(s.max * f));
        s.ver++;
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        s.ps.splice(i, 1);
        const f = s.hp / s.max;
        s.max = Math.max(HP_BASE + HP_PER, s.max - HP_PER);
        if (s.ph !== PH_WIN && s.hp > 0) s.hp = Math.max(1, Math.round(s.max * f));
        for (const o of s.orbs) if (o.tgt === id) o.tgt = "";
        s.ver++;
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p) return;
        switch (ev.k) {
            case "stick":
                if (!Number.isFinite(ev.a) || !Number.isFinite(ev.m)) return;
                p.sa = ev.a;
                p.sm = Math.max(0, Math.min(1, ev.m));
                break;
            case "flick":
                dash(s, p, DIR_A[ev.d] ?? NaN);
                break;
            case "act":
                swing(s, p);
                break;
            case "act2": {
                const sp = p.sm > 0.1 ? p.sa : p.face;
                dash(s, p, sp);
                break;
            }
        }
    },

    step(s, dt) {
        if (!(dt > 0)) return;
        dt = Math.min(dt, 100);
        s.time += dt;
        s.phT += dt;
        s.once.clear();
        const sec = dt / 1000;
        const canMove = s.ph !== PH_LOSE;
        for (const p of s.ps) {
            p.inv = Math.max(0, p.inv - dt);
            p.ifr = Math.max(0, p.ifr - dt);
            p.dashCd = Math.max(0, p.dashCd - dt);
            p.swingCd = Math.max(0, p.swingCd - dt);
            p.shotVis = Math.max(0, p.shotVis - dt);
            p.swingT = Math.min(1e6, p.swingT + dt);
            if (p.st !== 0 || !canMove) continue;
            if (p.dash > 0) {
                p.dash = Math.max(0, p.dash - dt);
                p.x += p.dvx * sec;
                p.y += p.dvy * sec;
            } else if (p.sm > 0.05) {
                p.x += Math.cos(p.sa) * SPEED * p.sm * sec;
                p.y += Math.sin(p.sa) * SPEED * p.sm * sec;
                if (p.swingT > 300) p.face = p.sa;
            }
            confine(p);
        }
        if (s.ph === PH_INTRO) {
            if (s.phT >= INTRO_MS) {
                s.ph = PH_FIGHT;
                s.phT = 0;
                s.nextAt = s.time + 1200;
                s.wpNext = s.time + 4000;
                emit(s, "go");
            }
        } else if (s.ph === PH_FIGHT) {
            stepFight(s, dt);
            stepRevive(s, dt);
        } else if (s.ph === PH_TRANS) {
            stepRevive(s, dt);
            if (s.phT >= TRANS_MS) {
                s.ph = PH_FIGHT;
                s.phT = 0;
                s.nextAt = s.time + 900;
                s.wpNext = s.time + 2500;
            }
        } else if (s.ph === PH_WIN) {
            if (s.demo && s.phT >= DEMO_WIN_MS) startFight(s);
        }
        // Defeat: nobody left standing (scored rounds only)
        if (!s.demo && (s.ph === PH_FIGHT || s.ph === PH_TRANS) && s.ps.length > 0 && !s.ps.some((p) => p.st === 0)) {
            s.ph = PH_LOSE;
            s.phT = 0;
            s.endAt = s.time + LOSE_MS;
            clearHazards(s);
            emit(s, "lose");
        }
        // The boss's eye follows the closest fighter.
        const tg = nearestUp(s, CX, CY);
        if (tg) {
            const want = Math.atan2(tg.y - CY, tg.x - CX);
            const d = angDiff(want, s.eye);
            const turn = 4 * sec;
            s.eye += Math.max(-turn, Math.min(turn, d));
            s.eye = ((s.eye % TAU) + TAU) % TAU;
        }
        s.vfx = s.vfx.filter((e) => s.time - e.t < 900);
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
        return !s.demo && s.endAt > 0 && s.time >= s.endAt;
    },

    view(s) {
        const a: number[] = [];
        for (const at of s.att) {
            const age = s.time - at.t0;
            if (age < 0) continue;
            let p1 = at.a;
            let p2 = at.b;
            let p3 = at.c;
            if (at.ty === LASER) {
                p1 = Math.round(at.a * 100);
                p2 = Math.round(at.b * 100);
            } else if (at.ty === RING) {
                p1 = at.a < 0 ? -1 : Math.round(at.a * 100);
                p3 = Math.round(at.c * 100);
            } else if (at.ty === ORBS) p1 = Math.round(at.a * 100);
            a.push(at.ty, Math.round(age / 10), Math.round(at.tel / 10), Math.round(p1), Math.round(p2), Math.round(p3));
        }
        const o: number[] = [];
        for (const q of s.orbs) o.push(Math.round(q.x), Math.round(q.y));
        const m: number[] = [];
        for (const q of s.mins) m.push(Math.round(q.x), Math.round(q.y));
        const e: number[] = [];
        for (const q of s.vfx) e.push(Math.round(q.x), Math.round(q.y), q.k, Math.floor((s.time - q.t) / 100), Math.round(q.v));
        const p: PV[] = s.ps.map((q) => {
            let fl = 0;
            if (q.ifr > 0) fl |= 1;
            if (q.inv > 0) fl |= 2;
            if (q.shotVis > 0) fl |= 4;
            if (q.swingT < 180) fl |= 8 | (q.combo << 4);
            const f = (Math.round((q.face / TAU) * 16) % 16 + 16) % 16;
            return [
                Math.round(q.x),
                Math.round(q.y),
                q.st,
                q.hearts,
                f,
                fl,
                score(q),
                q.st === 1 ? Math.min(20, Math.floor(q.rv / 100)) : 0,
                q.st === 1 && !s.demo ? Math.max(0, Math.ceil((OUT_MS - q.downT) / 1000)) : 0,
            ];
        });
        const wp = s.ph === PH_FIGHT && s.time < s.wpEnd ? [(Math.round((s.wpA / TAU) * 64) % 64 + 64) % 64, Math.ceil((s.wpEnd - s.time) / 100)] : [];
        return {
            ph: s.ph,
            bp: s.bp,
            hp: Math.max(0, Math.min(1000, Math.ceil((s.hp / s.max) * 1000))),
            pt: Math.min(9999, Math.floor(s.phT / 100)),
            tl: Math.max(0, Math.ceil(raid.timeLimitSec - s.time / 1000)),
            dm: s.demo ? 1 : 0,
            ey: (Math.round((s.eye / TAU) * 64) % 64 + 64) % 64,
            hf: s.time - s.hitT < 120 ? 1 : 0,
            wp,
            a,
            o,
            m,
            p,
            e,
            static: { ver: s.ver, data: { n: s.ps.map((q) => [q.id, toBadge(q.av)]) } as RaidStatic },
        };
    },

    preview() {
        const badges: Badge[] = [
            [0, 10, 1],
            [5, 2, 2],
            [2, 0, 3],
            [4, 11, 4],
            [7, 2, 5],
            [1, 8, 6],
            [9, 10, 7],
            [3, 11, 0],
        ];
        const pl: ArenaPlayer[] = badges.map((b, i) => ({ id: `p${i}`, name: "", color: "#fff", av: badgeAv(b) }));
        const s = raid.init(77, pl, false);
        s.ph = PH_FIGHT;
        s.bp = 2;
        s.hp = s.max * 0.52;
        s.time = 60000;
        s.nextAt = 1e9;
        s.wpNext = 1e9;
        s.wpA = 2.4;
        s.wpEnd = s.time + 1500;
        s.eye = 1.2;
        const spots = [
            [600, 470, 0],
            [395, 610, 0],
            [560, 690, 0],
            [300, 420, 0],
            [740, 700, 0],
            [420, 420, 0],
            [250, 760, 1],
            [690, 360, 0],
        ];
        s.ps.forEach((p, i) => {
            const [x, y, st] = spots[i]!;
            p.x = x!;
            p.y = y!;
            p.face = Math.atan2(CY - p.y, CX - p.x);
            if (st) {
                p.st = 1;
                p.hearts = 0;
                p.downT = 6000;
                p.rv = 1100;
            } else p.hearts = 1 + (i % 3);
            p.dmg = 300 + i * 97;
            p.surv = 50000;
        });
        s.ps[0]!.swingT = 50;
        s.ps[0]!.combo = 2;
        s.ps[1]!.shotVis = 100;
        s.ps[2]!.ifr = 200;
        s.ps[3]!.shotVis = 100;
        s.ps[5]!.swingT = 60;
        s.ps[5]!.combo = 1;
        s.att = [
            { ty: LASER, t0: s.time - 2600, tel: 1300, dur: 4200, a: 0.3, b: 1.05, c: 2, live: true, fired: true },
            { ty: SLAM, t0: s.time - 900, tel: 1300, dur: 450, a: 640, b: 820, c: 125, live: true, fired: false },
            { ty: RING, t0: s.time - 1500, tel: 900, dur: ringDur(260), a: 4, b: 260, c: 0.55, live: true, fired: true },
            { ty: PORTAL, t0: s.time - 500, tel: 1100, dur: 0, a: 160, b: 470, c: 3, live: true, fired: false },
        ];
        s.orbs = [
            { x: 330, y: 300, a: 0, sp: 0, life: 1, tgt: "" },
            { x: 820, y: 520, a: 0, sp: 0, life: 1, tgt: "" },
        ];
        s.mins = [
            { x: 200, y: 640, hp: 30, life: 1 },
            { x: 780, y: 820, hp: 30, life: 1 },
        ];
        s.vfx = [
            { x: 590, y: 520, k: 1, t: s.time - 200, v: 52 },
            { x: 450, y: 600, k: 0, t: s.time - 100, v: 14 },
            { x: 780, y: 520, k: 2, t: s.time - 200, v: 0 },
        ];
        s.hitT = s.time;
        const v = raid.view(s);
        const { static: st, ...rest } = v;
        return { ...rest, tl: 94, staticData: st!.data as RaidStatic };
    },

    render(ctx, v, { t, me, tile }) {
        renderRaid(ctx, v, t, me, tile);
    },
};

function score(p: RP) {
    return Math.round(p.dmg) + REVIVE_PTS * p.revives + Math.floor(p.surv / 1000) * SURV_PER_S + p.extra + p.bonus;
}

// ------------------------------------------------------------------ render

const PAL = [
    { glow: "#38e8ff", steel: "#5d7196", plate: "#8aa2cc", dark: "#141c30" },
    { glow: "#ffa53a", steel: "#8a6648", plate: "#c99a62", dark: "#2a1a10" },
    { glow: "#ff3d6e", steel: "#80344c", plate: "#c44a68", dark: "#2a0a14" },
] as const;
const DANGER = "#ff2a3c";

function num(x: unknown, lo: number, hi: number, def: number): number {
    if (typeof x !== "number" || !Number.isFinite(x)) return def;
    return x < lo ? lo : x > hi ? hi : x;
}

function arr(x: unknown, max: number): number[] {
    return Array.isArray(x) ? (x.slice(0, max) as number[]) : [];
}

/** Tiny deterministic hash -> [0, 1) for cosmetic scatter. */
function hash(i: number) {
    const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
}

function drawHeart(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(x, y + r);
    ctx.bezierCurveTo(x - r * 1.6, y - r * 0.2, x - r * 0.7, y - r * 1.5, x, y - r * 0.5);
    ctx.bezierCurveTo(x + r * 0.7, y - r * 1.5, x + r * 1.6, y - r * 0.2, x, y + r);
    ctx.fill();
}

function drawFloor(ctx: CanvasRenderingContext2D, bp: number, tile: boolean, t: number) {
    const pal = PAL[bp - 1]!;
    if (!tile) {
        const g = ctx.createRadialGradient(CX, CY, BR, CX, CY, AR);
        g.addColorStop(0, "#221c3e");
        g.addColorStop(1, "#0c0a1a");
        ctx.fillStyle = g;
    } else ctx.fillStyle = "#17132c";
    ctx.beginPath();
    ctx.arc(CX, CY, AR, 0, TAU);
    ctx.fill();
    if (!tile) {
        ctx.strokeStyle = "rgba(150,140,255,0.09)";
        ctx.lineWidth = 2;
        for (const r of [170, 250, 330, 405]) {
            ctx.beginPath();
            ctx.arc(CX, CY, r, 0, TAU);
            ctx.stroke();
        }
        ctx.beginPath();
        for (let k = 0; k < 16; k++) {
            const a = (k / 16) * TAU;
            ctx.moveTo(CX + Math.cos(a) * (BR + 20), CY + Math.sin(a) * (BR + 20));
            ctx.lineTo(CX + Math.cos(a) * AR, CY + Math.sin(a) * AR);
        }
        ctx.stroke();
        // melee zone hint
        ctx.strokeStyle = "rgba(255,255,255,0.07)";
        ctx.setLineDash([10, 14]);
        ctx.beginPath();
        ctx.arc(CX, CY, BR + MELEE_R, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);
    }
    // glowing rim
    ctx.save();
    if (!tile) {
        ctx.shadowColor = pal.glow;
        ctx.shadowBlur = 22;
    }
    ctx.strokeStyle = pal.glow;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(CX, CY, AR, 0, TAU);
    ctx.stroke();
    ctx.restore();
    if (!tile) {
        ctx.strokeStyle = "rgba(255,255,255,0.25)";
        ctx.lineWidth = 3;
        ctx.setLineDash([24, 30]);
        ctx.lineDashOffset = -t / 40;
        ctx.beginPath();
        ctx.arc(CX, CY, AR - 10, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);
    }
}

function drawAttacks(ctx: CanvasRenderingContext2D, a: number[], t: number, tile: boolean) {
    for (let i = 0; i + 5 < a.length; i += 6) {
        const ty = num(a[i], 0, 4, -1);
        const age = num(a[i + 1], 0, 2000, 0) * 10;
        const tel = num(a[i + 2], 1, 1000, 100) * 10;
        const p1 = num(a[i + 3], -2000, 2000, 0);
        const p2 = num(a[i + 4], -2000, 2000, 0);
        const p3 = num(a[i + 5], -2000, 2000, 0);
        const warn = age < tel;
        const f = Math.min(1, age / tel);
        const blink = 0.55 + 0.45 * Math.sin(t / 60);
        if (ty === LASER) {
            const arms = Math.max(1, Math.min(6, Math.round(p3)));
            const base = p1 / 100 + (warn ? 0 : ((p2 / 100) * (age - tel)) / 1000);
            const dir = p2 >= 0 ? 1 : -1;
            for (let k = 0; k < arms; k++) {
                const ang = base + (k * TAU) / arms;
                const c = Math.cos(ang);
                const sn = Math.sin(ang);
                const x0 = CX + c * (BR - 6);
                const y0 = CY + sn * (BR - 6);
                const x1 = CX + c * AR;
                const y1 = CY + sn * AR;
                ctx.lineCap = "round";
                if (warn) {
                    ctx.strokeStyle = `rgba(255,42,60,${0.25 + 0.45 * f * blink})`;
                    ctx.lineWidth = 4 + 18 * f;
                    ctx.setLineDash([22, 14]);
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    ctx.lineTo(x1, y1);
                    ctx.stroke();
                    ctx.setLineDash([]);
                    // rotation arrow
                    ctx.strokeStyle = DANGER;
                    ctx.lineWidth = 6;
                    const ar = BR + 70;
                    const a2 = ang + dir * 0.45;
                    ctx.beginPath();
                    ctx.arc(CX, CY, ar, Math.min(ang, a2), Math.max(ang, a2));
                    ctx.stroke();
                    const hx = CX + Math.cos(a2) * ar;
                    const hy = CY + Math.sin(a2) * ar;
                    const tx = -Math.sin(a2) * dir;
                    const ty2 = Math.cos(a2) * dir;
                    ctx.fillStyle = DANGER;
                    ctx.beginPath();
                    ctx.moveTo(hx + tx * 16, hy + ty2 * 16);
                    ctx.lineTo(hx - tx * 4 + Math.cos(a2) * 12, hy - ty2 * 4 + Math.sin(a2) * 12);
                    ctx.lineTo(hx - tx * 4 - Math.cos(a2) * 12, hy - ty2 * 4 - Math.sin(a2) * 12);
                    ctx.closePath();
                    ctx.fill();
                } else {
                    if (!tile) {
                        ctx.strokeStyle = "rgba(255,40,70,0.28)";
                        ctx.lineWidth = 50 + 8 * Math.sin(t / 40);
                        ctx.beginPath();
                        ctx.moveTo(x0, y0);
                        ctx.lineTo(x1, y1);
                        ctx.stroke();
                    }
                    ctx.strokeStyle = "#ff3355";
                    ctx.lineWidth = BEAM_HALF * 2;
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    ctx.lineTo(x1, y1);
                    ctx.stroke();
                    ctx.strokeStyle = "#fff4f6";
                    ctx.lineWidth = 9;
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    ctx.lineTo(x1, y1);
                    ctx.stroke();
                    // scorch spark where it meets the wall
                    circle(ctx, x1, y1, 14 + 6 * Math.sin(t / 30), "#ffd0d8");
                }
                ctx.lineCap = "butt";
            }
        } else if (ty === RING) {
            const gap = p1 < 0 ? -1 : p1 / 100;
            const gw = Math.max(0, Math.min(1.5, p3 / 100));
            const speed = Math.max(50, p2);
            const from = gap < 0 ? 0 : gap + gw;
            const to = gap < 0 ? TAU : gap - gw + TAU;
            if (warn) {
                ctx.strokeStyle = `rgba(255,42,60,${0.4 + 0.5 * blink})`;
                ctx.lineWidth = 6 + 10 * f;
                ctx.beginPath();
                ctx.arc(CX, CY, BR + 10, from, to);
                ctx.stroke();
                // ghost of where it will travel
                ctx.strokeStyle = `rgba(255,42,60,${0.18 * f})`;
                ctx.lineWidth = 3;
                ctx.setLineDash([12, 12]);
                for (let k = 1; k <= 3; k++) {
                    ctx.beginPath();
                    ctx.arc(CX, CY, BR + k * 95 * f, from, to);
                    ctx.stroke();
                }
                ctx.setLineDash([]);
                // timing cue: a white ring closing in on the boss; dash when it lands
                ctx.strokeStyle = `rgba(255,255,255,${0.3 + 0.6 * f})`;
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(CX, CY, BR + 10 + 90 * (1 - f), from, to);
                ctx.stroke();
                if (gap >= 0) {
                    // safe-gap marker
                    ctx.strokeStyle = "rgba(120,255,170,0.7)";
                    ctx.lineWidth = 4;
                    ctx.beginPath();
                    ctx.moveTo(CX + Math.cos(gap) * (BR + 30), CY + Math.sin(gap) * (BR + 30));
                    ctx.lineTo(CX + Math.cos(gap) * (BR + 90), CY + Math.sin(gap) * (BR + 90));
                    ctx.stroke();
                }
            } else {
                const r = BR + (speed * (age - tel)) / 1000;
                if (r < AR + 30) {
                    if (!tile) {
                        ctx.strokeStyle = "rgba(255,110,50,0.3)";
                        ctx.lineWidth = 40;
                        ctx.beginPath();
                        ctx.arc(CX, CY, r, from, to);
                        ctx.stroke();
                    }
                    ctx.strokeStyle = "#ff6a36";
                    ctx.lineWidth = RING_HALF * 2;
                    ctx.beginPath();
                    ctx.arc(CX, CY, r, from, to);
                    ctx.stroke();
                    ctx.strokeStyle = "#fff1d0";
                    ctx.lineWidth = 5;
                    ctx.beginPath();
                    ctx.arc(CX, CY, r, from, to);
                    ctx.stroke();
                }
            }
        } else if (ty === SLAM) {
            const x = num(p1, 0, 1000, 500);
            const y = num(p2, 0, 1000, 500);
            const r = num(p3, 10, 300, 100);
            if (warn) {
                ctx.fillStyle = `rgba(255,42,60,${0.1 + 0.15 * f})`;
                ctx.beginPath();
                ctx.arc(x, y, r, 0, TAU);
                ctx.fill();
                ctx.fillStyle = `rgba(255,42,60,${0.25 + 0.2 * blink * f})`;
                ctx.beginPath();
                ctx.arc(x, y, r * f, 0, TAU);
                ctx.fill();
                ctx.strokeStyle = DANGER;
                ctx.lineWidth = 4;
                ctx.setLineDash([16, 10]);
                ctx.lineDashOffset = t / 30;
                ctx.beginPath();
                ctx.arc(x, y, r, 0, TAU);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.moveTo(x - 18, y);
                ctx.lineTo(x + 18, y);
                ctx.moveTo(x, y - 18);
                ctx.lineTo(x, y + 18);
                ctx.stroke();
                // the falling fist's shadow grows
                circle(ctx, x, y, 10 + 30 * f, "rgba(0,0,0,0.35)");
            }
        } else if (ty === ORBS) {
            if (warn) {
                const ang = p1 / 100;
                const x = CX + Math.cos(ang) * (BR + 22);
                const y = CY + Math.sin(ang) * (BR + 22);
                circle(ctx, x, y, 12 + 14 * f * blink, `rgba(255,42,60,${0.35 + 0.4 * blink})`);
                circle(ctx, x, y, 8, "#ff9ab8");
            }
        } else if (ty === PORTAL) {
            if (warn) {
                const x = num(p1, 0, 1000, 500);
                const y = num(p2, 0, 1000, 500);
                ctx.strokeStyle = DANGER;
                for (let k = 0; k < 3; k++) {
                    ctx.lineWidth = 4;
                    ctx.beginPath();
                    const rr = (10 + k * 12) * (0.4 + 0.6 * f);
                    const st = t / (150 - k * 30) + k;
                    ctx.arc(x, y, rr, st, st + 4.2);
                    ctx.stroke();
                }
                circle(ctx, x, y, 8 * f, "#200008");
            }
        }
    }
}

function drawBoss(ctx: CanvasRenderingContext2D, v: RaidView, t: number, tile: boolean, bp: number, ph: number, pt: number) {
    const pal = PAL[bp - 1]!;
    if (ph === PH_WIN && pt > 2400) {
        // wreck
        circle(ctx, CX, CY, BR * 0.9, "#120d12");
        ctx.fillStyle = "#3a3440";
        for (let i = 0; i < 9; i++) {
            const a = hash(i) * TAU;
            const d = 20 + hash(i + 40) * BR * 0.8;
            ctx.fillRect(CX + Math.cos(a) * d - 8, CY + Math.sin(a) * d - 6, 16, 12);
        }
        if (!tile) {
            for (let i = 0; i < 4; i++) {
                const y = CY - 30 - ((t / 20 + i * 40) % 160);
                circle(ctx, CX + Math.sin(t / 400 + i) * 20, y, 14 + i * 3, `rgba(80,80,90,${0.25 - i * 0.05})`);
            }
        }
        return;
    }
    let sx = 0;
    let sy = 0;
    if (!tile && (ph === PH_TRANS || ph === PH_WIN)) {
        sx = Math.sin(t / 23) * 6;
        sy = Math.cos(t / 29) * 6;
    }
    const x = CX + sx;
    const y = CY + sy;
    const sc = ph === PH_INTRO ? 0.7 + 0.3 * Math.min(1, pt / 1500) : 1;
    const R = BR * sc;
    if (!tile) circle(ctx, x + 10, y + 16, R + 8, "rgba(0,0,0,0.4)");
    // gear teeth
    const rot = t / (bp === 3 ? 700 : bp === 2 ? 1300 : 2400);
    if (!tile) {
        // heat haze around the machine
        ctx.fillStyle = `rgba(255,255,255,0.05)`;
        ctx.beginPath();
        ctx.arc(x, y, R + 14 + 4 * Math.sin(t / 200), 0, TAU);
        ctx.fill();
    }
    ctx.fillStyle = pal.steel;
    ctx.beginPath();
    const teeth = 18;
    for (let k = 0; k < teeth * 2; k++) {
        const a = rot + (k / (teeth * 2)) * TAU;
        const rr = k % 2 ? R : R - 11;
        ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.5)";
    ctx.lineWidth = 3;
    ctx.stroke();
    // armor plates (counter-rotating)
    const rot2 = -rot * 0.6;
    for (let k = 0; k < 8; k++) {
        const a1 = rot2 + (k / 8) * TAU + 0.07;
        const a2 = rot2 + ((k + 1) / 8) * TAU - 0.07;
        ctx.beginPath();
        ctx.arc(x, y, R - 12, a1, a2);
        ctx.arc(x, y, R - 42, a2, a1, true);
        ctx.closePath();
        ctx.fillStyle = pal.plate;
        ctx.fill();
        ctx.strokeStyle = pal.glow;
        ctx.lineWidth = 2;
        ctx.stroke();
        if (!tile) {
            const am = (a1 + a2) / 2;
            circle(ctx, x + Math.cos(am) * (R - 28), y + Math.sin(am) * (R - 28), 4, "rgba(0,0,0,0.35)");
        }
    }
    // weak point: a glowing gap in the armor
    const wp = arr(v.wp, 2);
    if (wp.length === 2 && ph === PH_FIGHT) {
        const wa = (num(wp[0], 0, 63, 0) / 64) * TAU;
        const pulse = 0.6 + 0.4 * Math.sin(t / 70);
        if (!tile) {
            ctx.fillStyle = `rgba(255,220,80,${0.12 + 0.08 * pulse})`;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.arc(x, y, BR + MELEE_R, wa - WP_ARC, wa + WP_ARC);
            ctx.closePath();
            ctx.fill();
        }
        ctx.fillStyle = `rgba(255,230,90,${0.75 + 0.25 * pulse})`;
        ctx.beginPath();
        ctx.arc(x, y, R + 6, wa - WP_ARC * 0.7, wa + WP_ARC * 0.7);
        ctx.arc(x, y, R - 46, wa + WP_ARC * 0.7, wa - WP_ARC * 0.7, true);
        ctx.closePath();
        ctx.fill();
        text(ctx, "x2", x + Math.cos(wa) * (BR + 44), y + Math.sin(wa) * (BR + 44), tile ? 34 : 26, "#ffe066", "center", tile ? 0 : 12);
    }
    // core
    circle(ctx, x, y, R - 44, pal.dark);
    ctx.save();
    if (!tile) {
        ctx.shadowColor = pal.glow;
        ctx.shadowBlur = 20 + (bp === 3 ? 10 * Math.sin(t / 80) : 0);
    }
    ctx.strokeStyle = pal.glow;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(x, y, R - 47, 0, TAU);
    ctx.stroke();
    ctx.restore();
    // eye
    const er = Math.max(6, R * 0.3);
    const ea = (num(v.ey, 0, 63, 16) / 64) * TAU;
    if (ph === PH_INTRO && pt < 1500) {
        ctx.strokeStyle = pal.glow;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(x - er, y);
        ctx.lineTo(x + er, y);
        ctx.stroke();
    } else if (ph === PH_WIN) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.moveTo(x - er * 0.7, y - er * 0.7);
        ctx.lineTo(x + er * 0.7, y + er * 0.7);
        ctx.moveTo(x + er * 0.7, y - er * 0.7);
        ctx.lineTo(x - er * 0.7, y + er * 0.7);
        ctx.stroke();
    } else {
        circle(ctx, x, y, er, bp === 3 ? "#ffd6de" : "#eef4ff");
        const ix = x + Math.cos(ea) * er * 0.42;
        const iy = y + Math.sin(ea) * er * 0.42;
        circle(ctx, ix, iy, er * 0.55, pal.glow);
        circle(ctx, ix, iy, er * (bp === 3 ? 0.18 : 0.28), "#0a0610");
        if (!tile) circle(ctx, ix - er * 0.18, iy - er * 0.2, er * 0.12, "rgba(255,255,255,0.8)");
    }
    // hit flash
    if (num(v.hf, 0, 1, 0)) circle(ctx, x, y, R, "rgba(255,255,255,0.35)");
    // phase-change shock
    if (ph === PH_TRANS && pt < 15) {
        const k = pt / 15;
        ctx.strokeStyle = `rgba(255,60,90,${1 - k})`;
        ctx.lineWidth = 12;
        ctx.beginPath();
        ctx.arc(CX, CY, BR + k * (AR - BR), 0, TAU);
        ctx.stroke();
    }
    // death throes: explosions
    if (ph === PH_WIN) {
        const n = tile ? 3 : 7;
        for (let i = 0; i < n; i++) {
            const ph0 = (pt * 100 + hash(i) * 600) % 600;
            const k = ph0 / 600;
            const a = hash(i + Math.floor((pt * 100 + hash(i) * 600) / 600) * 13) * TAU;
            const d = hash(i + 7) * R;
            circle(ctx, CX + Math.cos(a) * d, CY + Math.sin(a) * d, 10 + 40 * k, `rgba(255,${180 - 120 * k},60,${0.9 - 0.9 * k})`);
        }
        if (pt >= 20 && pt < 26) circle(ctx, CX, CY, BR * 2.5, `rgba(255,255,255,${1 - (pt - 20) / 6})`);
    }
}

function renderRaid(ctx: CanvasRenderingContext2D, v: RaidView, t: number, me: string | null, tile: boolean) {
    const names = Array.isArray(v.staticData?.n) ? v.staticData!.n.slice(0, 64) : [];
    const ps = Array.isArray(v.p) ? v.p.slice(0, 64) : [];
    const ph = num(v.ph, 0, 4, 1);
    const bp = Math.round(num(v.bp, 1, 3, 1));
    const pt = num(v.pt, 0, 9999, 0);
    const meIdx = me === null ? -1 : names.findIndex((n) => Array.isArray(n) && n[0] === me);
    const myRow = meIdx >= 0 ? ps[meIdx] : undefined;

    clear(ctx, "#06050d");
    ctx.save();
    // camera shake on slams / phase change
    if (!tile) {
        let shake = 0;
        const e = arr(v.e, MAX_VFX * 5);
        for (let i = 0; i + 4 < e.length; i += 5) if (e[i + 2] === 6 && num(e[i + 3], 0, 99, 9) < 3) shake = 7;
        if (ph === PH_TRANS && pt < 12) shake = 12;
        if (shake) ctx.translate(Math.sin(t / 17) * shake, Math.cos(t / 21) * shake);
    }
    drawFloor(ctx, bp, tile, t);
    drawAttacks(ctx, arr(v.a, MAX_ATT * 6), t, tile);
    drawBoss(ctx, v, t, tile, bp, ph, pt);

    // players: downed first, then standing, me last
    const order: number[] = [];
    for (let i = 0; i < ps.length; i++) if (Array.isArray(ps[i]) && ps[i]![2] === 1) order.push(i);
    for (let i = 0; i < ps.length; i++) if (Array.isArray(ps[i]) && ps[i]![2] === 0 && i !== meIdx) order.push(i);
    if (meIdx >= 0 && Array.isArray(myRow) && myRow[2] === 0) order.push(meIdx);
    for (const i of order) {
        const q = ps[i]!;
        const x = num(q[0], 0, 1000, 500);
        const y = num(q[1], 0, 1000, 500);
        const st = num(q[2], 0, 2, 0);
        const hearts = Math.round(num(q[3], 0, HEARTS, 0));
        const face = (num(q[4], 0, 15, 0) / 16) * TAU;
        const fl = Math.round(num(q[5], 0, 255, 0));
        const badge = names[i]?.[1];
        const isMe = i === meIdx;
        if (st === 1) {
            const rv = num(q[7], 0, 20, 0);
            const dn = num(q[8], 0, 99, 0);
            ctx.globalAlpha = 0.5;
            if (tile) circle(ctx, x, y, PR, badgeColor(badge));
            else drawAvatar(ctx, badgeAv(badge), x, y, PR);
            ctx.globalAlpha = 1;
            ctx.strokeStyle = "#e6e6f0";
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.moveTo(x - 9, y - 9);
            ctx.lineTo(x + 9, y + 9);
            ctx.moveTo(x + 9, y - 9);
            ctx.lineTo(x - 9, y + 9);
            ctx.stroke();
            // revive zone + progress
            ctx.strokeStyle = "rgba(120,255,170,0.35)";
            ctx.lineWidth = 2;
            ctx.setLineDash([6, 8]);
            ctx.beginPath();
            ctx.arc(x, y, REVIVE_R, 0, TAU);
            ctx.stroke();
            ctx.setLineDash([]);
            if (rv > 0) {
                ctx.strokeStyle = "#6dff9e";
                ctx.lineWidth = 7;
                ctx.beginPath();
                ctx.arc(x, y, PR + 9, -Math.PI / 2, -Math.PI / 2 + (rv / 20) * TAU);
                ctx.stroke();
            }
            if (Math.floor(t / 400) % 2 === 0) text(ctx, "HELP", x, y - PR - 22, tile ? 26 : 16, "#6dff9e");
            if (dn > 0 && !tile) text(ctx, `${dn}`, x, y + PR + 18, 16, dn <= 5 ? "#ff6b6b" : "#c0c4d8");
            if (isMe) meMarker(ctx, x, y, t, tile, "#6dff9e");
            continue;
        }
        // standing
        const blink = fl & 2 && Math.floor(t / 90) % 2 === 0;
        if (fl & 4) {
            // auto-shot tracer to the boss
            const a = Math.atan2(CY - y, CX - x);
            const d = Math.hypot(CX - x, CY - y) - BR + 6;
            const k = (t / 160) % 1;
            ctx.strokeStyle = "rgba(127,240,255,0.5)";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x + Math.cos(a) * PR, y + Math.sin(a) * PR);
            ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
            ctx.stroke();
            circle(ctx, x + Math.cos(a) * (PR + (d - PR) * k), y + Math.sin(a) * (PR + (d - PR) * k), 5, "#bff8ff");
        }
        if (fl & 1 && !tile) {
            for (let k = 1; k <= 3; k++) {
                circle(ctx, x - Math.cos(face) * k * 14, y - Math.sin(face) * k * 14, PR * (1 - k * 0.2), `rgba(200,240,255,${0.35 - k * 0.09})`);
            }
        }
        if (!tile) circle(ctx, x + 4, y + 7, PR, "rgba(0,0,0,0.35)");
        ctx.globalAlpha = blink ? 0.35 : 1;
        if (tile) circle(ctx, x, y, PR, badgeColor(badge));
        else drawAvatar(ctx, badgeAv(badge), x, y, PR);
        ctx.strokeStyle = fl & 1 ? "#bff8ff" : "rgba(0,0,0,0.6)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(x, y, PR, 0, TAU);
        ctx.stroke();
        // blade
        ctx.strokeStyle = "#f2f6ff";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(face) * (PR - 2), y + Math.sin(face) * (PR - 2));
        ctx.lineTo(x + Math.cos(face) * (PR + 13), y + Math.sin(face) * (PR + 13));
        ctx.stroke();
        ctx.globalAlpha = 1;
        if (fl & 8) {
            const combo = (fl >> 4) & 3;
            const rr = 44 + combo * 10;
            ctx.strokeStyle = combo === 2 ? "#ffe066" : "rgba(255,255,255,0.85)";
            ctx.lineWidth = 8 + combo * 3;
            ctx.beginPath();
            const sw = combo === 1 ? -1 : 1;
            ctx.arc(x, y, rr, face - 1.0 * sw, face + 1.0 * sw, sw < 0);
            ctx.stroke();
        }
        // hearts
        if (!tile || isMe) {
            const hr = tile ? 9 : 6;
            for (let k = 0; k < HEARTS; k++) {
                drawHeart(ctx, x + (k - 1) * hr * 2.6, y - PR - 12, hr, k < hearts ? "#ff4d6d" : "rgba(60,60,80,0.8)");
            }
        }
        if (isMe) meMarker(ctx, x, y, t, tile, "#ffffff");
    }

    // orbs
    const o = arr(v.o, MAX_ORBS * 2);
    for (let i = 0; i + 1 < o.length; i += 2) {
        const x = num(o[i], 0, 1000, 500);
        const y = num(o[i + 1], 0, 1000, 500);
        if (!tile) circle(ctx, x, y, ORB_R + 10 + 3 * Math.sin(t / 50 + i), "rgba(255,50,130,0.28)");
        circle(ctx, x, y, ORB_R, "#ff2f7d");
        circle(ctx, x, y, ORB_R * 0.45, "#ffe0ee");
    }
    // minions: little red crawler bots
    const m = arr(v.m, MAX_MIN * 2);
    for (let i = 0; i + 1 < m.length; i += 2) {
        const x = num(m[i], 0, 1000, 500);
        const y = num(m[i + 1], 0, 1000, 500);
        if (!tile) {
            ctx.strokeStyle = "#6a0f20";
            ctx.lineWidth = 4;
            ctx.beginPath();
            for (let k = 0; k < 6; k++) {
                const a = (k / 6) * TAU + Math.sin(t / 60 + i + k) * 0.25;
                ctx.moveTo(x, y);
                ctx.lineTo(x + Math.cos(a) * (MIN_R + 9), y + Math.sin(a) * (MIN_R + 9));
            }
            ctx.stroke();
        }
        circle(ctx, x, y, MIN_R, "#c4203e");
        circle(ctx, x, y - 3, MIN_R * 0.6, "#e8455f");
        circle(ctx, x - 6, y - 4, 4, "#ffe066");
        circle(ctx, x + 6, y - 4, 4, "#ffe066");
    }

    // effects
    const e = arr(v.e, MAX_VFX * 5);
    for (let i = 0; i + 4 < e.length; i += 5) {
        const x = num(e[i], 0, 1000, 500);
        const y = num(e[i + 1], 0, 1000, 500);
        const k = num(e[i + 2], 0, 6, 0);
        const age = num(e[i + 3], 0, 9, 9);
        const val = Math.round(num(e[i + 4], 0, 9999, 0));
        const f = age / 9;
        if (k === 0 || k === 1) {
            if (tile && k === 0) continue;
            text(ctx, k === 1 ? `${val}!` : `${val}`, x, y - 20 - age * 6, k === 1 ? (tile ? 40 : 30) : 20, k === 1 ? "#ffe066" : "#ffffff", "center", tile ? 0 : k === 1 ? 10 : 0);
        } else if (k === 2 || k === 3 || k === 4) {
            const col = k === 2 ? "255,60,140" : k === 3 ? "255,90,70" : "255,40,60";
            ctx.strokeStyle = `rgba(${col},${1 - f})`;
            ctx.lineWidth = 5;
            ctx.beginPath();
            ctx.arc(x, y, 12 + age * 7, 0, TAU);
            ctx.stroke();
            if (!tile) {
                for (let s = 0; s < 6; s++) {
                    const a = (s / 6) * TAU + k;
                    const r0 = 10 + age * 6;
                    ctx.beginPath();
                    ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
                    ctx.lineTo(x + Math.cos(a) * (r0 + 10), y + Math.sin(a) * (r0 + 10));
                    ctx.stroke();
                }
            }
        } else if (k === 5) {
            ctx.strokeStyle = `rgba(109,255,158,${1 - f})`;
            ctx.lineWidth = 6;
            ctx.beginPath();
            ctx.arc(x, y, 20 + age * 8, 0, TAU);
            ctx.stroke();
            text(ctx, "UP!", x, y - 40 - age * 4, tile ? 30 : 20, "#6dff9e");
        } else if (k === 6) {
            const r = Math.max(10, Math.min(300, val));
            if (age < 5) circle(ctx, x, y, r * (1 + age * 0.06), `rgba(255,240,230,${0.8 - age * 0.16})`);
            ctx.strokeStyle = `rgba(255,120,80,${1 - f})`;
            ctx.lineWidth = 6;
            ctx.beginPath();
            ctx.arc(x, y, r + age * 10, 0, TAU);
            ctx.stroke();
            if (!tile) {
                ctx.strokeStyle = `rgba(40,20,20,${0.8 - f * 0.6})`;
                ctx.lineWidth = 4;
                ctx.beginPath();
                for (let c = 0; c < 7; c++) {
                    const a = hash(c + x) * TAU;
                    ctx.moveTo(x, y);
                    ctx.lineTo(x + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.9);
                }
                ctx.stroke();
            }
        }
    }
    ctx.restore();

    drawHud(ctx, v, ps, myRow, ph, bp, pt, t, tile);
}

function meMarker(ctx: CanvasRenderingContext2D, x: number, y: number, t: number, tile: boolean, col: string) {
    const k = tile ? 1.8 : 1;
    const pulse = 3 + Math.sin(t / 120) * 3;
    ctx.strokeStyle = col;
    ctx.lineWidth = 3 * k;
    ctx.beginPath();
    ctx.arc(x, y, PR + 12 + pulse, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = col;
    const top = y - PR - 26;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x - 12 * k, top - 18 * k);
    ctx.lineTo(x + 12 * k, top - 18 * k);
    ctx.closePath();
    ctx.fill();
}

function drawHud(ctx: CanvasRenderingContext2D, v: RaidView, ps: PV[], myRow: PV | undefined, ph: number, bp: number, pt: number, t: number, tile: boolean) {
    const pal = PAL[bp - 1]!;
    const hp = num(v.hp, 0, 1000, 1000) / 1000;
    const demo = num(v.dm, 0, 1, 0) === 1;
    ctx.fillStyle = "rgba(6,5,16,0.85)";
    ctx.fillRect(0, 0, 1000, 104);
    const big = tile ? 34 : 24;
    text(ctx, "GEARHEART", 24, 28, big, pal.glow, "left", tile ? 0 : 8);
    text(ctx, ["", "PHASE I", "PHASE II", "PHASE III"][bp] ?? "", 500, 28, big, "#ffffff");
    if (demo) text(ctx, "PRACTICE", 976, 28, tile ? 28 : 20, "#9fa8c0", "right");
    else {
        const tl = Math.round(num(v.tl, 0, 999, 0));
        text(ctx, `${Math.floor(tl / 60)}:${String(tl % 60).padStart(2, "0")}`, 976, 28, big, tl <= 20 ? "#ff6b6b" : "#ffffff", "right");
    }
    // health bar
    const bx = 24;
    const bw = 952;
    const by = 54;
    const bh = 34;
    ctx.fillStyle = "#1b1528";
    ctx.fillRect(bx, by, bw, bh);
    const col = bp === 3 ? (Math.floor(t / 150) % 2 ? "#ff3d6e" : "#ff6a8c") : bp === 2 ? "#ffa53a" : "#38e8ff";
    ctx.fillStyle = col;
    ctx.fillRect(bx + 3, by + 3, Math.max(0, (bw - 6) * hp), bh - 6);
    if (!tile) {
        ctx.fillStyle = "rgba(255,255,255,0.25)";
        ctx.fillRect(bx + 3, by + 3, Math.max(0, (bw - 6) * hp), 7);
    }
    ctx.fillStyle = "#06050d";
    for (const f of [1 / 3, 2 / 3]) ctx.fillRect(bx + bw * f - 2, by, 4, bh);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, by, bw, bh);

    // players up
    let up = 0;
    let total = 0;
    for (const q of ps) {
        if (!Array.isArray(q)) continue;
        const st = q[2];
        if (st !== 2) total++;
        if (st === 0) up++;
    }
    drawHeart(ctx, 40, 972, tile ? 16 : 12, "#ff4d6d");
    text(ctx, `${up}/${total}`, 66, 972, tile ? 36 : 24, up <= Math.max(1, total / 3) ? "#ff6b6b" : "#ffffff", "left");
    if (myRow) {
        const sc = Math.round(num(myRow[6], 0, 1e7, 0));
        text(ctx, `${sc}`, 976, 972, tile ? 36 : 24, "#ffe066", "right");
        if (!tile) text(ctx, "SCORE", 976, 940, 14, "#9fa8c0", "right");
    }

    // banners
    const glow = tile ? 0 : 18;
    if (ph === PH_INTRO) {
        text(ctx, "GEARHEART", 500, 330, tile ? 90 : 70, pal.glow, "center", glow);
        text(ctx, pt < 22 ? "AWAKENS..." : "FIGHT!", 500, 780, tile ? 70 : 54, "#ffffff", "center", glow);
    } else if (ph === PH_FIGHT && pt < 12 && bp === 1) {
        text(ctx, "FIGHT!", 500, 330, tile ? 90 : 70, "#ffffff", "center", glow);
    } else if (ph === PH_TRANS) {
        text(ctx, ["", "", "PHASE II", "PHASE III"][bp] ?? "", 500, 320, tile ? 90 : 72, pal.glow, "center", glow);
        text(ctx, bp === 3 ? "OVERDRIVE!" : "IT'S ANGRY!", 500, 790, tile ? 60 : 44, "#ffffff", "center", glow);
    } else if (ph === PH_WIN) {
        text(ctx, "VICTORY!", 500, 320, tile ? 100 : 84, "#ffe066", "center", glow);
        text(ctx, demo ? "AGAIN SOON..." : "+1000 BONUS", 500, 790, tile ? 56 : 40, "#ffffff", "center", glow);
    } else if (ph === PH_LOSE) {
        text(ctx, "DEFEATED", 500, 420, tile ? 100 : 80, "#ff4d6d", "center", glow);
    }
    if (myRow && ph === PH_FIGHT) {
        if (myRow[2] === 1) text(ctx, "DOWNED! A FRIEND CAN REVIVE YOU", 500, 920, tile ? 30 : 20, "#6dff9e");
        else if (myRow[2] === 2) text(ctx, "OUT - CHEER THEM ON!", 500, 920, tile ? 34 : 22, "#9fa8c0");
    }
    if (!tile) scanlines(ctx, 0.07);
}
