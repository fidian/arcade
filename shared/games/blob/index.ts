// Blob arena: eat pellets to grow, swallow smaller blobs, avoid bigger ones and the
// spiky urchins that pop large blobs. Analog steering (stick / swipes / keys), tap or
// Space for a short speed burst that costs a little mass.
import { DIRS, FONT, clear, text } from "../../draw";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, badgeFill, rosterWithBadge, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";
import { SIZE } from "../../types";

// ---------------------------------------------------------------- tuning

const START_MASS = 20;
const PELLET_MASS = 1;
const EAT_RATIO = 1.2;
const PROTECT_MS = 2000;
const RESPAWN_MS = 1500;
const BOOST_MS = 350;
const BOOST_CD = 2500;
const BOOST_MUL = 2.3;
const POP_MASS = 150; // urchins pop blobs at least this heavy
const URCHIN_R = 42;
const STATIC_EVERY = 10; // ticks between pellet snapshots (2x/s)

export const radius = (m: number) => 4 + 5.6 * Math.sqrt(m);
export const speedOf = (m: number) => 330 * Math.pow(START_MASS / Math.max(m, START_MASS), 0.33);
/** World units visible across the square for a blob of this mass. */
const viewWidth = (m: number) => 720 + radius(m) * 5;

// Pellet colors (candy palette) and pellet coordinate packing alphabet.
const PELLET_COLORS = ["#ffe066", "#7cf0c5", "#ff8fb1", "#9fb7ff", "#ffb36b", "#c99bff"];
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

// ---------------------------------------------------------------- state

interface Blob {
    id: string;
    idx: number; // roster index
    x: number;
    y: number;
    vx: number;
    vy: number;
    m: number;
    maxM: number;
    kills: number;
    alive: boolean;
    out: boolean; // permanently out of a scored round
    gone: boolean; // left the game
    respawnAt: number;
    protect: number; // ms of spawn protection left
    heading: number;
    throttle: number;
    stickOn: boolean;
    boost: number; // ms of boost left
    cd: number; // boost cooldown ms
}

export interface BlobState {
    rng: Rng;
    demo: boolean;
    w: number;
    time: number;
    tick: number;
    started: number;
    blobs: Blob[];
    px: Float32Array; // pellet x
    py: Float32Array;
    buckets: number[][]; // spatial hash of pellets (BUCKET px cells)
    bw: number; // bucket grid width
    urchins: number[]; // x,y,...
    pelletsDirty: boolean;
    sver: number;
    sdata: BlobStatic;
    lastStatic: number;
    pops: [number, number, number, number][]; // x, y, roster idx, time
    fx: { p?: string; s: string }[];
}

export interface BlobStatic {
    w: number;
    p: [string, Badge][]; // roster: id, badge
    u: number[]; // urchins x,y
    e: string; // pellets, 4 base64 chars each
}

export interface BlobView {
    /** Blobs: flat [rosterIdx, x, y, mass, flags] (flags: 1 boost, 2 protected). */
    b: number[];
    /** Recent pops/eats: flat [x, y, rosterIdx, ageTicks]. */
    k: number[];
    d: number; // demo
    /** Preview only: with no viewer, follow the leader up close instead of showing the whole arena. */
    lead?: 1;
    static?: { ver: number; data: BlobStatic };
    staticData?: BlobStatic;
}

const BUCKET = 125;

// ---------------------------------------------------------------- helpers

function bucketOf(s: BlobState, x: number, y: number) {
    const bx = Math.min(s.bw - 1, Math.max(0, Math.floor(x / BUCKET)));
    const by = Math.min(s.bw - 1, Math.max(0, Math.floor(y / BUCKET)));
    return by * s.bw + bx;
}

