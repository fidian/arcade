// Light trails: riders race across a grid leaving solid walls behind them. Hit a
// wall, a trail, or the edge and you are out for the heat. A round is a series of
// heats; outlasting other riders scores points.
import { DIRS, FONT, OPPOSITE, angleToDir, clear, scanlines, text } from "../../draw";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, rosterWithBadge, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Dir, Input, SoundTable } from "../../types";
import { SIZE } from "../../types";

// ---------------------------------------------------------------- tuning

const READY_MS = 1500;
const BOARD_MS = 2000;
const HEAT_MS = 35000;
const STATIC_EVERY = 20; // ticks between committed-trail snapshots
const DIR_LIST: Dir[] = ["up", "right", "down", "left"];

/** Move interval: 100ms (10 cells/s), speeding up to 65ms late in a heat. */
export function moveInterval(heatMs: number) {
    if (heatMs < 10000) return 100;
    return Math.max(65, 100 - ((heatMs - 10000) / 20000) * 35);
}

// Point packing: one char per coordinate (grid is at most 90 wide).
const ALPHA = (() => {
    let a = "";
    for (let c = 35; c <= 126; c++) if (c !== 92) a += String.fromCharCode(c);
    return a;
})();
const AINV: Record<string, number> = {};
for (let i = 0; i < ALPHA.length; i++) AINV[ALPHA[i]!] = i;
const enc = (x: number, y: number) => ALPHA[x]! + ALPHA[y]!;

export function decodePts(s: string): number[] {
    const out: number[] = [];
    for (let i = 0; i + 1 < s.length; i += 2) out.push(AINV[s[i]!]!, AINV[s[i + 1]!]!);
    return out;
}

export function gridSize(n: number) {
    return n <= 4 ? 60 : n <= 12 ? 76 : 90;
}

// ---------------------------------------------------------------- state

interface Rider {
    id: string;
    idx: number;
    x: number;
    y: number;
    dir: Dir;
    queue: Dir[];
    inHeat: boolean;
    alive: boolean;
    crashT: number; // heat time of crash
    pts: number[]; // committed corner points (x,y,...) incl. start
    cut: number; // number of points (pairs) already in static
    score: number;
    gain: number; // points this heat
    gone: boolean;
    keyMode: boolean;
}

export interface TrailsState {
    rng: Rng;
    demo: boolean;
    g: number;
    riders: Rider[];
    occ: Int16Array;
    phase: 0 | 1 | 2; // ready, racing, scoreboard
    phaseT: number;
    heatT: number;
    heat: number;
    acc: number;
    started: number; // riders in this heat
    crashed: number; // crashed so far this heat
    tick: number;
    sver: number;
    sdata: TrailsStatic;
    staticDirty: boolean;
    lastStatic: number;
    winner: number; // roster idx of last heat's winner, -1 none
    fx: { p?: string; s: string }[];
}

export interface TrailsStatic {
    g: number;
    p: [string, Badge][]; // id, badge
    t: string[]; // committed trail points per rider
}

export interface TrailsView {
    ph: number; // phase
    pt: number; // ms left in this phase (ready/board) or heat time (race)
    h: number; // heat number
    t: string[]; // trail suffix per rider (points after static cut + head)
    k: string; // per rider: '-' not racing, 'A' alive, '0'-'9' crashed (age in 100ms)
    d: string; // per rider facing: 0 up 1 right 2 down 3 left
    s: number[]; // total score per rider
    gn?: number[]; // heat gain per rider (scoreboard phase only)
    w: number; // last heat winner idx, -1 none
    dm: number;
    static?: { ver: number; data: TrailsStatic };
    staticData?: TrailsStatic;
}

// ---------------------------------------------------------------- logic

