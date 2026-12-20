// Endless 3-lane runner on a neon highway. Dodge hurdles, duck under gates, hop
// over or steer around freight pods (some have ramps you can run up), grab coins,
// magnets and 2x boosts. Original art, palette and sounds.
import { AVATAR_COLORS, avatarAccent, avatarFill, drawAvatar, type Avatar } from "../../avatar";
import { circle, clear, roundRect, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";

// World units are meters. z grows forward; the player is at z = s.dist.
const LANE_W = 2.2;
const G = 38; // gravity m/s^2
const JUMP_V = 11.5; // ~1.75 m apex, ~0.6 s airtime
const DROP_V = -26; // fast drop when rolling mid-air
const ROLL_MS = 620;
const LANE_SPEED = 11; // lanes per second while switching
const POD_TOP = 2.3; // height of freight pod roofs
const RAMP_LEN = 7;
const LOW_CLEAR = 0.8; // feet must be this high to clear a hurdle
const SHIELD_MS = 10000; // duration of magnet / 2x
const CRASH_MS = 1300; // crash animation before game over
const VIEW_AHEAD = 130;

// Obstacle types
const LOW = 1; // hurdle: jump or roll
const HIGH = 2; // overhead gate: roll only
const POD = 3; // freight pod blocking a lane: change lanes
const RAMP_POD = 4; // pod with a ramp in front: run up and over
// Power-up types
const MAGNET = 1;
const DOUBLE = 2;

interface Obs {
    t: number;
    l: number;
    z0: number;
    z1: number;
}
interface Coin {
    l: number; // lane (float while pulled by the magnet)
    z: number;
    y: number;
    pull: boolean;
}
interface Pow {
    t: number;
    l: number;
    z: number;
}

export interface RunnerState {
    rng: Rng;
    t: number; // ms of play
    dist: number;
    speed: number;
    lane: number; // target lane 0..2
    fromLane: number;
    lx: number; // lateral position in lanes (animated)
    y: number; // feet height
    vy: number;
    roll: number; // ms of roll left
    rollQueued: boolean;
    onGround: boolean;
    obs: Obs[];
    coins: Coin[];
    pows: Pow[];
    genZ: number;
    rows: number;
    coinCount: number;
    pts: number;
    magnet: number;
    double: number;
    crash: number; // -1 running, else ms since crash
    bump: number; // ms since a side bump (for shake), large = none
    lastSwipe: { d: string; t: number };
    over: boolean;
    fx: string[];
}

export interface RunnerView {
    d: number; // distance (m, 1 decimal)
    sp: number; // speed m/s
    lx: number;
    y: number;
    gy: number; // ground height under the player (shadow)
    r: number; // roll ms left
    o: number[]; // flat [type, lane, z0 rel (dm), len (dm)] * n
    c: number[]; // flat [lane*100, z rel (dm), y (dm)] * n
    p: number[]; // flat [type, lane, z rel (dm)] * n
    mg: number; // magnet ms left
    x2: number; // 2x ms left
    co: number; // coins
    s: number; // score
    cr: number; // ms since crash, -1 = running
    bu: number; // ms since bump
    ov: boolean;
}

function speedAt(dist: number) {
    return Math.min(30, 13 + dist / 130);
}

// ---------------------------------------------------------------------------
// Pattern generation. Every row leaves at least one way through.
function addCoinsLine(s: RunnerState, l: number, z: number, n: number, y = 0.6) {
    for (let i = 0; i < n; i++) s.coins.push({ l, z: z + i * 2.6, y, pull: false });
}

function addCoinsArc(s: RunnerState, l: number, zc: number, base = 0) {
    // follows a jump over a hurdle at zc
    for (let i = 0; i < 7; i++) {
        const k = i / 6;
        s.coins.push({ l, z: zc - 5.4 + k * 10.8, y: base + 0.6 + 1.25 * Math.sin(Math.PI * k), pull: false });
    }
}

function genRow(s: RunnerState) {
    const r = s.rng;
    const z = s.genZ;
    const v = speedAt(z);
    const hard = Math.min(1, z / 3000);
    let end = z; // furthest z used by this row
    s.rows++;
    const lanes = r.shuffle([0, 1, 2]);
    const roll = r.next();

    if (s.rows % 17 === 0) {
        // power-up row: a single obstacle and a power-up in a free lane
        s.obs.push({ t: r.next() < 0.5 ? LOW : HIGH, l: lanes[0]!, z0: z, z1: z + 0.5 });
        s.pows.push({ t: r.next() < 0.5 ? MAGNET : DOUBLE, l: lanes[1]!, z });
        addCoinsLine(s, lanes[2]!, z - 6, 5);
    } else if (roll < 0.16 - hard * 0.08) {
        // breather: coins only
        if (r.next() < 0.5) addCoinsLine(s, lanes[0]!, z, 8);
        else {
            s.obs.push({ t: LOW, l: lanes[0]!, z0: z, z1: z + 0.5 });
            addCoinsArc(s, lanes[0]!, z + 0.25);
        }
        end = z + 18;
    } else if (roll < 0.36) {
        // single obstacle, coins elsewhere
        const t = r.next() < 0.55 ? LOW : HIGH;
        s.obs.push({ t, l: lanes[0]!, z0: z, z1: z + 0.5 });
        if (t === LOW && r.next() < 0.5) addCoinsArc(s, lanes[0]!, z + 0.25);
        else addCoinsLine(s, lanes[1]!, z - 8, 6);
    } else if (roll < 0.56) {
        // two lanes blocked by bars/pods, one free
        for (let i = 0; i < 2; i++) {
            const k = r.next();
            if (k < 0.35) s.obs.push({ t: LOW, l: lanes[i]!, z0: z, z1: z + 0.5 });
            else if (k < 0.65) s.obs.push({ t: HIGH, l: lanes[i]!, z0: z, z1: z + 0.5 });
            else {
                const len = 8 + r.int(8);
                s.obs.push({ t: POD, l: lanes[i]!, z0: z, z1: z + len });
                end = Math.max(end, z + len);
            }
        }
        addCoinsLine(s, lanes[2]!, z - 4, 5);
    } else if (roll < 0.74) {
        // a wall of bars across all three lanes: roll always works, jump if all low
        const allLow = r.next() < 0.45;
        for (const l of lanes) s.obs.push({ t: allLow || r.next() < 0.4 ? LOW : HIGH, l, z0: z, z1: z + 0.5 });
        if (allLow) addCoinsArc(s, lanes[0]!, z + 0.25);
    } else {
        // freight pods. Either one lane stays open, or a ramp leads over the top.
        const nPods = r.next() < 0.4 + hard * 0.4 ? 3 : 2;
        const rampLane = nPods === 3 ? lanes[0]! : r.next() < 0.5 ? lanes[0]! : -1;
        for (let i = 0; i < nPods; i++) {
            const l = lanes[i]!;
            const len = 14 + r.int(14);
            const zz = z + (l === rampLane ? 0 : r.int(4) * 2);
            s.obs.push({ t: l === rampLane ? RAMP_POD : POD, l, z0: zz, z1: zz + len });
            end = Math.max(end, zz + len);
            if (l === rampLane) addCoinsLine(s, l, zz + 1, Math.floor(len / 2.6) - 1, POD_TOP + 0.6);
        }
        if (nPods === 2) addCoinsLine(s, lanes[2]!, z - 2, 7);
        end += v * 0.35; // time to come down from a roof
    }
    s.genZ = end + Math.max(13, v * (1.05 - 0.3 * hard));
}

function ensureGenerated(s: RunnerState) {
    while (s.genZ < s.dist + VIEW_AHEAD + 30) genRow(s);
}

function groundAt(s: RunnerState, lane: number, z: number) {
    let g = 0;
    for (const o of s.obs) {
        if (o.l !== lane || (o.t !== POD && o.t !== RAMP_POD)) continue;
        if (z >= o.z0 && z <= o.z1) g = Math.max(g, POD_TOP);
        else if (o.t === RAMP_POD && z >= o.z0 - RAMP_LEN && z < o.z0) g = Math.max(g, (POD_TOP * (z - (o.z0 - RAMP_LEN))) / RAMP_LEN);
    }
    return g;
}

/** Height of solid pod bodies (not ramps) in a lane at z. */
function solidAt(s: RunnerState, lane: number, z: number) {
    for (const o of s.obs) {
        if (o.l === lane && (o.t === POD || o.t === RAMP_POD) && z >= o.z0 && z <= o.z1) return POD_TOP;
    }
    return 0;
}

/** Would moving into `lane` now put you into the side of a pod? (Ramps just lift you.) */
function podBlocks(s: RunnerState, lane: number, z: number, y: number, ahead = 0.4) {
    if (y >= POD_TOP - 0.35) return false;
    for (const o of s.obs) {
        if (o.l !== lane || (o.t !== POD && o.t !== RAMP_POD)) continue;
        const front = o.t === RAMP_POD ? o.z0 - 0.5 : o.z0 - ahead;
        if (z >= front && z - 0.4 <= o.z1) return true;
    }
    return false;
}

// ---------------------------------------------------------------------------
function crash(s: RunnerState) {
    if (s.crash >= 0) return;
    s.crash = 0;
    s.fx.push("crash");
}

function jump(s: RunnerState) {
    if (!s.onGround) return;
    s.vy = JUMP_V;
    s.onGround = false;
    s.roll = 0;
    s.rollQueued = false;
    s.fx.push("jump");
}

function rollDown(s: RunnerState) {
    if (!s.onGround) {
        s.vy = Math.min(s.vy, DROP_V);
        s.rollQueued = true;
        s.fx.push("drop");
        return;
    }
    if (s.roll <= 0) s.fx.push("roll");
    s.roll = ROLL_MS;
}

function changeLane(s: RunnerState, dl: number) {
    const to = s.lane + dl;
    if (to < 0 || to > 2) {
        s.bump = 0;
        s.fx.push("bump");
        return;
    }
    if (podBlocks(s, to, s.dist, s.y, 0.4 + s.speed * 0.06)) {
        s.bump = 0;
        s.fx.push("bump");
        return;
    }
    s.fromLane = s.lane;
    s.lane = to;
    s.fx.push("swish");
}

function tick(s: RunnerState, h: number) {
    const sec = h / 1000;
    s.t += h;
    s.bump += h;
    s.speed = speedAt(s.dist);
    const prev = s.dist;
    const dz = s.speed * sec;
    s.dist += dz;
    const mult = s.double > 0 ? 2 : 1;
    s.pts += dz * mult;
    if (s.magnet > 0) s.magnet = Math.max(0, s.magnet - h);
    if (s.double > 0) s.double = Math.max(0, s.double - h);

    // lateral
    const tl = s.lane;
    if (s.lx !== tl) {
        const d = LANE_SPEED * sec;
        s.lx = Math.abs(tl - s.lx) <= d ? tl : s.lx + Math.sign(tl - s.lx) * d;
        if (s.lx === tl) s.fromLane = tl;
    }
    let lane = Math.round(s.lx);

    // Inside a pod's volume? Either we slid into its side (bounce back) or hit its front.
    if (solidAt(s, lane, s.dist) - s.y > 0.35) {
        if (lane !== s.fromLane && s.lane !== s.fromLane) {
            s.lx = s.fromLane + (s.lx > s.fromLane ? 0.45 : -0.45);
            s.lane = s.fromLane;
            s.bump = 0;
            s.fx.push("bump");
            lane = Math.round(s.lx);
        } else return crash(s);
    }

    // vertical
    const gnd = groundAt(s, lane, s.dist);
    if (!s.onGround || s.y > gnd + 0.01) {
        s.onGround = false;
        s.vy -= G * sec;
        s.y += s.vy * sec;
        if (s.y <= gnd) {
            s.y = gnd;
            s.vy = 0;
            s.onGround = true;
            if (s.rollQueued) {
                s.rollQueued = false;
                s.roll = ROLL_MS;
                s.fx.push("roll");
            } else s.fx.push("land");
        }
    } else {
        s.y = gnd;
        s.vy = 0;
        s.onGround = true;
    }
    if (s.roll > 0) s.roll = Math.max(0, s.roll - h);

    // collisions with obstacles crossed during this tick
    const lo = prev - 0.3;
    const hi = s.dist + 0.3;
    for (const o of s.obs) {
        if (o.z1 < lo || o.z0 > hi) continue;
        if (o.l !== lane) continue;
        if (o.t === LOW && s.roll <= 0 && s.y < LOW_CLEAR) return crash(s);
        if (o.t === HIGH && s.roll <= 0 && s.y < 2.6) return crash(s);
    }
    // coins
    for (let i = s.coins.length - 1; i >= 0; i--) {
        const c = s.coins[i]!;
        if (s.magnet > 0 && !c.pull && c.z - s.dist < 14 && c.z > s.dist - 1) c.pull = true;
        if (c.pull) {
            const k = Math.min(1, sec * 9);
            c.l += (s.lx - c.l) * k;
            c.y += (s.y + 0.9 - c.y) * k;
            c.z += (s.dist + 0.4 - c.z) * k;
        }
        if (Math.abs(c.l - s.lx) < 0.5 && c.z >= lo - 0.5 && c.z <= hi + 0.5 && c.y > s.y - 0.3 && c.y < s.y + 2.1) {
            s.coins.splice(i, 1);
            s.coinCount++;
            s.pts += 10 * mult;
            s.fx.push("coin");
        }
    }
    for (let i = s.pows.length - 1; i >= 0; i--) {
        const p = s.pows[i]!;
        if (p.l === lane && p.z >= lo - 0.5 && p.z <= hi + 0.5 && s.y < 2) {
            s.pows.splice(i, 1);
            if (p.t === MAGNET) s.magnet = SHIELD_MS;
            else s.double = SHIELD_MS;
            s.fx.push("power");
        }
    }

    // forget the past
    const cut = s.dist - 12;
    if (s.obs.length && s.obs[0]!.z1 < cut) s.obs = s.obs.filter((o) => o.z1 >= cut);
    if (s.coins.length && s.coins[0]!.z < cut) s.coins = s.coins.filter((c) => c.z >= cut);
    if (s.pows.length && s.pows[0]!.z < cut) s.pows = s.pows.filter((p) => p.z >= cut);
    ensureGenerated(s);
}

// ---------------------------------------------------------------------------
const sounds: SoundTable = {
    coin: [
        { f: 1320, d: 0.05, w: "square", v: 0.1 },
        { f: 1980, d: 0.08, w: "square", v: 0.1, at: 0.05 },
    ],
    jump: [{ f: 260, to: 720, d: 0.14, w: "triangle", v: 0.22 }],
    land: [{ f: 180, to: 90, d: 0.05, noise: true, v: 0.12 }],
    drop: [{ f: 700, to: 160, d: 0.1, w: "triangle", v: 0.18 }],
    roll: [{ f: 400, to: 1400, d: 0.2, noise: true, v: 0.22 }],
    swish: [{ f: 1800, to: 600, d: 0.09, noise: true, v: 0.16 }],
    bump: [{ f: 120, to: 70, d: 0.1, w: "square", v: 0.2 }],
    power: [
        { f: 523, d: 0.07, w: "triangle" },
        { f: 659, d: 0.07, w: "triangle", at: 0.07 },
        { f: 784, d: 0.07, w: "triangle", at: 0.14 },
        { f: 1047, d: 0.07, w: "triangle", at: 0.21 },
        { f: 1568, d: 0.22, w: "triangle", at: 0.28 },
    ],
    crash: [
        { f: 1200, to: 100, d: 0.35, noise: true, v: 0.45 },
        { f: 300, to: 40, d: 0.7, w: "sawtooth", v: 0.25, at: 0.05 },
    ],
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export const runner: SoloGame<RunnerState, RunnerView> = {
    id: "runner",
    label: "Lane runner",
    kind: "solo",
    timeLimitSec: 180,
    help: "Swipe / ← → change lane · ↑ / tap / Space jump · ↓ roll (drops you fast mid-air) · grab coins, magnets and 2×",
    sounds,

    init(seed) {
        const s: RunnerState = {
            rng: new Rng(seed),
            t: 0,
            dist: 0,
            speed: speedAt(0),
            lane: 1,
            fromLane: 1,
            lx: 1,
            y: 0,
            vy: 0,
            roll: 0,
            rollQueued: false,
            onGround: true,
            obs: [],
            coins: [],
            pows: [],
            genZ: 45,
            rows: 0,
            coinCount: 0,
            pts: 0,
            magnet: 0,
            double: 0,
            crash: -1,
            bump: 1e9,
            lastSwipe: { d: "", t: -1e9 },
            over: false,
            fx: [],
        };
        addCoinsLine(s, 1, 14, 8);
        ensureGenerated(s);
        return s;
    },

    input(s, ev: Input) {
        if (s.crash >= 0) return;
        let d: string | null = null;
        if (ev.k === "dir") {
            if (ev.src === "swipe") {
                // One swipe stroke = one move: a long drag sends several dir events.
                const same = ev.d === s.lastSwipe.d && s.t - s.lastSwipe.t < 220;
                s.lastSwipe = { d: ev.d, t: s.t };
                if (same) return;
            }
            d = ev.d;
        } else if (ev.k === "flick") {
            // Flicks follow the swipe dir events of the same stroke; only use one on its own.
            if (s.t - s.lastSwipe.t < 300) return;
            d = ev.d;
        } else if (ev.k === "act") {
            d = "up";
        } else if (ev.k === "act2") {
            d = "down";
        }
        if (d === "left") changeLane(s, -1);
        else if (d === "right") changeLane(s, 1);
        else if (d === "up") jump(s);
        else if (d === "down") rollDown(s);
    },

    step(s, dt) {
        if (s.over) return;
        if (s.crash >= 0) {
            s.crash += dt;
            if (s.crash >= CRASH_MS) s.over = true;
            return;
        }
        const n = Math.max(1, Math.ceil(dt / 16));
        for (let i = 0; i < n && s.crash < 0; i++) tick(s, dt / n);
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => Math.floor(s.pts),
    over: (s) => s.over,

    view(s) {
        const o: number[] = [];
        for (const ob of s.obs) {
            const z0 = ob.z0;
            if (ob.z1 < s.dist - 10 || z0 - RAMP_LEN > s.dist + VIEW_AHEAD) continue;
            o.push(ob.t, ob.l, Math.round((z0 - s.dist) * 10), Math.round((ob.z1 - ob.z0) * 10));
        }
        const c: number[] = [];
        for (const co of s.coins) {
            if (co.z < s.dist - 8 || co.z > s.dist + VIEW_AHEAD) continue;
            if (c.length >= 3 * 48) break;
            c.push(Math.round(co.l * 100), Math.round((co.z - s.dist) * 10), Math.round(co.y * 10));
        }
        const p: number[] = [];
        for (const pw of s.pows) {
            if (pw.z < s.dist - 8 || pw.z > s.dist + VIEW_AHEAD) continue;
            p.push(pw.t, pw.l, Math.round((pw.z - s.dist) * 10));
        }
        return {
            d: r1(s.dist),
            sp: r1(s.speed),
            lx: r2(s.lx),
            y: r2(s.y),
            gy: r2(groundAt(s, Math.round(s.lx), s.dist)),
            r: Math.round(s.roll),
            o,
            c,
            p,
            mg: Math.round(s.magnet / 100) * 100,
            x2: Math.round(s.double / 100) * 100,
            co: s.coinCount,
            s: Math.floor(s.pts),
            cr: Math.round(s.crash),
            bu: Math.min(9999, Math.round(s.bump)),
            ov: s.over,
        };
    },

    preview() {
        return {
            d: 1287.4,
            sp: 22.9,
            lx: 0.62,
            y: 1.1,
            gy: 0,
            r: 0,
            o: [LOW, 0, 40, 5, POD, 2, 150, 180, RAMP_POD, 1, 420, 200, HIGH, 0, 300, 5, LOW, 2, 520, 5, HIGH, 1, 800, 5],
            c: [100, 60, 6, 100, 86, 6, 100, 112, 6, 100, 138, 6, 0, 330, 6, 0, 356, 6, 100, 440, 29, 100, 466, 29, 100, 492, 29],
            p: [MAGNET, 0, 600],
            mg: 0,
            x2: 6400,
            co: 87,
            s: 3412,
            cr: -1,
            bu: 9999,
            ov: false,
        };
    },

    render(ctx, v, { t, tile, av }) {
        renderRunner(ctx, v, t, tile, av);
    },
};

// ---------------------------------------------------------------------------
// Rendering: simple pinhole projection onto a road that recedes to the horizon.
const HZ = 340; // horizon y
const CAM_H = 3.4;
const CAM_BACK = 8;
const FOCAL = ((840 - HZ) * CAM_BACK) / CAM_H;
const NEAR = 0.6;

const C = {
    sky0: "#12003a",
    sky1: "#5a0f6e",
    sky2: "#ff4f8b",
    ground: "#0b0220",
    road: "#160a33",
    grid: "#ff2fb4",
    lane: "#29e7ff",
    pod: "#24124f",
    podTop: "#3a1f7a",
    podEdge: "#ff4fd8",
    low: "#ffd23a",
    high: "#ff3d7f",
    coin: "#ffd447",
    suit: "#3b2a8a",
    accent: "#29e7ff",
    scarf: "#ff3d9a",
};

interface Cam {
    x: number; // lateral meters
    h: number; // camera height
    shake: number;
}

function proj(cam: Cam, xm: number, ym: number, zrel: number): [number, number, number] {
    const depth = Math.max(NEAR, zrel + CAM_BACK);
    const sc = FOCAL / depth;
    return [500 + (xm - cam.x) * sc + cam.shake, HZ + (cam.h - ym) * sc, sc];
}

const laneX = (l: number) => (l - 1) * LANE_W;

function quad(ctx: CanvasRenderingContext2D, a: number[], b: number[], c: number[], d: number[]) {
    ctx.beginPath();
    ctx.moveTo(a[0]!, a[1]!);
    ctx.lineTo(b[0]!, b[1]!);
    ctx.lineTo(c[0]!, c[1]!);
    ctx.lineTo(d[0]!, d[1]!);
    ctx.closePath();
}

function renderRunner(ctx: CanvasRenderingContext2D, v: RunnerView, t: number, tile: boolean, av?: Avatar) {
    const crashed = v.cr >= 0;
    const shake = crashed && v.cr < 400 ? Math.sin(v.cr / 12) * (400 - v.cr) * 0.05 : v.bu < 200 ? Math.sin(v.bu / 10) * 8 : 0;
    const cam: Cam = { x: laneX(v.lx) * 0.55, h: CAM_H + v.y * 0.55, shake };

    // Sky
    if (tile) clear(ctx, C.sky1);
    else {
        const g = ctx.createLinearGradient(0, 0, 0, HZ);
        g.addColorStop(0, C.sky0);
        g.addColorStop(0.6, C.sky1);
        g.addColorStop(1, C.sky2);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 1000, HZ);
        // stars
        ctx.fillStyle = "rgba(255,255,255,0.7)";
        for (let i = 0; i < 40; i++) {
            const sx = (i * 263) % 1000;
            const sy = (i * 97) % (HZ - 120);
            const tw = (Math.sin(t / 400 + i) + 1) / 2;
            ctx.fillRect(sx, sy, 2 + tw * 2, 2 + tw * 2);
        }
    }
    // Sun with bands
    const sunX = 500 - cam.x * 6;
    circle(ctx, sunX, HZ - 20, 150, tile ? "#ffb347" : "#ffa94d");
    if (!tile) {
        const sg = ctx.createLinearGradient(0, HZ - 170, 0, HZ);
        sg.addColorStop(0, "#fff36b");
        sg.addColorStop(1, "#ff3d8b");
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(sunX, HZ - 20, 150, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = C.sky2;
        for (let i = 0; i < 6; i++) ctx.fillRect(sunX - 160, HZ - 90 + i * 16, 320, 3 + i * 1.6);
    }
    // Mountains (wireframe ridges)
    ctx.fillStyle = "#1a0436";
    ctx.beginPath();
    ctx.moveTo(0, HZ);
    const ridge = [0, 60, 140, 30, 230, 95, 330, 40, 420, 70, 500, 25, 600, 80, 690, 35, 790, 100, 880, 50, 1000, 75];
    for (let i = 0; i < ridge.length; i += 2) ctx.lineTo(ridge[i]! - cam.x * 3, HZ - ridge[i + 1]!);
    ctx.lineTo(1000, HZ);
    ctx.closePath();
    ctx.fill();
    if (!tile) {
        ctx.strokeStyle = "#b44dff";
        ctx.lineWidth = 2;
        ctx.stroke();
    }

    // Ground
    ctx.fillStyle = C.ground;
    ctx.fillRect(0, HZ, 1000, 1000 - HZ);
    // Road surface
    const rl = laneX(0) - LANE_W / 2;
    const rr = laneX(2) + LANE_W / 2;
    const nearZ = -CAM_BACK + NEAR;
    const farZ = 400;
    const a = proj(cam, rl, 0, nearZ);
    const b = proj(cam, rr, 0, nearZ);
    const c = proj(cam, rr, 0, farZ);
    const d = proj(cam, rl, 0, farZ);
    ctx.fillStyle = C.road;
    quad(ctx, a, b, c, d);
    ctx.fill();

    // Moving grid
    if (!tile) {
        ctx.strokeStyle = C.grid;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let gx = -40; gx <= 40; gx += 4) {
            if (gx > rl && gx < rr) continue;
            const p0 = proj(cam, gx, 0, nearZ);
            const p1 = proj(cam, gx, 0, farZ);
            ctx.moveTo(p0[0], p0[1]);
            ctx.lineTo(p1[0], p1[1]);
        }
        const step = 6;
        const off = v.d % step;
        for (let z = -off - step; z < 160; z += step) {
            if (z < nearZ) continue;
            const p0 = proj(cam, -60, 0, z);
            const p1 = proj(cam, 60, 0, z);
            ctx.moveTo(p0[0], p0[1]);
            ctx.lineTo(p1[0], p1[1]);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
    }
    // Lane lines (dashed, moving)
    ctx.fillStyle = C.lane;
    for (const lx of [rl, laneX(0) + LANE_W / 2, laneX(1) + LANE_W / 2, rr]) {
        const edge = lx === rl || lx === rr;
        if (edge) {
            const p0 = proj(cam, lx, 0, nearZ);
            const p1 = proj(cam, lx, 0, farZ);
            ctx.strokeStyle = C.lane;
            ctx.lineWidth = tile ? 4 : 5;
            if (!tile) {
                ctx.shadowColor = C.lane;
                ctx.shadowBlur = 12;
            }
            ctx.beginPath();
            ctx.moveTo(p0[0], p0[1]);
            ctx.lineTo(p1[0], p1[1]);
            ctx.stroke();
            ctx.shadowBlur = 0;
            continue;
        }
        const dash = 8;
        const off = v.d % dash;
        for (let z = -off - dash; z < 120; z += dash) {
            const z0 = Math.max(nearZ, z);
            const z1 = z + 3.5;
            if (z1 <= nearZ) continue;
            const p0 = proj(cam, lx - 0.06, 0, z0);
            const p1 = proj(cam, lx + 0.06, 0, z0);
            const p2 = proj(cam, lx + 0.06, 0, z1);
            const p3 = proj(cam, lx - 0.06, 0, z1);
            quad(ctx, p0, p1, p2, p3);
            ctx.fill();
        }
    }

    // Drawables. Painting by distance alone fails for long pods: a pod in a side lane would
    // cover nearer things in the middle lane. Lanes are separated by vertical planes, and
    // anything in a lane closer (sideways) to the camera is always in front of anything in a
    // lane farther out, so paint lane by lane from the camera outward, farthest lane first,
    // and within a lane from far to near. A pod sorts by its far end so whatever stands on its
    // roof or in front of it is painted after it.
    type D = { lane: number; z: number; near: number; f: () => void };
    const list: D[] = [];
    const o = v.o;
    for (let i = 0; i < o.length; i += 4) {
        const type = o[i]!;
        const lane = o[i + 1]!;
        const z0 = o[i + 2]! / 10;
        const len = o[i + 3]! / 10;
        if (type === POD || type === RAMP_POD) {
            const front = type === RAMP_POD ? z0 - RAMP_LEN : z0;
            list.push({ lane, z: z0 + len, near: Math.max(front, Math.min(0, z0 + len)), f: () => drawPod(ctx, cam, lane, z0, len, type === RAMP_POD, tile) });
        } else list.push({ lane, z: z0, near: z0, f: () => drawBar(ctx, cam, type, lane, z0, t, tile) });
    }
    const cs = v.c;
    for (let i = 0; i < cs.length; i += 3) {
        const l = cs[i]! / 100;
        const z = cs[i + 1]! / 10;
        const y = cs[i + 2]! / 10;
        list.push({ lane: Math.round(l), z, near: z, f: () => drawCoin(ctx, cam, l, z, y, t, tile) });
    }
    const ps = v.p;
    for (let i = 0; i < ps.length; i += 3) {
        const type = ps[i]!;
        const l = ps[i + 1]!;
        const z = ps[i + 2]! / 10;
        list.push({ lane: l, z, near: z, f: () => drawPow(ctx, cam, type, l, z, t, tile) });
    }
    // The body spans z -0.3..0.3; things at the player's feet ahead of z -0.4 come first.
    list.push({ lane: Math.round(v.lx), z: -0.4, near: -0.4, f: () => drawRunner(ctx, cam, v, t, tile, av) });
    const side = (lane: number) => Math.abs(laneX(lane) - cam.x);
    list.sort((p, q) => side(q.lane) - side(p.lane) || q.z - p.z);
    for (const it of list) if (it.near < VIEW_AHEAD + 5 && it.z > -CAM_BACK + NEAR) it.f();

    // Speed lines when fast
    if (!tile && v.sp > 20 && !crashed) {
        ctx.strokeStyle = "rgba(255,255,255,0.18)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
            const a = (i / 10) * Math.PI * 2 + 0.3;
            const ph = ((t / 6 + i * 53) % 200) / 200;
            const r0 = 380 + ph * 300;
            ctx.moveTo(500 + Math.cos(a) * r0, 520 + Math.sin(a) * r0);
            ctx.lineTo(500 + Math.cos(a) * (r0 + 60), 520 + Math.sin(a) * (r0 + 60));
        }
        ctx.stroke();
    }

    // HUD
    ctx.fillStyle = "rgba(8,0,24,0.55)";
    ctx.fillRect(0, 0, 1000, 92);
    text(ctx, `${Math.floor(v.d)}m`, 30, 48, 36, "#ffffff", "left", tile ? 0 : 8);
    drawCoinIcon(ctx, 330, 48, 18);
    text(ctx, String(v.co), 360, 48, 36, C.coin, "left", tile ? 0 : 8);
    text(ctx, String(v.s).padStart(6, "0"), 970, 48, 40, "#7ff9ff", "right", tile ? 0 : 12);
    let py = 120;
    if (v.mg > 0) {
        drawPowerBar(ctx, MAGNET, py, v.mg / SHIELD_MS, t);
        py += 50;
    }
    if (v.x2 > 0) drawPowerBar(ctx, DOUBLE, py, v.x2 / SHIELD_MS, t);

    if (crashed) {
        if (v.cr < 350) {
            ctx.fillStyle = `rgba(255,255,255,${(1 - v.cr / 350) * 0.85})`;
            ctx.fillRect(0, 0, 1000, 1000);
        }
        if (!v.ov) text(ctx, "CRASH!", 500, 470, 72, "#ff3d7f", "center", tile ? 0 : 24);
    }
    if (v.ov) {
        ctx.fillStyle = "rgba(0,0,0,0.65)";
        ctx.fillRect(0, 380, 1000, 240);
        text(ctx, "GAME OVER", 500, 460, 64, "#ff3d7f", "center", tile ? 0 : 20);
        text(ctx, `${Math.floor(v.d)}m  +  ${v.co} coins`, 500, 550, 30, "#ffffff");
    }
    if (!tile) scanlines(ctx, 0.08);
}

function drawPowerBar(ctx: CanvasRenderingContext2D, type: number, y: number, frac: number, t: number) {
    const blink = frac < 0.2 && Math.floor(t / 150) % 2 === 0;
    drawPowIcon(ctx, type, 50, y + 14, 18);
    ctx.fillStyle = "rgba(255,255,255,0.15)";
    ctx.fillRect(80, y + 4, 220, 20);
    ctx.fillStyle = blink ? "#ffffff" : type === MAGNET ? "#ff4d4d" : "#3dff8a";
    ctx.fillRect(80, y + 4, 220 * frac, 20);
}

function drawBar(ctx: CanvasRenderingContext2D, cam: Cam, type: number, lane: number, z: number, t: number, tile: boolean) {
    const x0 = laneX(lane) - LANE_W * 0.46;
    const x1 = laneX(lane) + LANE_W * 0.46;
    const isLow = type === LOW;
    const top = isLow ? 1.0 : 2.6;
    const barLo = isLow ? 0.5 : 1.15;
    const col = isLow ? C.low : C.high;
    // posts
    const pw = 0.12;
    for (const px of [x0, x1 - pw]) {
        const p0 = proj(cam, px, 0, z);
        const p1 = proj(cam, px + pw, top, z);
        ctx.fillStyle = tile ? col : "#d8d0ff";
        ctx.fillRect(p0[0], p1[1], p1[0] - p0[0], p0[1] - p1[1]);
    }
    const a = proj(cam, x0, top, z);
    const b = proj(cam, x1, barLo, z);
    const w = b[0] - a[0];
    const h = b[1] - a[1];
    if (!tile) {
        ctx.shadowColor = col;
        ctx.shadowBlur = 18;
    }
    ctx.fillStyle = col;
    ctx.fillRect(a[0], a[1], w, h);
    ctx.shadowBlur = 0;
    if (tile || w < 12) return;
    // stripes / chevrons
    ctx.fillStyle = "#1a0436";
    if (isLow) {
        const n = 6;
        for (let i = 0; i < n; i++) {
            const sx = a[0] + (i / n) * w;
            ctx.beginPath();
            ctx.moveTo(sx, a[1] + h);
            ctx.lineTo(sx + w / n / 2, a[1]);
            ctx.lineTo(sx + w / n, a[1]);
            ctx.lineTo(sx + w / n / 2, a[1] + h);
            ctx.fill();
        }
    } else {
        // downward chevrons = "duck!"
        const n = 3;
        const pulse = 0.6 + 0.4 * Math.sin(t / 120);
        ctx.fillStyle = `rgba(255,255,255,${pulse})`;
        for (let i = 0; i < n; i++) {
            const cx = a[0] + ((i + 0.5) / n) * w;
            const s = Math.min(h * 0.3, (w / n) * 0.3);
            ctx.beginPath();
            ctx.moveTo(cx - s, a[1] + h * 0.3);
            ctx.lineTo(cx, a[1] + h * 0.3 + s);
            ctx.lineTo(cx + s, a[1] + h * 0.3);
            ctx.lineTo(cx + s, a[1] + h * 0.3 + s * 0.5);
            ctx.lineTo(cx, a[1] + h * 0.3 + s * 1.5);
            ctx.lineTo(cx - s, a[1] + h * 0.3 + s * 0.5);
            ctx.closePath();
            ctx.fill();
        }
    }
}

function drawPod(ctx: CanvasRenderingContext2D, cam: Cam, lane: number, z0: number, len: number, ramp: boolean, tile: boolean) {
    const x0 = laneX(lane) - LANE_W * 0.44;
    const x1 = laneX(lane) + LANE_W * 0.44;
    const zn = Math.max(z0, -CAM_BACK + NEAR);
    const z1 = z0 + len;
    if (z1 <= zn) return;
    const H = POD_TOP;
    // visible side face (the one facing the road center / camera)
    const cx = laneX(lane);
    if (!tile) {
        const sideX = cx < cam.x ? x1 : x0;
        if (Math.abs(cx - cam.x) > 0.3) {
            ctx.fillStyle = "#1a0b3d";
            quad(ctx, proj(cam, sideX, 0, zn), proj(cam, sideX, 0, z1), proj(cam, sideX, H, z1), proj(cam, sideX, H, zn));
            ctx.fill();
            // window strip
            ctx.fillStyle = "rgba(41,231,255,0.35)";
            quad(ctx, proj(cam, sideX, 1.3, zn), proj(cam, sideX, 1.3, z1), proj(cam, sideX, 1.7, z1), proj(cam, sideX, 1.7, zn));
            ctx.fill();
        }
    }
    // roof
    if (cam.h > H) {
        ctx.fillStyle = C.podTop;
        quad(ctx, proj(cam, x0, H, zn), proj(cam, x1, H, zn), proj(cam, x1, H, z1), proj(cam, x0, H, z1));
        ctx.fill();
        if (!tile) {
            ctx.strokeStyle = C.podEdge;
            ctx.lineWidth = 2;
            ctx.stroke();
        }
    }
    // ramp
    if (ramp && z0 > -CAM_BACK + NEAR) {
        const zr = Math.max(z0 - RAMP_LEN, -CAM_BACK + NEAR);
        const hr = (H * (zr - (z0 - RAMP_LEN))) / RAMP_LEN;
        ctx.fillStyle = tile ? "#7a4dff" : "#5b34c9";
        quad(ctx, proj(cam, x0, hr, zr), proj(cam, x1, hr, zr), proj(cam, x1, H, z0), proj(cam, x0, H, z0));
        ctx.fill();
        if (!tile) {
            ctx.strokeStyle = C.lane;
            ctx.lineWidth = 2;
            ctx.beginPath();
            for (let k = 1; k < 5; k++) {
                const zz = z0 - RAMP_LEN + (k * RAMP_LEN) / 5;
                if (zz < zr) continue;
                const hh = (H * k) / 5;
                const p = proj(cam, x0 + 0.2, hh, zz);
                const q = proj(cam, x1 - 0.2, hh, zz);
                ctx.moveTo(p[0], p[1]);
                ctx.lineTo(q[0], q[1]);
            }
            ctx.stroke();
        }
        return; // front face hidden behind the ramp
    }
    // front face
    if (z0 > -CAM_BACK + NEAR) {
        const a = proj(cam, x0, H, z0);
        const b = proj(cam, x1, 0, z0);
        const w = b[0] - a[0];
        const h = b[1] - a[1];
        ctx.fillStyle = C.pod;
        ctx.fillRect(a[0], a[1], w, h);
        if (tile) {
            ctx.fillStyle = C.podEdge;
            ctx.fillRect(a[0], a[1], w, Math.max(2, h * 0.08));
            return;
        }
        ctx.strokeStyle = C.podEdge;
        ctx.lineWidth = Math.max(2, w * 0.025);
        ctx.shadowColor = C.podEdge;
        ctx.shadowBlur = 12;
        ctx.strokeRect(a[0], a[1], w, h);
        ctx.shadowBlur = 0;
        // windshield and lights
        ctx.fillStyle = "rgba(41,231,255,0.55)";
        ctx.fillRect(a[0] + w * 0.12, a[1] + h * 0.14, w * 0.76, h * 0.26);
        circle(ctx, a[0] + w * 0.2, a[1] + h * 0.72, w * 0.07, "#fff6a0");
        circle(ctx, a[0] + w * 0.8, a[1] + h * 0.72, w * 0.07, "#fff6a0");
        ctx.fillStyle = C.podEdge;
        ctx.fillRect(a[0] + w * 0.35, a[1] + h * 0.66, w * 0.3, h * 0.1);
    }
}

function drawCoin(ctx: CanvasRenderingContext2D, cam: Cam, l: number, z: number, y: number, t: number, tile: boolean) {
    const [x, yy, sc] = proj(cam, laneX(l), y, z);
    const r = 0.32 * sc;
    if (r < 1) return;
    if (tile) {
        ctx.fillStyle = C.coin;
        ctx.fillRect(x - r * 0.7, yy - r, r * 1.4, r * 2);
        return;
    }
    const w = Math.abs(Math.cos(t / 180 + z * 0.3)) * r + r * 0.15;
    ctx.fillStyle = "#c98a00";
    ctx.beginPath();
    ctx.ellipse(x, yy, w, r, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = C.coin;
    ctx.beginPath();
    ctx.ellipse(x, yy, w * 0.75, r * 0.78, 0, 0, Math.PI * 2);
    ctx.fill();
    if (w > r * 0.5) {
        ctx.fillStyle = "#fff6b0";
        ctx.fillRect(x - w * 0.12, yy - r * 0.45, w * 0.24, r * 0.9);
    }
}

function drawCoinIcon(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
    circle(ctx, x, y, r, "#c98a00");
    circle(ctx, x, y, r * 0.75, C.coin);
    ctx.fillStyle = "#fff6b0";
    ctx.fillRect(x - r * 0.12, y - r * 0.45, r * 0.24, r * 0.9);
}

function drawPowIcon(ctx: CanvasRenderingContext2D, type: number, x: number, y: number, r: number) {
    if (type === MAGNET) {
        ctx.strokeStyle = "#ff4d4d";
        ctx.lineWidth = r * 0.5;
        ctx.beginPath();
        ctx.arc(x, y - r * 0.1, r * 0.65, Math.PI, 0, true);
        ctx.stroke();
        ctx.fillStyle = "#e8e8ff";
        ctx.fillRect(x - r * 0.9, y - r * 0.75, r * 0.5, r * 0.4);
        ctx.fillRect(x + r * 0.4, y - r * 0.75, r * 0.5, r * 0.4);
    } else {
        ctx.fillStyle = "#3dff8a";
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
            const a = (i * Math.PI) / 3 + Math.PI / 6;
            ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
        }
        ctx.closePath();
        ctx.fill();
        text(ctx, "2x", x, y + 1, Math.max(8, r * 0.85), "#0b2a14");
    }
}

function drawPow(ctx: CanvasRenderingContext2D, cam: Cam, type: number, l: number, z: number, t: number, tile: boolean) {
    const bob = 0.15 * Math.sin(t / 200);
    const [x, y, sc] = proj(cam, laneX(l), 1.0 + bob, z);
    const r = 0.45 * sc;
    if (r < 2) return;
    if (!tile) {
        ctx.save();
        ctx.globalAlpha = 0.35 + 0.15 * Math.sin(t / 100);
        circle(ctx, x, y, r * 1.5, type === MAGNET ? "#ff4d4d" : "#3dff8a");
        ctx.restore();
    }
    drawPowIcon(ctx, type, x, y, r);
}

/** Original runner: round helmet with a glowing stripe, backpack, long scarf. Seen from behind. */
/**
 * The runner, seen from behind. With the player's badge, the suit is the badge color,
 * the torso (or the rolling ball) wears the badge pattern, the badge itself rides on
 * the backpack, and the trim (shoes, helmet stripe, scarf) is the pattern color.
 */
function drawRunner(ctx: CanvasRenderingContext2D, cam: Cam, v: RunnerView, t: number, tile: boolean, av?: Avatar) {
    const x = laneX(v.lx);
    const crashed = v.cr >= 0;
    // shadow on the ground beneath
    const sh = proj(cam, x, v.gy, 0);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.beginPath();
    ctx.ellipse(sh[0], sh[1], 0.5 * sh[2], 0.13 * sh[2], 0, 0, Math.PI * 2);
    ctx.fill();

    const [fx, fy, sc] = proj(cam, x, v.y, 0);
    const m = sc; // pixels per meter at the player
    const suit = av ? (AVATAR_COLORS[av.bg] ?? C.suit) : C.suit;
    const accent = av ? (av.pat ? avatarAccent(av) : "#ffffff") : C.accent;
    const scarf = av ? accent : C.scarf;
    // Patterned fill for the torso / ball (pattern cell quantized to limit cached sizes).
    const body = av && !tile ? avatarFill(ctx, av, Math.max(8, Math.round(m * 0.05) * 2)) : suit;
    ctx.save();
    ctx.translate(fx, fy);
    if (crashed) {
        const k = Math.min(1, v.cr / 700);
        ctx.translate(0, -k * 0.4 * m);
        ctx.rotate(k * 1.4);
        ctx.globalAlpha = Math.max(0.3, 1 - v.cr / 1600);
    }

    if (v.r > 0 && !crashed) {
        // rolling ball
        const rr = 0.42 * m;
        const ang = (v.d * 2.2) % (Math.PI * 2);
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.arc(0, -rr, rr, 0, Math.PI * 2);
        ctx.fill();
        if (!tile) {
            ctx.strokeStyle = accent;
            ctx.lineWidth = rr * 0.18;
            ctx.beginPath();
            ctx.arc(0, -rr, rr * 0.7, ang, ang + Math.PI * 1.1);
            ctx.stroke();
            ctx.fillStyle = scarf;
            ctx.fillRect(-rr * 0.15, -rr * 0.2, rr * 0.3, rr * 0.9 + Math.sin(t / 50) * rr * 0.2);
        }
        ctx.restore();
        return;
    }

    const air = v.y - v.gy > 0.05;
    const ph = v.d * 1.6; // run cycle from distance
    const swing = air ? 0 : Math.sin(ph);
    const lw = 0.16 * m;
    ctx.lineCap = "round";
    ctx.strokeStyle = suit;
    // legs
    ctx.lineWidth = lw;
    for (const sgn of [-1, 1]) {
        const lift = air ? 0.35 : Math.max(0, swing * sgn) * 0.35;
        ctx.beginPath();
        ctx.moveTo(sgn * 0.13 * m, -0.92 * m);
        ctx.lineTo(sgn * 0.16 * m, -(0.45 + lift * 0.6) * m);
        ctx.lineTo(sgn * 0.14 * m, -lift * m);
        ctx.stroke();
        // shoe
        ctx.fillStyle = tile || av ? accent : "#e8e8ff";
        ctx.fillRect(sgn * 0.14 * m - 0.09 * m, -lift * m - 0.06 * m, 0.18 * m, 0.1 * m);
    }
    // torso
    ctx.fillStyle = body;
    roundRect(ctx, -0.27 * m, -1.52 * m, 0.54 * m, 0.68 * m, 0.14 * m);
    ctx.fill();
    // arms
    ctx.lineWidth = lw * 0.85;
    for (const sgn of [-1, 1]) {
        const sw = air ? -0.5 : swing * -sgn * 0.3;
        ctx.beginPath();
        ctx.moveTo(sgn * 0.27 * m, -1.42 * m);
        ctx.lineTo(sgn * 0.4 * m, (-1.15 - sw * 0.4) * m);
        ctx.lineTo(sgn * 0.36 * m, (-0.92 - sw) * m);
        ctx.stroke();
    }
    if (!tile) {
        if (av) {
            // the player's badge on the back
            drawAvatar(ctx, av, 0, -1.25 * m, 0.17 * m);
        } else {
            // backpack with glowing core
            ctx.fillStyle = "#251a5a";
            roundRect(ctx, -0.18 * m, -1.46 * m, 0.36 * m, 0.4 * m, 0.07 * m);
            ctx.fill();
            ctx.shadowColor = C.accent;
            ctx.shadowBlur = 14;
            circle(ctx, 0, -1.26 * m, 0.07 * m, C.accent);
            ctx.shadowBlur = 0;
        }
        // scarf trailing toward the camera
        ctx.strokeStyle = scarf;
        ctx.lineWidth = 0.1 * m;
        ctx.beginPath();
        ctx.moveTo(0.05 * m, -1.55 * m);
        for (let i = 1; i <= 5; i++) {
            const k = i / 5;
            ctx.lineTo((0.05 + k * 0.35 + Math.sin(t / 70 + i) * 0.05) * m, (-1.55 + k * 0.25 + Math.sin(t / 60 + i * 1.3) * 0.06) * m);
        }
        ctx.stroke();
    }
    // helmet
    circle(ctx, 0, -1.72 * m, 0.22 * m, "#e8e6ff");
    ctx.fillStyle = av ? suit : C.accent;
    ctx.fillRect(-0.03 * m, -1.94 * m, 0.06 * m, 0.42 * m);
    if (!tile) {
        ctx.fillStyle = "rgba(0,0,0,0.18)";
        ctx.beginPath();
        ctx.arc(0, -1.72 * m, 0.22 * m, Math.PI * 0.1, Math.PI * 0.9);
        ctx.fill();
    }
    ctx.restore();

    if (crashed && !tile) {
        // little stars circling
        for (let i = 0; i < 5; i++) {
            const a = t / 200 + (i * Math.PI * 2) / 5;
            text(ctx, "*", fx + Math.cos(a) * 0.5 * m, fy - 2 * m + Math.sin(a) * 0.15 * m, 30, "#fff36b");
        }
    }
}