function placePellet(s: BlobState, i: number, x: number, y: number, first = false) {
    if (!first) {
        const b = s.buckets[bucketOf(s, s.px[i]!, s.py[i]!)]!;
        const k = b.indexOf(i);
        if (k >= 0) b.splice(k, 1);
    }
    s.px[i] = Math.max(10, Math.min(s.w - 10, x));
    s.py[i] = Math.max(10, Math.min(s.w - 10, y));
    s.buckets[bucketOf(s, s.px[i]!, s.py[i]!)]!.push(i);
    s.pelletsDirty = true;
}

function randomPellet(s: BlobState, i: number, first = false) {
    placePellet(s, i, s.rng.range(10, s.w - 10), s.rng.range(10, s.w - 10), first);
}

function encodePellets(s: BlobState): string {
    let out = "";
    for (let i = 0; i < s.px.length; i++) {
        const x = Math.round(s.px[i]!) & 4095;
        const y = Math.round(s.py[i]!) & 4095;
        out += B64[x >> 6]! + B64[x & 63]! + B64[y >> 6]! + B64[y & 63]!;
    }
    return out;
}

const B64INV: Record<string, number> = {};
for (let i = 0; i < B64.length; i++) B64INV[B64[i]!] = i;

// Single-entry memo: decoding is pure, so caching by the string is safe.
let memoStr = "";
let memoArr: Int16Array = new Int16Array(0);
export function decodePellets(e: string): Int16Array {
    if (e === memoStr) return memoArr;
    const n = Math.floor(e.length / 4);
    const a = new Int16Array(n * 2);
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        a[i * 2] = (B64INV[e[o]!]! << 6) | B64INV[e[o + 1]!]!;
        a[i * 2 + 1] = (B64INV[e[o + 2]!]! << 6) | B64INV[e[o + 3]!]!;
    }
    memoStr = e;
    memoArr = a;
    return a;
}

function rebuildStatic(s: BlobState) {
    s.sver++;
    s.lastStatic = s.tick;
    s.pelletsDirty = false;
    s.sdata = { ...s.sdata, u: s.urchins.map(Math.round), e: encodePellets(s) };
}

function spawn(s: BlobState, b: Blob) {
    // Pick the candidate spot farthest from every other living blob.
    let best = { x: s.w / 2, y: s.w / 2, d: -1 };
    for (let t = 0; t < 12; t++) {
        const x = s.rng.range(80, s.w - 80);
        const y = s.rng.range(80, s.w - 80);
        let d = Infinity;
        for (const o of s.blobs) {
            if (o === b || !o.alive) continue;
            d = Math.min(d, Math.hypot(o.x - x, o.y - y) - radius(o.m));
        }
        for (let u = 0; u < s.urchins.length; u += 2) d = Math.min(d, Math.hypot(s.urchins[u]! - x, s.urchins[u + 1]! - y));
        if (d > best.d) best = { x, y, d };
    }
    b.x = best.x;
    b.y = best.y;
    b.vx = b.vy = 0;
    b.m = START_MASS;
    b.alive = true;
    b.protect = PROTECT_MS;
    b.boost = 0;
    b.cd = 0;
    b.heading = Math.atan2(s.w / 2 - b.y, s.w / 2 - b.x);
    b.throttle = 0;
    b.maxM = Math.max(b.maxM, b.m);
}

function newBlob(s: BlobState, p: ArenaPlayer): Blob {
    const b: Blob = {
        id: p.id,
        idx: s.sdata.p.length,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        m: START_MASS,
        maxM: START_MASS,
        kills: 0,
        alive: false,
        out: false,
        gone: false,
        respawnAt: 0,
        protect: 0,
        heading: 0,
        throttle: 0,
        stickOn: false,
        boost: 0,
        cd: 0,
    };
    s.sdata = { ...s.sdata, p: [...s.sdata.p, [p.id, toBadge(p.av)]] };
    s.blobs.push(b);
    spawn(s, b);
    return b;
}

function kill(s: BlobState, victim: Blob, x: number, y: number) {
    victim.alive = false;
    victim.vx = victim.vy = 0;
    if (s.demo) victim.respawnAt = s.time + RESPAWN_MS;
    else victim.out = true;
    s.pops.push([Math.round(x), Math.round(y), victim.idx, s.tick]);
    s.fx.push({ p: victim.id, s: "eaten" });
}