function startHeat(s: TrailsState) {
    s.heat++;
    s.phase = 0;
    s.phaseT = READY_MS;
    s.heatT = 0;
    s.acc = 0;
    s.crashed = 0;
    s.occ.fill(0);
    const riders = s.riders.filter((r) => !r.gone);
    s.started = riders.length;
    const g = s.g;
    for (const r of s.riders) {
        r.inHeat = false;
        r.alive = false;
        r.pts = [];
        r.cut = 0;
        r.gain = 0;
        r.queue = [];
    }
    // Riders start on the four sides of a square ring, facing inward. Opposite sides
    // use offset slots so nobody starts nose-to-nose; corners are left empty so
    // perpendicular paths don't cross in the first second.
    const order = s.rng.shuffle([...riders]);
    const side0 = s.rng.int(4);
    const inset = Math.round(g * 0.1);
    const perSide = [0, 0, 0, 0];
    order.forEach((_, k) => perSide[(side0 + k) % 4]!++);
    const used = [0, 0, 0, 0];
    order.forEach((r, k) => {
        const side = (side0 + k) % 4; // 0 top, 1 right, 2 bottom, 3 left
        const n = perSide[side]!;
        const slot = used[side]!++;
        const off = side < 2 ? 0.3 : 0.7;
        const along = Math.round(g * 0.25 + ((slot + off) / n) * g * 0.5);
        let x: number;
        let y: number;
        if (side === 0) (x = along), (y = inset), (r.dir = "down");
        else if (side === 1) (x = g - 1 - inset), (y = along), (r.dir = "left");
        else if (side === 2) (x = along), (y = g - 1 - inset), (r.dir = "up");
        else (x = inset), (y = along), (r.dir = "right");
        while (s.occ[y * g + x]) x = (x + 1) % g; // never share a start cell
        r.x = x;
        r.y = y;
        r.inHeat = true;
        r.alive = true;
        r.pts = [x, y];
        r.crashT = 0;
        s.occ[y * g + x] = r.idx + 1;
    });
    s.staticDirty = true;
    rebuildStatic(s);
}

function rebuildStatic(s: TrailsState) {
    s.sver++;
    s.lastStatic = s.tick;
    s.staticDirty = false;
    const t: string[] = [];
    for (const r of s.riders) {
        r.cut = r.pts.length / 2;
        let str = "";
        for (let i = 0; i < r.pts.length; i += 2) str += enc(r.pts[i]!, r.pts[i + 1]!);
        t.push(str);
    }
    s.sdata = { ...s.sdata, t };
}

function crash(s: TrailsState, r: Rider) {
    r.alive = false;
    r.crashT = s.heatT;
    s.fx.push({ s: "crash" });
    s.fx.push({ p: r.id, s: "out" });
}

function advance(s: TrailsState) {
    const g = s.g;
    const live = s.riders.filter((r) => r.alive);
    const next: number[] = [];
    for (const r of live) {
        const d = r.queue.shift();
        if (d && d !== r.dir && d !== OPPOSITE[r.dir]) {
            r.pts.push(r.x, r.y); // corner
            r.dir = d;
            s.staticDirty = true;
        }
        const nx = r.x + DIRS[r.dir][0];
        const ny = r.y + DIRS[r.dir][1];
        next.push(nx < 0 || ny < 0 || nx >= g || ny >= g ? -1 : ny * g + nx);
    }
    const crashing = new Set<Rider>();
    const count = new Map<number, number>();
    for (const n of next) if (n >= 0) count.set(n, (count.get(n) ?? 0) + 1);
    live.forEach((r, i) => {
        const n = next[i]!;
        if (n < 0 || s.occ[n] || count.get(n)! > 1) crashing.add(r);
    });
    const before = s.crashed;
    live.forEach((r, i) => {
        if (crashing.has(r)) {
            // Same points for riders crashing on the same step.
            r.gain += before;
            r.score += before;
            crash(s, r);
            return;
        }
        const n = next[i]!;
        r.x = n % g;
        r.y = Math.floor(n / g);
        s.occ[n] = r.idx + 1;
    });
    s.crashed += crashing.size;
}

function endHeat(s: TrailsState) {
    const survivors = s.riders.filter((r) => r.alive);
    s.winner = -1;
    for (const r of survivors) {
        r.gain += s.crashed;
        r.score += s.crashed;
    }
    if (survivors.length === 1 && s.started >= 2) {
        const w = survivors[0]!;
        w.gain += 3;
        w.score += 3;
        s.winner = w.idx;
        s.fx.push({ s: "win" });
        s.fx.push({ p: w.id, s: "champ" });
    }
    for (const r of s.riders) r.alive = false;
    s.phase = 2;
    s.phaseT = BOARD_MS;
}

