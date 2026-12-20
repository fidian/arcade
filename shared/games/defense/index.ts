// City defense. Warheads streak down toward six cities and three launch bases; the
// player fires counter-missiles that bloom into expanding blasts. Anything a blast
// touches explodes too (chain reactions). Later waves bring splitting warheads,
// bombers that drop more, and evasive smart warheads. Seeded: every player gets the
// same waves.
import { AVATAR_COLORS, avatarAccent, avatarFill, drawAvatar, type Avatar } from "../../avatar";
import { clear, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";

// ------------------------------------------------------------------ layout & tuning

const GROUND = 900; // ground surface
const IMPACT_Y = 890; // warheads detonate here
const LAUNCH_Y = 850; // counter-missiles leave the silos here
export const CITY_X = [190, 280, 370, 630, 720, 810];
export const BASE_X = [70, 500, 930];
export const AMMO = 10;
const MIS_SPEED = [800, 1150, 800]; // center base is faster
const MAX_MISSILES = 10; // counter-missiles in flight
const MAX_ENEMIES = 32;
const MAX_BLASTS = 38; // chain + ground flashes; counter-missile blasts (≤ MAX_MISSILES) always detonate
const BLAST_R = 72; // counter-missile blast
const CHAIN_R = 46; // a destroyed warhead's blast
const FLASH_R = 38; // ground impact (visual only)
const GROW = 450;
const HOLD = 300;
const SHRINK = 450;
const FLASH_MS = 500;
const AIM_SPEED = 900; // crosshair px/s at full stick
const NUDGE = 14; // px per arrow key press
const INTRO_MS = 1800;
const BONUS_EVERY = 10000;
const MAX_SPARE = 9;
// Points per kind: warhead, splitter, bomber, smart warhead.
const PTS = [25, 25, 100, 125];

/** Phases: 0 wave intro, 1 play, 2 bonus tally, 3 game over. */
export const Ph = { Intro: 0, Play: 1, Tally: 2, Over: 3 } as const;
export type Ph = (typeof Ph)[keyof typeof Ph];

export interface Enemy {
    x0: number; // trail origin (spawn / split point; bombers: spawn point)
    y0: number;
    x: number;
    y: number;
    tx: number;
    ty: number;
    vx: number; // px/s
    vy: number;
    sp: number;
    k: number; // 0 warhead, 1 splitter, 2 bomber, 3 smart
    split: number; // splitters: altitude where they split (0 = never)
    drops: number; // bombers: warheads left to drop
    dropT: number;
}

export interface Missile {
    sx: number;
    x: number;
    y: number;
    tx: number;
    ty: number;
    vx: number;
    vy: number;
    d: number; // distance left
}

export interface Blast {
    x: number;
    y: number;
    t: number;
    R: number;
    k: number; // 0 counter-missile, 1 ground flash (harmless), 2 chain
}

export interface DefenseState {
    rng: Rng;
    wave: number;
    ph: Ph;
    pt: number; // ms in this phase
    waveT: number;
    queue: { t: number; k: number }[];
    cities: boolean[];
    ammo: number[]; // per base, -1 = destroyed
    spare: number;
    nextBonus: number;
    score: number;
    enemies: Enemy[];
    missiles: Missile[];
    blasts: Blast[];
    cx: number;
    cy: number;
    stickA: number;
    stickM: number;
    sb: number; // selected base, -1 = nearest
    skipAct: boolean;
    tally: { a: number; c: number; sum: number; tick: number; cities: number; done: boolean };
    fx: string[];
}

export interface DefenseView {
    w: number; // wave
    ph: number;
    pt: number;
    s: number;
    c: number; // city bitmask (bit i = city i standing)
    sp: number; // spare cities
    am: number[]; // ammo per base, -1 destroyed
    x: number; // crosshair
    y: number;
    sb: number;
    e: number[]; // enemies: [x0, y0, x, y, kind] ...
    m: number[]; // counter-missiles: [launchX, x, y, tx, ty] ...
    b: number[]; // blasts: [x, y, r, kind] ...
    tb: number[]; // tally: [missiles counted, cities counted, bonus points]
}

export function mult(wave: number): number {
    return Math.min(6, 1 + Math.floor((wave - 1) / 2));
}

function warheadSpeed(wave: number): number {
    return Math.min(220, 55 + 11 * (wave - 1));
}

function radius(b: Blast): number {
    if (b.k === 1) return b.t < FLASH_MS / 2 ? (b.R * b.t) / (FLASH_MS / 2) : b.R * (1 - (b.t - FLASH_MS / 2) / (FLASH_MS / 2));
    if (b.t < GROW) return (b.R * b.t) / GROW;
    if (b.t < GROW + HOLD) return b.R;
    return Math.max(0, b.R * (1 - (b.t - GROW - HOLD) / SHRINK));
}

function blastLife(b: Blast): number {
    return b.k === 1 ? FLASH_MS : GROW + HOLD + SHRINK;
}

// ------------------------------------------------------------------ logic

function addScore(s: DefenseState, pts: number) {
    s.score += pts;
    while (s.score >= s.nextBonus) {
        s.nextBonus += BONUS_EVERY;
        if (s.spare < MAX_SPARE) {
            s.spare++;
            s.fx.push("extra");
        }
    }
}

function buildQueue(s: DefenseState) {
    const w = s.wave;
    const r = s.rng;
    const q: { t: number; k: number }[] = [];
    const n = Math.min(28, 8 + 2 * w);
    const interval = Math.max(520, 1700 - 120 * w);
    const splitChance = w < 2 ? 0 : Math.min(0.35, 0.1 * w);
    const maxSalvo = Math.min(3, 1 + Math.floor(w / 2));
    let t = 700;
    let made = 0;
    while (made < n) {
        const salvo = Math.min(n - made, 1 + r.int(maxSalvo));
        for (let i = 0; i < salvo; i++) q.push({ t: t + i * 90, k: r.next() < splitChance ? 1 : 0 });
        made += salvo;
        t += interval * r.range(0.7, 1.3);
    }
    const bombers = w >= 6 ? 2 : w >= 3 ? 1 : 0;
    for (let i = 0; i < bombers; i++) q.push({ t: r.range(2500, Math.max(3000, t)), k: 2 });
    const smart = w >= 5 ? Math.min(4, w - 4) : 0;
    for (let i = 0; i < smart; i++) q.push({ t: r.range(1500, Math.max(2000, t)), k: 3 });
    q.sort((a, b) => a.t - b.t);
    s.queue = q;
    s.waveT = 0;
}

function pickTarget(s: DefenseState): number {
    const alive = CITY_X.map((x, i) => (s.cities[i] ? x : -1)).filter((x) => x >= 0);
    if (alive.length && s.rng.next() < 0.7) return s.rng.pick(alive) + s.rng.range(-12, 12);
    const all = [...CITY_X, ...BASE_X];
    return s.rng.pick(all) + s.rng.range(-12, 12);
}

function aim(e: Enemy) {
    const dx = e.tx - e.x;
    const dy = e.ty - e.y;
    const d = Math.hypot(dx, dy) || 1;
    e.vx = (dx / d) * e.sp;
    e.vy = (dy / d) * e.sp;
}

function warhead(s: DefenseState, x: number, y: number, k: number, sp: number): Enemy {
    const e: Enemy = { x0: x, y0: y, x, y, tx: pickTarget(s), ty: IMPACT_Y, vx: 0, vy: 0, sp, k, split: 0, drops: 0, dropT: 0 };
    if (k === 1) e.split = s.rng.range(320, 540);
    aim(e);
    return e;
}

function spawn(s: DefenseState, k: number) {
    const sp = warheadSpeed(s.wave) * s.rng.range(0.9, 1.1);
    if (k === 2) {
        const left = s.rng.next() < 0.5;
        const x = left ? -40 : 1040;
        const y = s.rng.range(170, 320);
        const vx = (70 + 6 * s.wave) * (left ? 1 : -1);
        s.enemies.push({ x0: x, y0: y, x, y, tx: x, ty: y, vx, vy: 0, sp: Math.abs(vx), k, split: 0, drops: s.wave > 5 ? 3 : 2, dropT: s.rng.range(1000, 2000) });
        return;
    }
    s.enemies.push(warhead(s, s.rng.range(20, 980), 0, k, k === 3 ? sp * 0.85 : sp));
}

/** Fire a counter-missile at (tx, ty) from the selected base, or the nearest one with ammo. */
export function fire(s: DefenseState, tx: number, ty: number): boolean {
    if (s.ph !== Ph.Play) return false;
    tx = Math.max(10, Math.min(990, tx));
    ty = Math.max(40, Math.min(830, ty));
    if (s.missiles.length >= MAX_MISSILES) return false;
    let b = -1;
    if (s.sb >= 0 && (s.ammo[s.sb] ?? 0) > 0) b = s.sb;
    else {
        for (let i = 0; i < BASE_X.length; i++) {
            if ((s.ammo[i] ?? 0) <= 0) continue;
            if (b < 0 || Math.abs(BASE_X[i]! - tx) < Math.abs(BASE_X[b]! - tx)) b = i;
        }
    }
    if (b < 0) {
        s.fx.push("empty");
        return false;
    }
    s.ammo[b]!--;
    const sx = BASE_X[b]!;
    const d = Math.hypot(tx - sx, ty - LAUNCH_Y) || 1;
    const sp = MIS_SPEED[b]!;
    s.missiles.push({ sx, x: sx, y: LAUNCH_Y, tx, ty, vx: ((tx - sx) / d) * sp, vy: ((ty - LAUNCH_Y) / d) * sp, d });
    s.fx.push("launch");
    return true;
}

function citiesLeft(s: DefenseState): number {
    return s.cities.filter(Boolean).length;
}

function gameOver(s: DefenseState) {
    s.ph = Ph.Over;
    s.pt = 0;
    s.fx.push("over");
}

function impact(s: DefenseState, e: Enemy) {
    if (s.blasts.length < MAX_BLASTS) s.blasts.push({ x: e.x, y: IMPACT_Y, t: 0, R: FLASH_R, k: 1 });
    if (s.ph === Ph.Over) return;
    let hit = false;
    CITY_X.forEach((cx, i) => {
        if (s.cities[i] && Math.abs(e.x - cx) < 42) {
            s.cities[i] = false;
            hit = true;
        }
    });
    BASE_X.forEach((bx, i) => {
        if ((s.ammo[i] ?? -1) >= 0 && Math.abs(e.x - bx) < 50) {
            s.ammo[i] = -1;
            hit = true;
        }
    });
    s.fx.push(hit ? "city" : "boom");
    if (!citiesLeft(s) && !s.spare) gameOver(s);
}

export function startWave(s: DefenseState) {
    s.ph = Ph.Intro;
    s.pt = 0;
    s.ammo = BASE_X.map(() => AMMO);
    s.missiles = [];
    s.enemies = [];
    s.blasts = [];
    buildQueue(s);
    s.fx.push("wave");
}

function startTally(s: DefenseState) {
    s.ph = Ph.Tally;
    s.pt = 0;
    s.tally = { a: 0, c: 0, sum: 0, tick: -600, cities: citiesLeft(s), done: false };
}

function stepTally(s: DefenseState, dt: number) {
    const tl = s.tally;
    if (tl.done) {
        if (s.pt - tl.tick >= 1200) endTally(s);
        return;
    }
    tl.tick += dt;
    const m = mult(s.wave);
    for (let guard = 0; guard < 20 && !tl.done; guard++) {
        const b = s.ammo.findIndex((a) => a > 0);
        if (b >= 0) {
            if (tl.tick < 60) return;
            tl.tick -= 60;
            s.ammo[b]!--;
            tl.a++;
            tl.sum += 5 * m;
            addScore(s, 5 * m);
            s.fx.push("bonus");
        } else if (tl.c < tl.cities) {
            if (tl.tick < 260) return;
            tl.tick -= 260;
            tl.c++;
            tl.sum += 100 * m;
            addScore(s, 100 * m);
            s.fx.push("bonus");
        } else {
            tl.done = true;
            tl.tick = s.pt;
        }
    }
}

function endTally(s: DefenseState) {
    // Bonus cities rebuild destroyed ones.
    const dead = CITY_X.map((_, i) => i).filter((i) => !s.cities[i]);
    while (s.spare > 0 && dead.length) {
        const i = dead.splice(s.rng.int(dead.length), 1)[0]!;
        s.cities[i] = true;
        s.spare--;
    }
    if (!citiesLeft(s)) {
        gameOver(s);
        return;
    }
    s.wave++;
    startWave(s);
}

function stepWorld(s: DefenseState, dt: number) {
    const sec = dt / 1000;
    const live = s.ph === Ph.Play;

    // Spawns
    if (live) {
        s.waveT += dt;
        while (s.queue.length && s.queue[0]!.t <= s.waveT && s.enemies.length < MAX_ENEMIES) spawn(s, s.queue.shift()!.k);
    }

    // Counter-missiles
    const flying: Missile[] = [];
    for (const m of s.missiles) {
        const sp = Math.hypot(m.vx, m.vy);
        m.d -= sp * sec;
        if (m.d <= 0) {
            // A counter-missile always detonates; at the hard cap the oldest blast makes room.
            if (s.blasts.length >= MAX_BLASTS + MAX_MISSILES) s.blasts.splice(Math.max(0, s.blasts.findIndex((b) => b.k !== 0)), 1);
            s.blasts.push({ x: m.tx, y: m.ty, t: 0, R: BLAST_R, k: 0 });
            s.fx.push("blast");
        } else {
            m.x += m.vx * sec;
            m.y += m.vy * sec;
            flying.push(m);
        }
    }
    s.missiles = flying;

    // Enemies
    const next: Enemy[] = [];
    const born: Enemy[] = [];
    for (const e of s.enemies) {
        if (e.k === 2) {
            e.x += e.vx * sec;
            e.dropT -= dt;
            if (live && e.dropT <= 0 && e.drops > 0) {
                e.dropT = s.rng.range(1300, 2300);
                if (e.x > 60 && e.x < 940) {
                    e.drops--;
                    born.push(warhead(s, e.x, e.y + 10, 0, warheadSpeed(s.wave)));
                }
            }
            if (e.x < -60 || e.x > 1060) continue;
            next.push(e);
            continue;
        }
        if (e.k === 3) {
            // Smart warheads sidestep nearby blasts, then re-aim at their target.
            let push = 0;
            for (const b of s.blasts) {
                if (b.k === 1) continue;
                const dx = e.x - b.x;
                const dy = e.y - b.y;
                if (dy > -radius(b) - 120 && Math.abs(dx) < radius(b) + 80 && Math.hypot(dx, dy) < radius(b) + 110) push += dx >= 0 ? 1 : -1;
            }
            if (push) e.x = Math.max(10, Math.min(990, e.x + Math.sign(push) * 230 * sec));
            aim(e);
        }
        e.x += e.vx * sec;
        e.y += e.vy * sec;
        if (e.k === 1 && e.split && e.y >= e.split) {
            e.k = 0;
            e.split = 0;
            if (live) {
                const extra = 1 + s.rng.int(2);
                for (let i = 0; i < extra; i++) born.push(warhead(s, e.x, e.y, 0, e.sp));
            }
        }
        if (e.y >= e.ty) {
            impact(s, e);
            continue;
        }
        next.push(e);
    }
    for (const b of born) if (next.length < MAX_ENEMIES) next.push(b);
    s.enemies = next;

    // Blasts age; live ones destroy what they touch (and those explode in turn).
    for (const b of s.blasts) b.t += dt;
    s.blasts = s.blasts.filter((b) => b.t < blastLife(b));
    if (s.ph !== Ph.Over) {
        let boom = false;
        for (let pass = 0; pass < 2; pass++) {
            const survivors: Enemy[] = [];
            const m = mult(s.wave);
            for (const e of s.enemies) {
                let hit = false;
                for (const b of s.blasts) {
                    if (b.k === 1) continue;
                    const r = radius(b) + 4;
                    if (r > 4 && (e.x - b.x) ** 2 + (e.y - b.y) ** 2 <= r * r) {
                        hit = true;
                        break;
                    }
                }
                if (hit) {
                    addScore(s, PTS[e.k]! * m);
                    if (s.blasts.length < MAX_BLASTS) s.blasts.push({ x: e.x, y: e.y, t: 0, R: CHAIN_R, k: 2 });
                    boom = true;
                } else survivors.push(e);
            }
            s.enemies = survivors;
        }
        if (boom) s.fx.push("blast");
    }

    if (live && !s.queue.length && !s.enemies.length && !s.missiles.length && !s.blasts.length) startTally(s);
}

// ------------------------------------------------------------------ sounds

const sounds: SoundTable = {
    launch: [
        { f: 1400, to: 500, d: 0.18, noise: true, v: 0.18 },
        { f: 300, to: 900, d: 0.12, w: "triangle", v: 0.1 },
    ],
    blast: [
        { f: 700, to: 90, d: 0.45, noise: true, v: 0.4 },
        { f: 120, to: 45, d: 0.3, w: "sine", v: 0.25 },
    ],
    boom: [{ f: 400, to: 60, d: 0.35, noise: true, v: 0.3 }],
    city: [
        { f: 300, to: 40, d: 0.7, noise: true, v: 0.45 },
        { f: 220, to: 55, d: 0.6, w: "sawtooth", v: 0.2 },
    ],
    empty: [{ f: 140, d: 0.06, w: "square", v: 0.12 }],
    wave: [
        { f: 330, d: 0.12, w: "triangle" },
        { f: 440, d: 0.12, w: "triangle", at: 0.14 },
        { f: 330, d: 0.12, w: "triangle", at: 0.28 },
        { f: 660, d: 0.3, w: "triangle", at: 0.42 },
    ],
    bonus: [{ f: 1250, d: 0.04, w: "square", v: 0.1 }],
    extra: [
        { f: 523, d: 0.1, w: "triangle" },
        { f: 784, d: 0.1, w: "triangle", at: 0.1 },
        { f: 1047, d: 0.25, w: "triangle", at: 0.2 },
    ],
    sel: [{ f: 600, to: 800, d: 0.05, w: "triangle", v: 0.12 }],
    over: [
        { f: 200, to: 40, d: 1.2, noise: true, v: 0.4 },
        { f: 330, to: 55, d: 1.4, w: "sawtooth", v: 0.2, at: 0.2 },
    ],
};

// ------------------------------------------------------------------ drawing

const SKY_TOP = "#07041f";
const SKY_BOT = "#331046";
const GROUND_COL = "#12392f";
const RIM_COL = "#2f8f6a";
const MOUND_COL = "#245a44";
const CITY_COL = "#5fd0ff";
const WINDOW_COL = "#fff3b0";
const PLAYER_COL = "#7dffcf";
const ENEMY_COLS = ["#ff4d6d", "#ff9f43", "#c77dff", "#ffe14d"];
const FLASH_COL = "#ff8a3d";

// Fixed star field (constant, computed once).
const STARS: number[] = [];
{
    let z = 12345;
    for (let i = 0; i < 70; i++) {
        z = (z * 1103515245 + 12345) & 0x7fffffff;
        const x = z % 1000;
        z = (z * 1103515245 + 12345) & 0x7fffffff;
        const y = 70 + (z % 700);
        STARS.push(x, y, i % 3);
    }
}

/** Trail/blast color for the player: the badge's pattern color, or its background, if visible at night. */
function playerColor(av: Avatar | undefined): string {
    if (!av) return PLAYER_COL;
    const cands = av.pat ? [avatarAccent(av), AVATAR_COLORS[av.bg]] : [AVATAR_COLORS[av.bg]];
    for (const c of cands) if (c && c !== "#3a3a4a" && c !== "#000000") return c;
    return "#ffffff";
}

function drawCity(ctx: CanvasRenderingContext2D, cx: number, alive: boolean, fill: string | CanvasPattern, edge: string, tile: boolean, s = 1) {
    if (!alive) {
        ctx.fillStyle = "#3b2c38";
        ctx.beginPath();
        ctx.moveTo(cx - 36 * s, GROUND);
        ctx.lineTo(cx - 24 * s, GROUND - 10 * s);
        ctx.lineTo(cx - 8 * s, GROUND - 6 * s);
        ctx.lineTo(cx + 6 * s, GROUND - 14 * s);
        ctx.lineTo(cx + 22 * s, GROUND - 7 * s);
        ctx.lineTo(cx + 36 * s, GROUND);
        ctx.closePath();
        ctx.fill();
        return;
    }
    const bld: [number, number, number][] = [
        [-34, 14, 26],
        [-19, 15, 46],
        [-3, 13, 34],
        [11, 15, 52],
        [27, 9, 22],
    ];
    ctx.fillStyle = fill;
    for (const [dx, w, h] of bld) ctx.fillRect(cx + dx * s, GROUND - h * s, w * s, h * s);
    if (tile) return;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2;
    for (const [dx, w, h] of bld) ctx.strokeRect(cx + dx * s, GROUND - h * s, w * s, h * s);
    ctx.fillStyle = WINDOW_COL;
    for (const [dx, w, h] of bld) {
        for (let y = GROUND - h * s + 6; y < GROUND - 8; y += 10) {
            for (let x = cx + dx * s + 3; x + 3 < cx + (dx + w) * s - 2; x += 6) if (((x * 7 + y * 3) | 0) % 5) ctx.fillRect(x, y, 3, 4);
        }
    }
}

function drawBase(ctx: CanvasRenderingContext2D, i: number, ammo: number, sel: boolean, col: string, tile: boolean, t: number) {
    const bx = BASE_X[i]!;
    ctx.fillStyle = MOUND_COL;
    ctx.beginPath();
    ctx.moveTo(bx - 66, GROUND + 2);
    ctx.lineTo(bx - 38, LAUNCH_Y + 6);
    ctx.lineTo(bx + 38, LAUNCH_Y + 6);
    ctx.lineTo(bx + 66, GROUND + 2);
    ctx.closePath();
    ctx.fill();
    if (!tile) {
        ctx.strokeStyle = RIM_COL;
        ctx.lineWidth = 3;
        ctx.stroke();
    }
    if (ammo < 0) {
        ctx.fillStyle = "#1a1018";
        ctx.beginPath();
        ctx.ellipse(bx, LAUNCH_Y + 12, 30, 9, 0, 0, Math.PI * 2);
        ctx.fill();
        return;
    }
    // Remaining counter-missiles stacked on the mound: rows of 4, 3, 2, 1.
    const rows = [4, 3, 2, 1];
    let n = 0;
    ctx.fillStyle = col;
    for (let r = 0; r < rows.length; r++) {
        const cnt = rows[r]!;
        for (let k = 0; k < cnt; k++, n++) {
            if (n >= Math.min(AMMO, ammo)) break;
            const x = bx + (k - (cnt - 1) / 2) * 15;
            const y = GROUND - 8 - r * 12;
            if (tile) ctx.fillRect(x - 4, y - 8, 8, 10);
            else {
                ctx.beginPath();
                ctx.moveTo(x, y - 10);
                ctx.lineTo(x + 4, y);
                ctx.lineTo(x - 4, y);
                ctx.closePath();
                ctx.fill();
            }
        }
    }
    if (sel) {
        const bob = tile ? 0 : Math.sin(t / 150) * 4;
        ctx.beginPath();
        ctx.moveTo(bx - 14, LAUNCH_Y - 34 + bob);
        ctx.lineTo(bx + 14, LAUNCH_Y - 34 + bob);
        ctx.lineTo(bx, LAUNCH_Y - 18 + bob);
        ctx.closePath();
        ctx.fill();
    }
}

function drawEnemy(ctx: CanvasRenderingContext2D, x0: number, y0: number, x: number, y: number, k: number, tile: boolean, t: number) {
    const col = ENEMY_COLS[k] ?? ENEMY_COLS[0]!;
    if (k === 2) {
        // Bomber: a stubby delta wing with a blinking light.
        const dir = x >= x0 ? 1 : -1;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(x + 26 * dir, y);
        ctx.lineTo(x - 18 * dir, y - 14);
        ctx.lineTo(x - 10 * dir, y);
        ctx.lineTo(x - 18 * dir, y + 14);
        ctx.closePath();
        ctx.fill();
        if (!tile && Math.floor(t / 200) % 2) {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(x - 2, y - 2, 5, 5);
        }
        return;
    }
    if (k !== 3 || !tile) {
        ctx.strokeStyle = col;
        ctx.globalAlpha = k === 3 ? 0.35 : 0.9;
        ctx.lineWidth = tile ? 6 : 3;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.globalAlpha = 1;
    }
    if (k === 3) {
        const p = tile ? 12 : 11 + Math.sin(t / 90) * 3;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(x, y - p);
        ctx.lineTo(x + p, y);
        ctx.lineTo(x, y + p);
        ctx.lineTo(x - p, y);
        ctx.closePath();
        ctx.fill();
        return;
    }
    ctx.fillStyle = tile || Math.floor(t / 70) % 2 ? "#ffffff" : col;
    const h = tile ? 6 : 4;
    ctx.fillRect(x - h, y - h, h * 2, h * 2);
}

function crosshair(ctx: CanvasRenderingContext2D, x: number, y: number, col: string, tile: boolean) {
    ctx.strokeStyle = col;
    ctx.lineWidth = tile ? 6 : 3;
    ctx.beginPath();
    ctx.arc(x, y, 16, 0, Math.PI * 2);
    ctx.moveTo(x - 28, y);
    ctx.lineTo(x - 8, y);
    ctx.moveTo(x + 8, y);
    ctx.lineTo(x + 28, y);
    ctx.moveTo(x, y - 28);
    ctx.lineTo(x, y - 8);
    ctx.moveTo(x, y + 8);
    ctx.lineTo(x, y + 28);
    ctx.stroke();
}

function miniCity(ctx: CanvasRenderingContext2D, x: number, y: number, col: string) {
    ctx.fillStyle = col;
    ctx.fillRect(x - 12, y - 8, 7, 12);
    ctx.fillRect(x - 4, y - 16, 8, 20);
    ctx.fillRect(x + 5, y - 10, 7, 14);
}

export const defense: SoloGame<DefenseState, DefenseView> = {
    id: "defense",
    label: "City defense",
    kind: "solo",
    timeLimitSec: 180,
    help: "Tap to fire · arrows aim, Space fires · Shift picks a base",
    sounds,

    init(seed) {
        const s: DefenseState = {
            rng: new Rng(seed),
            wave: 1,
            ph: Ph.Intro,
            pt: 0,
            waveT: 0,
            queue: [],
            cities: CITY_X.map(() => true),
            ammo: BASE_X.map(() => AMMO),
            spare: 0,
            nextBonus: BONUS_EVERY,
            score: 0,
            enemies: [],
            missiles: [],
            blasts: [],
            cx: 500,
            cy: 450,
            stickA: 0,
            stickM: 0,
            sb: -1,
            skipAct: false,
            tally: { a: 0, c: 0, sum: 0, tick: 0, cities: 0, done: false },
            fx: [],
        };
        startWave(s);
        return s;
    },

    input(s, ev: Input) {
        if (s.ph === Ph.Over) return;
        switch (ev.k) {
            case "tap":
                s.cx = Math.max(0, Math.min(1000, ev.x));
                s.cy = Math.max(0, Math.min(1000, ev.y));
                fire(s, s.cx, s.cy);
                s.skipAct = true;
                break;
            case "act":
                if (s.skipAct) s.skipAct = false;
                else fire(s, s.cx, s.cy);
                break;
            case "act2":
                s.sb = s.sb >= BASE_X.length - 1 ? -1 : s.sb + 1;
                s.fx.push("sel");
                break;
            case "dir":
                // Held keys also send a stick; a key press nudges for fine aim.
                if (ev.src === "key") {
                    const [dx, dy] = ev.d === "left" ? [-1, 0] : ev.d === "right" ? [1, 0] : ev.d === "up" ? [0, -1] : [0, 1];
                    s.cx = Math.max(0, Math.min(1000, s.cx + dx * NUDGE));
                    s.cy = Math.max(0, Math.min(1000, s.cy + dy * NUDGE));
                }
                break;
            case "stick":
                s.stickA = Number.isFinite(ev.a) ? ev.a : 0;
                s.stickM = Number.isFinite(ev.m) ? Math.max(0, Math.min(1, ev.m)) : 0;
                break;
        }
    },

    step(s, dt) {
        dt = Math.max(0, Math.min(50, dt));
        s.pt += dt;
        if (s.stickM > 0 && s.ph !== Ph.Over) {
            const d = (AIM_SPEED * s.stickM * dt) / 1000;
            s.cx = Math.max(0, Math.min(1000, s.cx + Math.cos(s.stickA) * d));
            s.cy = Math.max(0, Math.min(1000, s.cy + Math.sin(s.stickA) * d));
        }
        if (s.ph === Ph.Intro) {
            if (s.pt >= INTRO_MS) {
                s.ph = Ph.Play;
                s.pt = 0;
            }
            return;
        }
        if (s.ph === Ph.Tally) {
            stepTally(s, dt);
            return;
        }
        stepWorld(s, dt);
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => s.score,
    over: (s) => s.ph === Ph.Over,

    view(s) {
        const r = Math.round;
        const e: number[] = [];
        for (const x of s.enemies) e.push(r(x.x0), r(x.y0), r(x.x), r(x.y), x.k);
        const m: number[] = [];
        for (const x of s.missiles) m.push(x.sx, r(x.x), r(x.y), r(x.tx), r(x.ty));
        const b: number[] = [];
        for (const x of s.blasts) b.push(r(x.x), r(x.y), r(radius(x)), x.k);
        let c = 0;
        s.cities.forEach((on, i) => (c |= on ? 1 << i : 0));
        return {
            w: s.wave,
            ph: s.ph,
            pt: r(Math.min(s.pt, 1e6)),
            s: s.score,
            c,
            sp: s.spare,
            am: s.ammo.slice(),
            x: r(s.cx),
            y: r(s.cy),
            sb: s.sb,
            e,
            m,
            b,
            tb: s.ph === Ph.Tally ? [s.tally.a, s.tally.c, s.tally.sum] : [],
        };
    },

    preview() {
        return {
            w: 4,
            ph: 1,
            pt: 9000,
            s: 3475,
            c: 0b111011,
            sp: 0,
            am: [6, 2, 7],
            x: 640,
            y: 380,
            sb: -1,
            e: [
                120, 0, 236, 470, 0,
                420, 0, 371, 520, 0,
                760, 0, 700, 330, 1,
                870, 0, 820, 610, 0,
                300, 0, 334, 250, 0,
                1040, 230, 610, 230, 2,
                560, 0, 548, 160, 3,
                640, 0, 655, 700, 0,
            ],
            m: [500, 590, 470, 640, 380, 930, 860, 640, 790, 560],
            b: [520, 300, 64, 0, 460, 360, 30, 2, 250, 420, 46, 0, 280, 890, 24, 1],
            tb: [],
        };
    },

    render(ctx, v, { t, tile, av }) {
        const pcol = playerColor(av);
        if (tile) clear(ctx, "#140a33");
        else {
            const g = ctx.createLinearGradient(0, 0, 0, GROUND);
            g.addColorStop(0, SKY_TOP);
            g.addColorStop(1, SKY_BOT);
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 1000, 1000);
            for (let i = 0; i < STARS.length; i += 3) {
                const tw = (Math.floor(t / 400) + i) % 7 === 0;
                ctx.fillStyle = tw ? "#ffffff" : STARS[i + 2] ? "#8f86c9" : "#c9c2ff";
                ctx.fillRect(STARS[i]!, STARS[i + 1]!, 3, 3);
            }
        }

        // Ground, cities, bases
        ctx.fillStyle = GROUND_COL;
        ctx.fillRect(0, GROUND, 1000, 100);
        ctx.fillStyle = RIM_COL;
        ctx.fillRect(0, GROUND, 1000, 5);
        const cityFill = av ? (tile ? (AVATAR_COLORS[av.bg] ?? CITY_COL) : avatarFill(ctx, av, 16)) : CITY_COL;
        const cityEdge = av ? pcol : "#2a7fb0";
        for (let i = 0; i < CITY_X.length; i++) drawCity(ctx, CITY_X[i]!, !!(v.c & (1 << i)), cityFill, cityEdge, tile);
        for (let i = 0; i < BASE_X.length; i++) drawBase(ctx, i, v.am[i] ?? 0, v.sb === i, pcol, tile, t);

        // Incoming
        for (let i = 0; i + 4 < v.e.length; i += 5) drawEnemy(ctx, v.e[i]!, v.e[i + 1]!, v.e[i + 2]!, v.e[i + 3]!, v.e[i + 4]!, tile, t);

        // Counter-missiles
        for (let i = 0; i + 4 < v.m.length; i += 5) {
            const [sx, x, y, tx, ty] = [v.m[i]!, v.m[i + 1]!, v.m[i + 2]!, v.m[i + 3]!, v.m[i + 4]!];
            ctx.strokeStyle = pcol;
            ctx.lineWidth = tile ? 6 : 3;
            ctx.beginPath();
            ctx.moveTo(sx, LAUNCH_Y);
            ctx.lineTo(x, y);
            ctx.stroke();
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(x - 3, y - 3, 6, 6);
            if (!tile && Math.floor(t / 120) % 2) {
                ctx.beginPath();
                ctx.moveTo(tx - 8, ty - 8);
                ctx.lineTo(tx + 8, ty + 8);
                ctx.moveTo(tx + 8, ty - 8);
                ctx.lineTo(tx - 8, ty + 8);
                ctx.lineWidth = 2;
                ctx.stroke();
            }
        }

        // Blasts
        for (let i = 0; i + 3 < v.b.length; i += 4) {
            const x = v.b[i]!;
            const y = v.b[i + 1]!;
            const r = Math.max(0, Math.min(120, v.b[i + 2]!));
            const k = v.b[i + 3]!;
            if (r <= 0) continue;
            if (k === 1) {
                ctx.fillStyle = FLASH_COL;
                ctx.beginPath();
                ctx.arc(x, y, r, Math.PI, 0);
                ctx.fill();
                continue;
            }
            const phase = (Math.floor(t / 55) + i) % 3;
            if (!tile) {
                ctx.globalAlpha = 0.3;
                ctx.fillStyle = pcol;
                ctx.beginPath();
                ctx.arc(x, y, r * 1.18, 0, Math.PI * 2);
                ctx.fill();
                ctx.globalAlpha = 1;
            }
            ctx.fillStyle = tile ? pcol : phase === 0 ? "#ffffff" : phase === 1 ? pcol : k === 2 ? "#ffd1e0" : pcol;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
            if (!tile && av && av.pat && r > 20) {
                // Badge pattern glints inside bigger blasts.
                ctx.globalAlpha = 0.35;
                ctx.fillStyle = avatarFill(ctx, av, 20);
                ctx.beginPath();
                ctx.arc(x, y, r * 0.7, 0, Math.PI * 2);
                ctx.fill();
                ctx.globalAlpha = 1;
            }
        }

        if (v.ph === Ph.Play || v.ph === Ph.Intro) crosshair(ctx, v.x, v.y, pcol, tile);

        // HUD
        text(ctx, String(v.s), 30, 42, tile ? 56 : 38, "#ffffff", "left");
        if (!tile) {
            text(ctx, `WAVE ${v.w}`, 500, 32, 26, "#c9b8ff");
            text(ctx, `x${mult(v.w)}`, 500, 64, 22, "#ffe14d");
        }
        const spare = Math.min(MAX_SPARE, Math.max(0, v.sp));
        const right = av ? 900 : 970;
        for (let i = 0; i < spare; i++) miniCity(ctx, right - i * 32, 44, CITY_COL);
        if (av) {
            if (tile) {
                ctx.fillStyle = AVATAR_COLORS[av.bg] ?? "#fff";
                ctx.beginPath();
                ctx.arc(950, 44, 34, 0, Math.PI * 2);
                ctx.fill();
            } else drawAvatar(ctx, av, 950, 44, 30);
        }

        // Banners
        if (v.ph === Ph.Intro) {
            const a = Math.min(1, v.pt / 200);
            ctx.globalAlpha = a;
            text(ctx, `WAVE ${v.w}`, 500, 380, 72, pcol, "center", tile ? 0 : 20);
            if (!tile) {
                text(ctx, "DEFEND THE CITIES", 500, 470, 30, "#ffffff");
                text(ctx, `x${mult(v.w)} POINTS`, 500, 530, 28, "#ffe14d");
            }
            ctx.globalAlpha = 1;
        } else if (v.ph === Ph.Tally) {
            ctx.fillStyle = "rgba(10,4,30,0.75)";
            ctx.fillRect(200, 300, 600, 300);
            ctx.strokeStyle = pcol;
            ctx.lineWidth = 4;
            ctx.strokeRect(200, 300, 600, 300);
            text(ctx, "BONUS", 500, 350, 44, pcol);
            const na = Math.max(0, Math.min(40, v.tb[0] ?? 0));
            const nc = Math.max(0, Math.min(6, v.tb[1] ?? 0));
            ctx.fillStyle = pcol;
            for (let i = 0; i < na; i++) {
                const x = 240 + (i % 30) * 17;
                const y = 430 + Math.floor(i / 30) * 22;
                ctx.fillRect(x, y - 12, 6, 16);
            }
            for (let i = 0; i < nc; i++) miniCity(ctx, 260 + i * 60, 500, av ? (AVATAR_COLORS[av.bg] ?? CITY_COL) : CITY_COL);
            text(ctx, `+${v.tb[2] ?? 0}`, 500, 560, 36, "#ffe14d");
        } else if (v.ph === Ph.Over) {
            ctx.fillStyle = "rgba(0,0,0,0.6)";
            ctx.fillRect(0, 330, 1000, 260);
            text(ctx, "GAME OVER", 500, 420, 72, "#ff4d6d", "center", tile ? 0 : 24);
            text(ctx, `SCORE ${v.s}`, 500, 520, 36, "#ffffff");
        }
        if (!tile) scanlines(ctx, 0.08);
    },
};