const sounds: SoundTable = {
    pellet: [{ f: 880, to: 1320, d: 0.04, w: "triangle", v: 0.08 }],
    gulp: [
        { f: 180, to: 520, d: 0.12, w: "triangle", v: 0.35 },
        { f: 660, to: 990, d: 0.1, w: "square", v: 0.15, at: 0.1 },
    ],
    eaten: [{ f: 500, to: 60, d: 0.7, w: "sawtooth", v: 0.25 }],
    pop: [
        { f: 1500, to: 200, d: 0.25, noise: true, v: 0.4 },
        { f: 300, to: 90, d: 0.3, w: "square", v: 0.2 },
    ],
    boost: [{ f: 200, to: 700, d: 0.12, w: "sawtooth", v: 0.12 }],
    spawn: [
        { f: 440, d: 0.06, w: "triangle" },
        { f: 660, d: 0.1, w: "triangle", at: 0.06 },
    ],
};

// ---------------------------------------------------------------- game

export const blob: ArenaGame<BlobState, BlobView> = {
    id: "blob",
    label: "Blob arena",
    kind: "arena",
    timeLimitSec: 180,
    help: "Drag / swipe / arrows to steer · tap / Space = speed burst · eat smaller blobs, dodge bigger ones",
    sounds,

    init(seed, players, demo) {
        const rng = new Rng(seed);
        const n = Math.max(1, players.length);
        const w = Math.round(1800 + 220 * Math.sqrt(n));
        const bw = Math.ceil(w / BUCKET);
        const count = Math.round((w * w) / 11000);
        const s: BlobState = {
            rng,
            demo,
            w,
            time: 0,
            tick: 0,
            started: players.length,
            blobs: [],
            px: new Float32Array(count),
            py: new Float32Array(count),
            buckets: Array.from({ length: bw * bw }, () => []),
            bw,
            urchins: [],
            pelletsDirty: true,
            sver: 0,
            sdata: { w, p: [], u: [], e: "" },
            lastStatic: -999,
            pops: [],
            fx: [],
        };
        for (let i = 0; i < count; i++) randomPellet(s, i, true);
        const nu = 3 + Math.floor(n / 4);
        for (let i = 0; i < nu; i++) s.urchins.push(rng.range(200, w - 200), rng.range(200, w - 200));
        for (const p of players) newBlob(s, p);
        rebuildStatic(s);
        return s;
    },

    join(s, p) {
        const old = s.blobs.find((b) => b.id === p.id);
        if (old) {
            old.gone = false;
            const roster = rosterWithBadge(s.sdata.p, old.idx, p.av);
            if (roster) {
                s.sdata = { ...s.sdata, p: roster };
                rebuildStatic(s);
            }
            if (!old.alive) spawn(s, old);
            return;
        }
        newBlob(s, p);
        rebuildStatic(s);
    },

    leave(s, id) {
        const b = s.blobs.find((x) => x.id === id);
        if (!b) return;
        b.gone = true;
        b.alive = false;
        b.out = true;
    },

    input(s, id, ev: Input) {
        const b = s.blobs.find((x) => x.id === id);
        if (!b || b.gone) return;
        switch (ev.k) {
            case "stick":
                if (ev.m > 0.05) {
                    b.heading = ev.a;
                    b.throttle = Math.max(0.3, Math.min(1, ev.m));
                    b.stickOn = true;
                } else {
                    // Released: keep cruising in the same direction.
                    b.stickOn = false;
                    b.throttle = 1;
                }
                break;
            case "dir":
                // Swipes also emit joystick events; let the analog stick win while held.
                if (ev.src === "swipe" && b.stickOn) break;
                b.heading = Math.atan2(DIRS[ev.d][1], DIRS[ev.d][0]);
                b.throttle = 1;
                break;
            case "act":
                if (!b.alive || b.cd > 0) break;
                b.boost = BOOST_MS;
                b.cd = BOOST_CD;
                if (b.m >= 30) b.m -= Math.max(1, b.m * 0.05);
                if (b.throttle < 0.3) b.throttle = 1;
                s.fx.push({ p: b.id, s: "boost" });
                break;
        }
    },

    step(s, dt) {
        s.time += dt;
        s.tick++;
        const sec = dt / 1000;
        const w = s.w;

        for (const b of s.blobs) {
            if (b.gone) continue;
            if (!b.alive) {
                if (s.demo && s.time >= b.respawnAt) {
                    spawn(s, b);
                    s.fx.push({ p: b.id, s: "spawn" });
                }
                continue;
            }
            b.protect = Math.max(0, b.protect - dt);
            b.cd = Math.max(0, b.cd - dt);
            b.boost = Math.max(0, b.boost - dt);
            const sp = speedOf(b.m) * b.throttle * (b.boost > 0 ? BOOST_MUL : 1);
            const tx = Math.cos(b.heading) * sp;
            const ty = Math.sin(b.heading) * sp;
            const k = Math.min(1, sec * (b.boost > 0 ? 14 : 6));
            b.vx += (tx - b.vx) * k;
            b.vy += (ty - b.vy) * k;
            b.x += b.vx * sec;
            b.y += b.vy * sec;
            const r = radius(b.m);
            const lim = Math.min(r * 0.5, 60);
            if (b.x < lim) (b.x = lim), (b.vx = 0);
            if (b.y < lim) (b.y = lim), (b.vy = 0);
            if (b.x > w - lim) (b.x = w - lim), (b.vx = 0);
            if (b.y > w - lim) (b.y = w - lim), (b.vy = 0);
            // Slow decay for big blobs keeps the leader catchable.
            if (b.m > 120) b.m -= (b.m - 120) * 0.005 * sec;

            // Pellets
            const reach = r + 4;
            const x0 = Math.max(0, Math.floor((b.x - reach) / BUCKET));
            const x1 = Math.min(s.bw - 1, Math.floor((b.x + reach) / BUCKET));
            const y0 = Math.max(0, Math.floor((b.y - reach) / BUCKET));
            const y1 = Math.min(s.bw - 1, Math.floor((b.y + reach) / BUCKET));
            let ate = 0;
            for (let by = y0; by <= y1; by++) {
                for (let bx = x0; bx <= x1; bx++) {
                    const list = s.buckets[by * s.bw + bx]!;
                    for (let j = list.length - 1; j >= 0; j--) {
                        const i = list[j]!;
                        const dx = s.px[i]! - b.x;
                        const dy = s.py[i]! - b.y;
                        if (dx * dx + dy * dy < reach * reach) {
                            ate++;
                            randomPellet(s, i);
                        }
                    }
                }
            }
            if (ate) {
                b.m += ate * PELLET_MASS;
                s.fx.push({ p: b.id, s: "pellet" });
            }

            // Urchins pop big blobs into a spray of pellets.
            if (b.m >= POP_MASS) {
                for (let u = 0; u < s.urchins.length; u += 2) {
                    const ux = s.urchins[u]!;
                    const uy = s.urchins[u + 1]!;
                    if (Math.hypot(ux - b.x, uy - b.y) < r - URCHIN_R * 0.4) {
                        const lost = b.m * 0.45;
                        b.m -= lost;
                        const spray = Math.min(40, Math.round(lost / 3));
                        for (let q = 0; q < spray; q++) {
                            const i = s.rng.int(s.px.length);
                            const a = s.rng.range(0, Math.PI * 2);
                            const d = s.rng.range(r * 0.6, r * 2.2);
                            placePellet(s, i, b.x + Math.cos(a) * d, b.y + Math.sin(a) * d);
                        }
                        // Recoil away from the urchin, urchin hops elsewhere.
                        const ang = Math.atan2(b.y - uy, b.x - ux);
                        b.vx = Math.cos(ang) * 600;
                        b.vy = Math.sin(ang) * 600;
                        s.urchins[u] = s.rng.range(200, w - 200);
                        s.urchins[u + 1] = s.rng.range(200, w - 200);
                        s.pelletsDirty = true;
                        s.pops.push([Math.round(ux), Math.round(uy), -1, s.tick]);
                        s.fx.push({ s: "pop" });
                        break;
                    }
                }
            }
            b.maxM = Math.max(b.maxM, b.m);
        }

        // Blob eats blob: bigger first.
        const live = s.blobs.filter((b) => b.alive).sort((a, b) => b.m - a.m);
        for (let i = 0; i < live.length; i++) {
            const a = live[i]!;
            if (!a.alive) continue;
            for (let j = i + 1; j < live.length; j++) {
                const v = live[j]!;
                if (!v.alive || v.protect > 0 || a.m < v.m * EAT_RATIO) continue;
                const ra = radius(a.m);
                const rv = radius(v.m);
                if (Math.hypot(a.x - v.x, a.y - v.y) < ra - rv * 0.3) {
                    a.m += v.m;
                    a.kills++;
                    a.maxM = Math.max(a.maxM, a.m);
                    kill(s, v, v.x, v.y);
                    s.fx.push({ p: a.id, s: "gulp" });
                }
            }
        }

        s.pops = s.pops.filter((p) => s.tick - p[3] < 12);
        if (s.pelletsDirty && s.tick - s.lastStatic >= STATIC_EVERY) rebuildStatic(s);
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        // Collapse duplicate per-player pellet blips.
        const seen = new Set<string>();
        return f.filter((x) => {
            const k = `${x.p}:${x.s}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        });
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const b of s.blobs) out[b.id] = Math.floor(b.maxM) + b.kills * 30;
        return out;
    },

    alive(s, id) {
        const b = s.blobs.find((x) => x.id === id);
        return !!b && !b.out && !b.gone;
    },

    over(s) {
        if (s.demo) return false;
        const n = s.blobs.filter((b) => !b.out && !b.gone).length;
        return n === 0 || (s.started >= 2 && n <= 1);
    },

    view(s) {
        const b: number[] = [];
        for (const x of s.blobs) {
            if (!x.alive) continue;
            b.push(x.idx, Math.round(x.x), Math.round(x.y), Math.round(x.m), (x.boost > 0 ? 1 : 0) | (x.protect > 0 ? 2 : 0));
        }
        const k: number[] = [];
        for (const p of s.pops) k.push(p[0], p[1], p[2], s.tick - p[3]);
        return { b, k, d: s.demo ? 1 : 0, static: { ver: s.sver, data: s.sdata } };
    },

    preview() {
        const rng = new Rng(7);
        const w = 2400;
        let e = "";
        for (let i = 0; i < 520; i++) {
            const x = Math.floor(rng.range(10, w - 10));
            const y = Math.floor(rng.range(10, w - 10));
            e += B64[x >> 6]! + B64[x & 63]! + B64[y >> 6]! + B64[y & 63]!;
        }
        const sd: BlobStatic = {
            w,
            p: [
                ["a", [9, 10, 2]],
                ["b", [5, 6, 1]],
                ["c", [2, 1, 7]],
                ["d", [3, 11, 3]],
                ["e", [7, 8, 4]],
                ["f", [1, 2, 6]],
            ],
            u: [1330, 1100, 900, 1500],
            e,
        };
        return {
            b: [0, 1200, 1200, 160, 0, 1, 1420, 1310, 60, 1, 2, 980, 1050, 34, 0, 3, 1150, 1460, 22, 0, 4, 1560, 980, 95, 0, 5, 860, 1320, 28, 2],
            k: [],
            d: 0,
            lead: 1,
            staticData: sd,
        };
    },

    render(ctx, v, { t, me, tile }) {
        const sd = v.staticData;
        clear(ctx, "#0b0f1e");
        if (!sd) return;
        const w = sd.w;
        const blobs: { i: number; x: number; y: number; m: number; f: number; r: number }[] = [];
        for (let o = 0; o + 4 < v.b.length + 1; o += 5) {
            const m = v.b[o + 3]!;
            blobs.push({ i: v.b[o]!, x: v.b[o + 1]!, y: v.b[o + 2]!, m, f: v.b[o + 4]!, r: radius(m) });
        }
        blobs.sort((a, b) => a.m - b.m);
        const mine = me ? blobs.find((b) => sd.p[b.i]?.[0] === me) : undefined;
        // Camera: on me; a player who is out follows the leader, and so does the picker preview.
        // With no viewer (the host's shared screen) show the whole arena.
        const whole = !me && !v.lead;
        const focus = whole ? undefined : (mine ?? blobs[blobs.length - 1]);
        const cx = focus ? focus.x : w / 2;
        const cy = focus ? focus.y : w / 2;
        const vw = mine ? viewWidth(mine.m) : focus ? viewWidth(focus.m) * 1.25 : w * 1.02;
        const sc = SIZE / vw;
        const X = (x: number) => (x - cx) * sc + SIZE / 2;
        const Y = (y: number) => (y - cy) * sc + SIZE / 2;
        const left = cx - vw / 2;
        const top = cy - vw / 2;

        // Arena floor + grid
        ctx.fillStyle = "#121a33";
        ctx.fillRect(X(0), Y(0), w * sc, w * sc);
        const step = 100;
        ctx.strokeStyle = tile ? "rgba(140,170,255,0.10)" : "rgba(140,170,255,0.09)";
        ctx.lineWidth = tile ? 2 : 1.5;
        ctx.beginPath();
        for (let gx = Math.max(0, Math.ceil(left / step) * step); gx <= Math.min(w, left + vw); gx += step) {
            ctx.moveTo(X(gx), Math.max(0, Y(0)));
            ctx.lineTo(X(gx), Math.min(SIZE, Y(w)));
        }
        for (let gy = Math.max(0, Math.ceil(top / step) * step); gy <= Math.min(w, top + vw); gy += step) {
            ctx.moveTo(Math.max(0, X(0)), Y(gy));
            ctx.lineTo(Math.min(SIZE, X(w)), Y(gy));
        }
        ctx.stroke();
        ctx.strokeStyle = "#ff5e7a";
        ctx.lineWidth = 6;
        ctx.strokeRect(X(0), Y(0), w * sc, w * sc);

        // Pellets (only those in view), batched by color.
        const pe = decodePellets(sd.e);
        const pr = Math.max(tile ? 5 : 3, 7 * sc);
        for (let c = 0; c < PELLET_COLORS.length; c++) {
            ctx.fillStyle = PELLET_COLORS[c]!;
            ctx.beginPath();
            for (let i = c; i < pe.length / 2; i += PELLET_COLORS.length) {
                const px = pe[i * 2]!;
                const py = pe[i * 2 + 1]!;
                if (px < left - 10 || px > left + vw + 10 || py < top - 10 || py > top + vw + 10) continue;
                const sx = X(px);
                const sy = Y(py);
                if (tile) ctx.rect(sx - pr, sy - pr, pr * 2, pr * 2);
                else {
                    ctx.moveTo(sx + pr, sy);
                    ctx.arc(sx, sy, pr, 0, Math.PI * 2);
                }
            }
            ctx.fill();
        }

        const drawUrchin = (ux: number, uy: number) => {
            if (ux < left - 80 || ux > left + vw + 80 || uy < top - 80 || uy > top + vw + 80) return;
            const sx = X(ux);
            const sy = Y(uy);
            const R = URCHIN_R * sc;
            const spikes = tile ? 10 : 18;
            const rot = tile ? 0 : t / 1500;
            ctx.beginPath();
            for (let i = 0; i <= spikes * 2; i++) {
                const a = rot + (i / (spikes * 2)) * Math.PI * 2;
                const rr = i % 2 ? R * 0.72 : R * 1.12;
                const px = sx + Math.cos(a) * rr;
                const py = sy + Math.sin(a) * rr;
                if (i) ctx.lineTo(px, py);
                else ctx.moveTo(px, py);
            }
            ctx.closePath();
            ctx.fillStyle = "rgba(57,255,160,0.55)";
            ctx.fill();
            ctx.strokeStyle = "#39ffa0";
            ctx.lineWidth = Math.max(2, 4 * sc);
            ctx.stroke();
        };

        const drawBlob = (b: (typeof blobs)[number]) => {
            const sx = X(b.x);
            const sy = Y(b.y);
            const R = b.r * sc;
            if (sx + R < 0 || sx - R > SIZE || sy + R < 0 || sy - R > SIZE) return;
            const badge = sd.p[b.i]?.[1];
            const blink = b.f & 2 && Math.floor(t / 120) % 2 === 0;
            ctx.globalAlpha = blink ? 0.45 : 1;
            ctx.beginPath();
            if (tile || R < 12) ctx.arc(sx, sy, R, 0, Math.PI * 2);
            else {
                const n = 28;
                const amp = Math.min(R * 0.025, 4) + (b.f & 1 ? 2.5 : 0);
                for (let i = 0; i <= n; i++) {
                    const a = (i / n) * Math.PI * 2;
                    const rr = R + Math.sin(a * 6 + t / 170 + b.i * 1.7) * amp + Math.sin(a * 4 - t / 240) * amp * 0.5;
                    const px = sx + Math.cos(a) * rr;
                    const py = sy + Math.sin(a) * rr;
                    if (i) ctx.lineTo(px, py);
                    else ctx.moveTo(px, py);
                }
                ctx.closePath();
            }
            // Badge pattern in world units, anchored on the blob so it moves (and zooms) with it.
            ctx.fillStyle = tile || R < 12 ? badgeColor(badge) : badgeFill(ctx, badge, Math.max(8, 26 * sc), sx, sy);
            ctx.fill();
            ctx.lineWidth = Math.max(2, Math.min(R * 0.1, 10));
            ctx.strokeStyle = badgeAccent(badge);
            ctx.stroke();
            if (!tile && R > 10) {
                // Glossy highlight
                ctx.beginPath();
                ctx.arc(sx - R * 0.35, sy - R * 0.38, R * 0.22, 0, Math.PI * 2);
                ctx.fillStyle = "rgba(255,255,255,0.35)";
                ctx.fill();
            }
            if (b.f & 1) {
                ctx.strokeStyle = "rgba(255,255,255,0.7)";
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(sx, sy, R + 8, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
            if (b === mine) {
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = tile ? 8 : 4 + Math.sin(t / 150) * 1.5;
                ctx.beginPath();
                ctx.arc(sx, sy, R + (tile ? 6 : 5), 0, Math.PI * 2);
                ctx.stroke();
            }
            if (!tile && (R > 40 || (b === mine && R > 16))) {
                const fs = Math.max(14, Math.min(40, R * 0.38));
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.lineWidth = 5;
                ctx.strokeStyle = "rgba(0,0,0,0.7)";
                ctx.fillStyle = "#ffffff";
                if (b === mine) {
                    ctx.font = `bold ${Math.round(fs)}px ${FONT}`;
                    ctx.strokeText("YOU", sx, sy);
                    ctx.fillText("YOU", sx, sy);
                }
                if (R > 40) {
                    const my = b === mine ? sy + fs : sy;
                    ctx.font = `bold ${Math.round(fs * 0.6)}px ${FONT}`;
                    ctx.strokeText(String(b.m), sx, my);
                    ctx.fillText(String(b.m), sx, my);
                }
            }
        };

        // Small blobs hide under urchins; poppable blobs draw over them.
        let urchinsDrawn = false;
        for (const b of blobs) {
            if (!urchinsDrawn && b.m >= POP_MASS) {
                for (let u = 0; u < sd.u.length; u += 2) drawUrchin(sd.u[u]!, sd.u[u + 1]!);
                urchinsDrawn = true;
            }
            drawBlob(b);
        }
        if (!urchinsDrawn) for (let u = 0; u < sd.u.length; u += 2) drawUrchin(sd.u[u]!, sd.u[u + 1]!);

        // Pop / gulp rings
        for (let o = 0; o + 3 < v.k.length; o += 4) {
            const age = v.k[o + 3]! / 12;
            const col = v.k[o + 2]! >= 0 ? badgeColor(sd.p[v.k[o + 2]!]?.[1]) : "#39ffa0";
            ctx.globalAlpha = Math.max(0, 1 - age);
            ctx.strokeStyle = col;
            ctx.lineWidth = tile ? 6 : 5;
            ctx.beginPath();
            ctx.arc(X(v.k[o]!), Y(v.k[o + 1]!), (20 + age * 140) * sc + 10, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;

        if (tile) {
            if (me && !mine) {
                ctx.fillStyle = "rgba(0,0,0,0.55)";
                ctx.fillRect(0, 400, SIZE, 200);
                text(ctx, v.d ? "RESPAWN" : "EATEN", 500, 500, 90, "#ff5e7a");
            } else if (mine) text(ctx, String(mine.m), 500, 80, 90, "#ffffff");
            return;
        }

        // Leaderboard (top 5 by mass)
        const top5 = [...blobs].sort((a, b) => b.m - a.m).slice(0, 5);
        ctx.fillStyle = "rgba(5,8,20,0.6)";
        ctx.fillRect(690, 14, 296, 40 + top5.length * 34);
        text(ctx, "BIGGEST", 838, 36, 20, "#9fb7ff");
        top5.forEach((b, i) => {
            const col = b === mine ? "#ffe066" : "#ffffff";
            const y = 70 + i * 34;
            text(ctx, `${i + 1}.`, 702, y, 17, col, "left");
            drawAvatar(ctx, badgeAv(sd.p[b.i]?.[1]), 748, y, 13);
            if (b === mine) text(ctx, "YOU", 770, y, 17, col, "left");
            text(ctx, String(b.m), 976, y, 17, col, "right");
        });

        // Minimap
        const mm = 170;
        const mx = SIZE - mm - 16;
        const my = SIZE - mm - 16;
        ctx.fillStyle = "rgba(5,8,20,0.7)";
        ctx.fillRect(mx, my, mm, mm);
        ctx.strokeStyle = "rgba(159,183,255,0.6)";
        ctx.lineWidth = 2;
        ctx.strokeRect(mx, my, mm, mm);
        const ms = mm / w;
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.strokeRect(mx + Math.max(0, left) * ms, my + Math.max(0, top) * ms, Math.min(vw, w) * ms, Math.min(vw, w) * ms);
        for (let u = 0; u < sd.u.length; u += 2) {
            ctx.fillStyle = "#39ffa0";
            ctx.fillRect(mx + sd.u[u]! * ms - 2, my + sd.u[u + 1]! * ms - 2, 4, 4);
        }
        for (const b of blobs) {
            const rr = Math.max(2.5, b.r * ms);
            ctx.beginPath();
            ctx.arc(mx + b.x * ms, my + b.y * ms, b === mine ? rr + 2 : rr, 0, Math.PI * 2);
            ctx.fillStyle = b === mine ? "#ffffff" : badgeColor(sd.p[b.i]?.[1]);
            ctx.fill();
        }

        if (me && !mine && sd.p.length) {
            ctx.fillStyle = "rgba(0,0,0,0.5)";
            ctx.fillRect(0, 430, SIZE, 140);
            text(ctx, v.d ? "GULP! RESPAWNING..." : "YOU WERE EATEN", 500, 500, 44, "#ff5e7a", "center", 16);
        }
    },
};