function addRider(s: TrailsState, p: ArenaPlayer): Rider {
    const r: Rider = {
        id: p.id,
        idx: s.riders.length,
        x: 0,
        y: 0,
        dir: "up",
        queue: [],
        inHeat: false,
        alive: false,
        crashT: 0,
        pts: [],
        cut: 0,
        score: 0,
        gain: 0,
        gone: false,
        keyMode: false,
    };
    s.riders.push(r);
    s.sdata = { ...s.sdata, p: [...s.sdata.p, [p.id, toBadge(p.av)]] };
    return r;
}

function turn(r: Rider, d: Dir) {
    const last = r.queue.length ? r.queue[r.queue.length - 1]! : r.dir;
    if (d === last || d === OPPOSITE[last]) return;
    if (r.queue.length >= 2) r.queue.pop();
    r.queue.push(d);
}

const sounds: SoundTable = {
    ready: [{ f: 330, d: 0.12, w: "triangle" }],
    go: [
        { f: 523, d: 0.08, w: "sawtooth", v: 0.15 },
        { f: 1046, d: 0.2, w: "sawtooth", v: 0.15, at: 0.08 },
    ],
    turn: [{ f: 1200, d: 0.025, w: "square", v: 0.05 }],
    crash: [{ f: 2000, to: 150, d: 0.3, noise: true, v: 0.35 }],
    out: [{ f: 300, to: 70, d: 0.5, w: "sawtooth", v: 0.22 }],
    win: [
        { f: 659, d: 0.1, w: "triangle" },
        { f: 880, d: 0.1, w: "triangle", at: 0.1 },
    ],
    champ: [
        { f: 784, d: 0.1 },
        { f: 988, d: 0.1, at: 0.1 },
        { f: 1319, d: 0.3, at: 0.2 },
    ],
};

// ---------------------------------------------------------------- game

export const trails: ArenaGame<TrailsState, TrailsView> = {
    id: "trails",
    label: "Light trails",
    kind: "arena",
    timeLimitSec: 150,
    help: "Swipe / arrows to turn · don't hit walls or trails · outlast everyone each heat",
    sounds,

    init(seed, players, demo) {
        const g = gridSize(players.length);
        const s: TrailsState = {
            rng: new Rng(seed),
            demo,
            g,
            riders: [],
            occ: new Int16Array(g * g),
            phase: 0,
            phaseT: READY_MS,
            heatT: 0,
            heat: 0,
            acc: 0,
            started: 0,
            crashed: 0,
            tick: 0,
            sver: 0,
            sdata: { g, p: [], t: [] },
            staticDirty: true,
            lastStatic: 0,
            winner: -1,
            fx: [],
        };
        for (const p of players) addRider(s, p);
        startHeat(s);
        return s;
    },

    join(s, p) {
        const old = s.riders.find((r) => r.id === p.id);
        if (old) {
            old.gone = false;
            const roster = rosterWithBadge(s.sdata.p, old.idx, p.av);
            if (roster) {
                s.sdata = { ...s.sdata, p: roster };
                rebuildStatic(s);
            }
            return;
        }
        addRider(s, p);
        rebuildStatic(s);
    },

    leave(s, id) {
        const r = s.riders.find((x) => x.id === id);
        if (!r) return;
        r.gone = true;
        if (r.alive) {
            r.alive = false;
            r.crashT = s.heatT;
            s.crashed++;
        }
    },

    input(s, id, ev: Input) {
        const r = s.riders.find((x) => x.id === id);
        if (!r || r.gone) return;
        if (ev.k === "dir") {
            r.keyMode = ev.src === "key";
            if (r.inHeat) turn(r, ev.d);
        } else if (ev.k === "dirUp") {
            r.keyMode = true;
        } else if (ev.k === "stick") {
            // Held keys also produce stick events; only phones steer with the stick.
            if (!r.keyMode && ev.m >= 0.4 && r.inHeat) turn(r, angleToDir(ev.a));
        }
    },

    step(s, dt) {
        s.tick++;
        if (s.phase === 0) {
            s.phaseT -= dt;
            if (s.phaseT <= 0) {
                s.phase = 1;
                s.fx.push({ s: "go" });
            }
        } else if (s.phase === 1) {
            s.heatT += dt;
            s.acc += dt;
            let iv = moveInterval(s.heatT);
            while (s.acc >= iv) {
                s.acc -= iv;
                advance(s);
                iv = moveInterval(s.heatT);
            }
            const alive = s.riders.filter((r) => r.alive).length;
            if (s.heatT >= HEAT_MS || alive === 0 || (s.started >= 2 && alive <= 1)) endHeat(s);
            else if (s.staticDirty && s.tick - s.lastStatic >= STATIC_EVERY) rebuildStatic(s);
        } else {
            s.phaseT -= dt;
            if (s.phaseT <= 0) startHeat(s);
        }
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const r of s.riders) out[r.id] = r.score;
        return out;
    },

    alive(s, id) {
        const r = s.riders.find((x) => x.id === id);
        return !!r && !r.gone;
    },

    over: () => false,

    view(s) {
        const t: string[] = [];
        let k = "";
        let d = "";
        for (const r of s.riders) {
            let str = "";
            if (r.inHeat) {
                for (let i = r.cut * 2; i < r.pts.length; i += 2) str += enc(r.pts[i]!, r.pts[i + 1]!);
                str += enc(r.x, r.y);
            }
            t.push(str);
            k += !r.inHeat ? "-" : r.alive || s.phase === 2 && r.crashT === 0 ? "A" : String(Math.min(9, Math.floor((s.heatT - r.crashT) / 100)));
            d += DIR_LIST.indexOf(r.dir);
        }
        const v: TrailsView = {
            ph: s.phase,
            pt: Math.round(s.phase === 1 ? s.heatT : s.phaseT),
            h: s.heat,
            t,
            k,
            d,
            s: s.riders.map((r) => r.score),
            w: s.winner,
            dm: s.demo ? 1 : 0,
            static: { ver: s.sver, data: s.sdata },
        };
        if (s.phase === 2) v.gn = s.riders.map((r) => r.gain);
        return v;
    },

    preview() {
        const p: [string, Badge][] = [
            ["a", [8, 10, 1]],
            ["b", [5, 4, 0]],
            ["c", [2, 0, 1]],
            ["d", [3, 11, 1]],
        ];
        const pts = (...a: number[]) => {
            let s = "";
            for (let i = 0; i < a.length; i += 2) s += enc(a[i]!, a[i + 1]!);
            return s;
        };
        return {
            ph: 1,
            pt: 12000,
            h: 3,
            t: [
                pts(6, 8, 24, 8, 24, 20, 14, 20, 14, 28),
                pts(54, 10, 38, 10, 38, 26, 48, 26, 48, 36),
                pts(6, 52, 20, 52, 20, 36, 28, 36),
                pts(54, 54, 40, 54, 40, 44, 32, 44),
            ],
            k: "AA5A",
            d: "2203",
            s: [4, 7, 2, 5],
            w: -1,
            dm: 0,
            staticData: { g: 60, p, t: ["", "", "", ""] },
        };
    },

    render(ctx, v, { t, me, tile }) {
        clear(ctx, "#03020a");
        const sd = v.staticData;
        if (!sd) return;
        const g = sd.g;
        const cs = SIZE / g;
        const n = sd.p.length;
        const meI = me ? sd.p.findIndex((p) => p[0] === me) : -1;

        // Floor grid
        ctx.fillStyle = "#08061a";
        ctx.fillRect(0, 0, SIZE, SIZE);
        ctx.strokeStyle = tile ? "rgba(90,70,200,0.25)" : "rgba(110,80,255,0.16)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        const every = tile ? 10 : 5;
        for (let i = every; i < g; i += every) {
            ctx.moveTo(i * cs, 0);
            ctx.lineTo(i * cs, SIZE);
            ctx.moveTo(0, i * cs);
            ctx.lineTo(SIZE, i * cs);
        }
        ctx.stroke();
        ctx.strokeStyle = "#6e4dff";
        ctx.lineWidth = 6;
        ctx.strokeRect(3, 3, SIZE - 6, SIZE - 6);

        const P = (c: number) => (c + 0.5) * cs;
        const heads: { i: number; x: number; y: number; alive: boolean; age: number }[] = [];
        for (let i = 0; i < n; i++) {
            const st = v.k[i] ?? "-";
            if (st === "-") continue;
            const pts = decodePts((sd.t[i] ?? "") + (v.t[i] ?? ""));
            if (pts.length < 2) continue;
            const alive = st === "A";
            const age = alive ? 0 : Number(st);
            const b = sd.p[i]![1];
            const color = badgeColor(b);
            const dim = !alive || (meI >= 0 && tile && i !== meI);
            ctx.lineJoin = "round";
            ctx.lineCap = "square";
            ctx.beginPath();
            ctx.moveTo(P(pts[0]!), P(pts[1]!));
            for (let j = 2; j < pts.length; j += 2) ctx.lineTo(P(pts[j]!), P(pts[j + 1]!));
            ctx.globalAlpha = dim ? 0.55 : 1;
            if (!tile && alive) {
                ctx.shadowColor = color;
                ctx.shadowBlur = 14;
            }
            ctx.strokeStyle = color;
            ctx.lineWidth = cs * (i === meI ? 0.9 : 0.7);
            ctx.stroke();
            ctx.shadowBlur = 0;
            if (!tile) {
                // Center line in the badge's pattern color: dashed for patterned badges
                // (solid badges keep the plain light core).
                const patterned = b[2] !== 0;
                ctx.strokeStyle = patterned ? badgeAccent(b) : "rgba(255,255,255,0.55)";
                ctx.lineWidth = Math.max(1, cs * (patterned ? 0.3 : 0.18));
                if (patterned) {
                    ctx.lineCap = "butt";
                    ctx.setLineDash([cs * 0.7, cs * 0.5]);
                }
                ctx.stroke();
                if (patterned) ctx.setLineDash([]);
            }
            ctx.globalAlpha = 1;
            heads.push({ i, x: P(pts[pts.length - 2]!), y: P(pts[pts.length - 1]!), alive, age });
        }

        // Heads, crash bursts, badges
        for (const h of heads) {
            const b = sd.p[h.i]![1];
            const color = badgeColor(b);
            if (h.alive) {
                const d = Number(v.d[h.i] ?? 0);
                ctx.save();
                ctx.translate(h.x, h.y);
                ctx.rotate((d * Math.PI) / 2);
                const R = cs * (tile ? 1.1 : 0.95);
                ctx.beginPath();
                ctx.moveTo(0, -R * 1.2);
                ctx.lineTo(R * 0.8, R * 0.7);
                ctx.lineTo(0, R * 0.3);
                ctx.lineTo(-R * 0.8, R * 0.7);
                ctx.closePath();
                ctx.fillStyle = color;
                ctx.fill();
                ctx.strokeStyle = h.i === meI ? "#ffffff" : badgeAccent(b);
                ctx.lineWidth = tile ? 4 : 2.5;
                ctx.stroke();
                ctx.restore();
            } else if (h.age < 9) {
                const a = h.age / 9;
                ctx.globalAlpha = 1 - a;
                ctx.strokeStyle = color;
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.arc(h.x, h.y, cs * (1 + a * 5), 0, Math.PI * 2);
                ctx.stroke();
                ctx.fillStyle = "#ffffff";
                for (let q = 0; q < 8; q++) {
                    const an = (q / 8) * Math.PI * 2 + h.i;
                    const dd = cs * (0.5 + a * 4);
                    ctx.fillRect(h.x + Math.cos(an) * dd - 3, h.y + Math.sin(an) * dd - 3, 6, 6);
                }
                ctx.globalAlpha = 1;
            } else {
                ctx.strokeStyle = color;
                ctx.lineWidth = 3;
                const r = cs * 0.6;
                ctx.beginPath();
                ctx.moveTo(h.x - r, h.y - r);
                ctx.lineTo(h.x + r, h.y + r);
                ctx.moveTo(h.x + r, h.y - r);
                ctx.lineTo(h.x - r, h.y + r);
                ctx.stroke();
            }
            if (h.i === meI) {
                const pulse = tile ? 0 : Math.sin(t / 120) * 4;
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = tile ? 6 : 3;
                ctx.beginPath();
                ctx.arc(h.x, h.y, cs * 2 + 10 + pulse, 0, Math.PI * 2);
                ctx.stroke();
            }
            if (!tile && (h.alive || v.ph === 0)) {
                const ny = h.y < 40 ? h.y + cs * 2 + 14 : h.y - cs * 2 - 8;
                if (h.i === meI) {
                    ctx.font = `bold 18px ${FONT}`;
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillStyle = "#ffffff";
                    ctx.fillText("YOU", h.x, ny);
                } else if (v.ph === 0) drawAvatar(ctx, badgeAv(b), h.x, ny, 10);
            }
        }

        // Phase overlays
        if (v.ph === 0) {
            const secs = Math.ceil(v.pt / 500);
            text(ctx, `HEAT ${v.h}`, 500, 420, tile ? 90 : 64, "#ffe14d", "center", tile ? 0 : 20);
            text(ctx, secs > 1 ? "READY" : "SET", 500, 520, tile ? 80 : 54, "#ffffff");
        } else if (v.ph === 1 && !tile) {
            const alive = [...v.k].filter((c) => c === "A").length;
            text(ctx, `HEAT ${v.h}`, 20, 30, 18, "#a99bff", "left");
            text(ctx, `${alive} LEFT`, 980, 30, 18, "#a99bff", "right");
            if (meI >= 0 && v.k[meI] !== "A" && v.k[meI] !== "-") {
                text(ctx, v.k[meI] === "9" ? "WATCH & WAIT" : "CRASHED!", 500, 500, 54, "#ff3df2", "center", 20);
            }
        } else if (v.ph === 2) {
            ctx.fillStyle = "rgba(3,2,10,0.82)";
            ctx.fillRect(0, 0, SIZE, SIZE);
            const gn = v.gn ?? [];
            if (tile) {
                if (meI >= 0) {
                    const rank = 1 + v.s.filter((x) => x > (v.s[meI] ?? 0)).length;
                    text(ctx, `+${gn[meI] ?? 0}`, 500, 420, 170, v.w === meI ? "#ffe14d" : "#2ff3ff");
                    text(ctx, `#${rank}`, 500, 640, 110, "#ffffff");
                }
            } else {
                if (v.w >= 0) {
                    drawAvatar(ctx, badgeAv(sd.p[v.w]?.[1]), 250, 70, 24);
                    text(ctx, v.w === meI ? `YOU WIN HEAT ${v.h}` : `WINS HEAT ${v.h}`, 290, 70, 34, "#ffe14d", "left", 16);
                } else text(ctx, `HEAT ${v.h} OVER`, 500, 70, 34, "#ffe14d", "center", 16);
                const order = sd.p.map((_, i) => i).filter((i) => v.k[i] !== "-" || (v.s[i] ?? 0) > 0);
                order.sort((a, b) => (v.s[b] ?? 0) - (v.s[a] ?? 0));
                const cols = order.length > 15 ? 2 : 1;
                const rows = Math.ceil(order.length / cols);
                const rh = Math.min(52, 820 / Math.max(1, rows));
                const fs = Math.max(13, Math.min(26, rh * 0.55));
                order.forEach((i, k) => {
                    const col = Math.floor(k / rows);
                    const row = k % rows;
                    const x0 = cols === 1 ? 200 : 40 + col * 480;
                    const w = cols === 1 ? 600 : 440;
                    const y = 140 + row * rh;
                    if (i === meI) {
                        ctx.fillStyle = "rgba(255,255,255,0.14)";
                        ctx.fillRect(x0 - 8, y - rh / 2 + 2, w + 16, rh - 4);
                    }
                    const p = sd.p[i]!;
                    text(ctx, `${k + 1}.`, x0, y, fs, "#ffffff", "left");
                    drawAvatar(ctx, badgeAv(p[1]), x0 + fs * 2.4, y, fs * 0.6);
                    if (i === meI) text(ctx, "YOU", x0 + fs * 3.4, y, fs, "#ffffff", "left");
                    text(ctx, `+${gn[i] ?? 0}`, x0 + w - 110, y, fs, (gn[i] ?? 0) > 0 ? "#7dff5a" : "#555", "right");
                    text(ctx, String(v.s[i] ?? 0), x0 + w, y, fs, "#ffffff", "right");
                });
            }
        }
        if (!tile) scanlines(ctx, 0.08);
    },
};
