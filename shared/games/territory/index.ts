// Territory: leave your land to draw a trail, come back to claim everything the loop
// encloses. Anyone crossing your trail wipes you out (your land turns neutral).
import { DIRS, FONT, OPPOSITE, angleToDir, clear, text } from "../../draw";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, badgeFill, rosterWithBadge, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Dir, Input, SoundTable } from "../../types";
import { SIZE } from "../../types";

// ---------------------------------------------------------------- tuning

const MOVE_MS = 140; // ~7 cells/s
const RESPAWN_MS = 1500;
const PROTECT_MS = 1500; // fresh spawns blink and can't be cut through their trail
const HOME = 5;
const KILL_BONUS = 150; // in score units (1% of the map = 100)
const VIEW_CELLS = 40;
const DIR_LIST: Dir[] = ["up", "right", "down", "left"];
const OWN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"; // run owner chars, index 0 = neutral

export function gridSize(n: number) {
    return Math.min(120, Math.round(70 + 9 * Math.sqrt(Math.max(1, n))));
}

// ---------------------------------------------------------------- state

interface Pl {
    id: string;
    idx: number;
    x: number;
    y: number;
    dir: Dir;
    queue: Dir[];
    alive: boolean;
    out: boolean;
    gone: boolean;
    respawnAt: number;
    protect: number;
    trail: number[]; // corner points x,y (starts at the last own cell)
    trailCells: number[]; // cell indexes of the trail
    cells: number;
    maxCells: number;
    kills: number;
    keyMode: boolean;
}

export interface TerritoryState {
    rng: Rng;
    demo: boolean;
    g: number;
    owner: Uint8Array; // 0 neutral, idx+1
    trail: Uint8Array; // 0 none, idx+1
    pl: Pl[];
    time: number;
    acc: number;
    started: number;
    sver: number;
    sdata: TerritoryStatic;
    dirty: boolean;
    fx: { p?: string; s: string }[];
    booms: [number, number, number, number][]; // x, y, idx, time
}

export interface TerritoryStatic {
    g: number;
    p: [string, Badge][]; // id, badge
    /** Owner grid, row-major run-length: owner letter (a = neutral) + optional decimal run length. */
    o: string;
}

export interface TerritoryView {
    /** Per player: [x, y, dir, flags, ...trail corner points] (flags: 0 dead, 1 alive, 3 protected). */
    p: number[][];
    f: number; // fraction 0..9 of the way to the next cell
    k: number[]; // booms: x, y, idx, ageTicks
    dm: number;
    static?: { ver: number; data: TerritoryStatic };
    staticData?: TerritoryStatic;
}

// ---------------------------------------------------------------- RLE

export function encodeOwners(o: Uint8Array): string {
    let out = "";
    let i = 0;
    while (i < o.length) {
        const v = o[i]!;
        let j = i + 1;
        while (j < o.length && o[j] === v) j++;
        out += OWN[v]! + (j - i > 1 ? String(j - i) : "");
        i = j;
    }
    return out;
}

export interface Runs {
    /** Flat [owner, start, len] runs, already split at row ends. */
    r: Int32Array;
    count: Int32Array; // cells per owner
}

const OWNINV: Record<string, number> = {};
for (let i = 0; i < OWN.length; i++) OWNINV[OWN[i]!] = i;

let memoKey = "";
let memoRuns: Runs = { r: new Int32Array(0), count: new Int32Array(0) };
/** Decode the RLE grid into row-split runs. Pure; memoized on the input string. */
export function decodeRuns(o: string, g: number): Runs {
    const key = g + ":" + o;
    if (key === memoKey) return memoRuns;
    const out: number[] = [];
    const count = new Int32Array(OWN.length);
    let pos = 0;
    let i = 0;
    while (i < o.length) {
        const v = OWNINV[o[i]!] ?? 0;
        i++;
        let n = 0;
        while (i < o.length && o.charCodeAt(i) >= 48 && o.charCodeAt(i) <= 57) n = n * 10 + o.charCodeAt(i++) - 48;
        if (!n) n = 1;
        count[v]! += n;
        // split at row boundaries
        while (n > 0) {
            const rowLeft = g - (pos % g);
            const len = Math.min(n, rowLeft);
            if (v) out.push(v, pos, len);
            pos += len;
            n -= len;
        }
    }
    memoKey = key;
    memoRuns = { r: Int32Array.from(out), count };
    return memoRuns;
}

// ---------------------------------------------------------------- logic

function rebuildStatic(s: TerritoryState) {
    s.sver++;
    s.dirty = false;
    s.sdata = { ...s.sdata, o: encodeOwners(s.owner) };
}

function recount(s: TerritoryState) {
    for (const p of s.pl) p.cells = 0;
    for (let i = 0; i < s.owner.length; i++) {
        const v = s.owner[i]!;
        if (v) s.pl[v - 1]!.cells++;
    }
    for (const p of s.pl) p.maxCells = Math.max(p.maxCells, p.cells);
}

function homeSpot(s: TerritoryState): [number, number] {
    const g = s.g;
    let best: [number, number] = [Math.floor(g / 2), Math.floor(g / 2)];
    let bestD = -1;
    for (let t = 0; t < 40; t++) {
        const x = 3 + s.rng.int(g - 6);
        const y = 3 + s.rng.int(g - 6);
        let d = Infinity;
        for (const p of s.pl) if (p.alive) d = Math.min(d, Math.max(Math.abs(p.x - x), Math.abs(p.y - y)));
        // Prefer neutral ground.
        let taken = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (s.owner[(y + dy) * g + x + dx] || s.trail[(y + dy) * g + x + dx]) taken++;
        const score = Math.min(d, 30) - taken * 2;
        if (score > bestD) {
            bestD = score;
            best = [x, y];
        }
    }
    return best;
}

function spawn(s: TerritoryState, p: Pl) {
    const g = s.g;
    const [x, y] = homeSpot(s);
    for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
            const c = (y + dy) * g + x + dx;
            s.owner[c] = p.idx + 1;
            const t = s.trail[c]!;
            if (t && t !== p.idx + 1) s.trail[c] = 0; // home pad wipes stray trail bits
        }
    }
    p.x = x;
    p.y = y;
    const c = (g - 1) / 2;
    p.dir = Math.abs(c - x) > Math.abs(c - y) ? (c > x ? "right" : "left") : c > y ? "down" : "up";
    p.queue = [];
    p.alive = true;
    p.protect = PROTECT_MS;
    p.trail = [];
    p.trailCells = [];
    s.dirty = true;
    recount(s);
}

function addPlayer(s: TerritoryState, a: ArenaPlayer): Pl {
    const p: Pl = {
        id: a.id,
        idx: s.pl.length,
        x: 0,
        y: 0,
        dir: "up",
        queue: [],
        alive: false,
        out: false,
        gone: false,
        respawnAt: 0,
        protect: 0,
        trail: [],
        trailCells: [],
        cells: 0,
        maxCells: 0,
        kills: 0,
        keyMode: false,
    };
    s.pl.push(p);
    s.sdata = { ...s.sdata, p: [...s.sdata.p, [a.id, toBadge(a.av)]] };
    return p;
}

function die(s: TerritoryState, p: Pl, killer: Pl | null) {
    if (!p.alive) return;
    p.alive = false;
    const v = p.idx + 1;
    for (let i = 0; i < s.owner.length; i++) {
        if (s.owner[i] === v) s.owner[i] = 0;
        if (s.trail[i] === v) s.trail[i] = 0;
    }
    p.trail = [];
    p.trailCells = [];
    p.queue = [];
    s.dirty = true;
    if (s.demo) p.respawnAt = s.time + RESPAWN_MS;
    else p.out = true;
    if (killer && killer !== p) {
        killer.kills++;
        s.fx.push({ p: killer.id, s: "kill" });
    }
    s.booms.push([p.x, p.y, p.idx, s.time]);
    s.fx.push({ s: "boom" });
    s.fx.push({ p: p.id, s: "dead" });
}

/** Claim the trail and every cell enclosed by own land + trail. */
function claim(s: TerritoryState, p: Pl) {
    const g = s.g;
    const v = p.idx + 1;
    for (const c of p.trailCells) {
        s.owner[c] = v;
        if (s.trail[c] === v) s.trail[c] = 0;
    }
    p.trail = [];
    p.trailCells = [];
    // Flood from the border through everything that isn't ours.
    const seen = new Uint8Array(g * g);
    const stack: number[] = [];
    const push = (c: number) => {
        if (!seen[c] && s.owner[c] !== v) {
            seen[c] = 1;
            stack.push(c);
        }
    };
    for (let i = 0; i < g; i++) {
        push(i);
        push((g - 1) * g + i);
        push(i * g);
        push(i * g + g - 1);
    }
    while (stack.length) {
        const c = stack.pop()!;
        const x = c % g;
        if (x > 0) push(c - 1);
        if (x < g - 1) push(c + 1);
        if (c >= g) push(c - g);
        if (c < g * g - g) push(c + g);
    }
    let gained = 0;
    for (let c = 0; c < g * g; c++) {
        if (!seen[c] && s.owner[c] !== v) {
            s.owner[c] = v;
            gained++;
        }
    }
    s.dirty = true;
    recount(s);
    s.fx.push({ p: p.id, s: gained > 30 ? "bigclaim" : "claim" });
    // Anyone left with no land at all is wiped out.
    for (const o of s.pl) if (o.alive && o !== p && o.cells === 0) die(s, o, p);
}

function turn(p: Pl, d: Dir) {
    const last = p.queue.length ? p.queue[p.queue.length - 1]! : p.dir;
    if (d === last || d === OPPOSITE[last]) return;
    if (p.queue.length >= 2) p.queue.pop();
    p.queue.push(d);
}

function advance(s: TerritoryState) {
    const g = s.g;
    const live = s.pl.filter((p) => p.alive);
    const next = new Map<Pl, number>();
    const dead = new Map<Pl, Pl | null>(); // victim -> killer
    for (const p of live) {
        const d = p.queue.shift();
        if (d && d !== p.dir && d !== OPPOSITE[p.dir]) {
            if (p.trail.length) p.trail.push(p.x, p.y);
            p.dir = d;
        }
        const nx = p.x + DIRS[p.dir][0];
        const ny = p.y + DIRS[p.dir][1];
        if (nx < 0 || ny < 0 || nx >= g || ny >= g) dead.set(p, null);
        else next.set(p, ny * g + nx);
    }
    // Head-on (same target, or swapping cells).
    const movers = [...next.keys()];
    for (let i = 0; i < movers.length; i++) {
        for (let j = i + 1; j < movers.length; j++) {
            const a = movers[i]!;
            const b = movers[j]!;
            const na = next.get(a)!;
            const nb = next.get(b)!;
            const swap = na === b.y * g + b.x && nb === a.y * g + a.x;
            if (na !== nb && !swap) continue;
            const aHome = s.owner[na] === a.idx + 1;
            const bHome = s.owner[nb] === b.idx + 1;
            if (aHome && !bHome) dead.set(b, a);
            else if (bHome && !aHome) dead.set(a, b);
            else if (!aHome && !bHome) {
                dead.set(a, b);
                dead.set(b, a);
            }
        }
    }
    // Trail crossings (against trails as they were before this step).
    for (const [p, n] of next) {
        const t = s.trail[n]!;
        if (!t) continue;
        if (t === p.idx + 1) dead.set(p, null);
        else {
            const victim = s.pl[t - 1]!;
            if (victim.alive && victim.protect <= 0 && !dead.has(victim)) dead.set(victim, p);
        }
    }
    // No kill credit when the "killer" dies on the same step (head-on).
    for (const [v, k] of dead) die(s, v, k && !dead.has(k) ? k : null);
    // Move survivors; lay trail or claim.
    for (const [p, n] of next) {
        if (!p.alive) continue;
        const wasHome = s.owner[p.y * g + p.x] === p.idx + 1;
        p.x = n % g;
        p.y = Math.floor(n / g);
        if (s.owner[n] === p.idx + 1) {
            if (p.trailCells.length) claim(s, p);
        } else {
            if (!p.trailCells.length) {
                p.trail = wasHome ? [p.x - DIRS[p.dir][0], p.y - DIRS[p.dir][1]] : [p.x, p.y];
                if (!wasHome) s.fx.push({ p: p.id, s: "out" });
            }
            s.trail[n] = p.idx + 1;
            p.trailCells.push(n);
        }
    }
}

const sounds: SoundTable = {
    claim: [
        { f: 520, d: 0.06, w: "triangle", v: 0.25 },
        { f: 780, d: 0.1, w: "triangle", v: 0.25, at: 0.06 },
    ],
    bigclaim: [
        { f: 523, d: 0.08, w: "square", v: 0.2 },
        { f: 659, d: 0.08, w: "square", v: 0.2, at: 0.08 },
        { f: 784, d: 0.08, w: "square", v: 0.2, at: 0.16 },
        { f: 1047, d: 0.2, w: "square", v: 0.2, at: 0.24 },
    ],
    kill: [
        { f: 900, to: 1800, d: 0.12, w: "sawtooth", v: 0.2 },
        { f: 1800, d: 0.15, w: "square", v: 0.15, at: 0.12 },
    ],
    boom: [{ f: 1500, to: 100, d: 0.35, noise: true, v: 0.35 }],
    dead: [{ f: 440, to: 55, d: 0.8, w: "sawtooth", v: 0.25 }],
    spawn: [{ f: 330, to: 660, d: 0.15, w: "triangle" }],
    out: [{ f: 300, d: 0.03, w: "square", v: 0.05 }],
};

// ---------------------------------------------------------------- game

export const territory: ArenaGame<TerritoryState, TerritoryView> = {
    id: "territory",
    label: "Territory",
    kind: "arena",
    timeLimitSec: 180,
    help: "Swipe / arrows to steer · leave your land, loop back to claim it · cut others' trails, guard yours",
    sounds,

    init(seed, players, demo) {
        const g = gridSize(players.length);
        const s: TerritoryState = {
            rng: new Rng(seed),
            demo,
            g,
            owner: new Uint8Array(g * g),
            trail: new Uint8Array(g * g),
            pl: [],
            time: 0,
            acc: 0,
            started: players.length,
            sver: 0,
            sdata: { g, p: [], o: "" },
            dirty: true,
            fx: [],
            booms: [],
        };
        for (const a of players) spawn(s, addPlayer(s, a));
        rebuildStatic(s);
        return s;
    },

    join(s, a) {
        const old = s.pl.find((p) => p.id === a.id);
        if (old) {
            old.gone = false;
            const roster = rosterWithBadge(s.sdata.p, old.idx, a.av);
            if (roster) {
                s.sdata = { ...s.sdata, p: roster };
                rebuildStatic(s);
            }
            if (!old.alive) spawn(s, old);
            return;
        }
        spawn(s, addPlayer(s, a));
        rebuildStatic(s);
    },

    leave(s, id) {
        const p = s.pl.find((x) => x.id === id);
        if (!p) return;
        die(s, p, null);
        p.gone = true;
        p.out = true;
    },

    input(s, id, ev: Input) {
        const p = s.pl.find((x) => x.id === id);
        if (!p || p.gone) return;
        if (ev.k === "dir") {
            p.keyMode = ev.src === "key";
            if (p.alive) turn(p, ev.d);
        } else if (ev.k === "dirUp") {
            p.keyMode = true;
        } else if (ev.k === "stick") {
            if (!p.keyMode && ev.m >= 0.4 && p.alive) turn(p, angleToDir(ev.a));
        }
    },

    step(s, dt) {
        s.time += dt;
        for (const p of s.pl) {
            if (p.alive) p.protect = Math.max(0, p.protect - dt);
            else if (s.demo && !p.gone && s.time >= p.respawnAt) {
                spawn(s, p);
                s.fx.push({ p: p.id, s: "spawn" });
            }
        }
        s.acc += dt;
        while (s.acc >= MOVE_MS) {
            s.acc -= MOVE_MS;
            advance(s);
        }
        s.booms = s.booms.filter((b) => s.time - b[3] < 600);
        if (s.dirty) rebuildStatic(s);
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        const total = s.g * s.g;
        for (const p of s.pl) out[p.id] = Math.round((p.maxCells * 10000) / total) + p.kills * KILL_BONUS;
        return out;
    },

    alive(s, id) {
        const p = s.pl.find((x) => x.id === id);
        return !!p && !p.out && !p.gone;
    },

    over(s) {
        if (s.demo) return false;
        const n = s.pl.filter((p) => !p.out && !p.gone).length;
        return n === 0 || (s.started >= 2 && n <= 1);
    },

    view(s) {
        const p = s.pl.map((x) => {
            if (!x.alive) return [x.x, x.y, 0, 0];
            const a = [x.x, x.y, DIR_LIST.indexOf(x.dir), x.protect > 0 ? 3 : 1];
            for (const c of x.trail) a.push(c);
            return a;
        });
        return {
            p,
            f: Math.min(9, Math.floor((s.acc / MOVE_MS) * 10)),
            k: s.booms.flatMap((b) => [b[0], b[1], b[2], Math.floor((s.time - b[3]) / 50)]),
            dm: s.demo ? 1 : 0,
            static: { ver: s.sver, data: s.sdata },
        };
    },

    preview() {
        const g = 40;
        const o = new Uint8Array(g * g);
        const fill = (v: number, x0: number, y0: number, x1: number, y1: number) => {
            for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) o[y * g + x] = v;
        };
        fill(1, 3, 3, 14, 12);
        fill(1, 6, 13, 10, 17);
        fill(2, 24, 4, 34, 10);
        fill(2, 28, 11, 33, 18);
        fill(3, 5, 26, 13, 35);
        fill(4, 22, 27, 30, 33);
        fill(4, 31, 29, 36, 36);
        return {
            p: [
                [18, 9, 2, 1, 14, 6, 18, 6],
                [24, 21, 3, 1, 30, 19, 30, 21],
                [16, 30, 0, 1, 13, 33, 16, 33],
                [26, 26, 0, 1],
            ],
            f: 5,
            k: [],
            dm: 0,
            staticData: {
                g,
                p: [
                    ["a", [9, 10, 1]],
                    ["b", [5, 6, 2]],
                    ["c", [2, 1, 3]],
                    ["d", [3, 11, 4]],
                ],
                o: encodeOwners(o),
            },
        };
    },

    render(ctx, v, { t, me, tile }) {
        clear(ctx, "#101320");
        const sd = v.staticData;
        if (!sd) return;
        const g = sd.g;
        const meI = me ? sd.p.findIndex((p) => p[0] === me) : -1;
        const mp = meI >= 0 ? v.p[meI] : undefined;
        const zoom = !tile && mp && mp[3]! > 0;
        const cells = zoom ? Math.min(VIEW_CELLS, g) : g;
        const cs = SIZE / cells;
        const fr = (v.f ?? 0) / 10;
        // Smooth head position (interpolated toward the next cell).
        const headPos = (a: number[]): [number, number] => {
            const d = DIR_LIST[a[2]!] ?? "up";
            const moving = a[3]! > 0;
            return [a[0]! + (moving ? DIRS[d][0] * fr : 0), a[1]! + (moving ? DIRS[d][1] * fr : 0)];
        };
        let camX = 0;
        let camY = 0;
        if (zoom) {
            const [hx, hy] = headPos(mp!);
            camX = Math.max(0, Math.min(g - cells, hx + 0.5 - cells / 2));
            camY = Math.max(0, Math.min(g - cells, hy + 0.5 - cells / 2));
        }
        const X = (x: number) => (x - camX) * cs;
        const Y = (y: number) => (y - camY) * cs;

        // Arena floor (subtle checker on big screens)
        ctx.fillStyle = "#1b2036";
        ctx.fillRect(X(0), Y(0), g * cs, g * cs);
        if (!tile) {
            ctx.fillStyle = "#1f253e";
            ctx.beginPath();
            const x0 = Math.floor(camX);
            const y0 = Math.floor(camY);
            for (let y = y0; y < Math.min(g, y0 + cells + 2); y++) {
                for (let x = x0 + ((x0 + y) & 1); x < Math.min(g, x0 + cells + 2); x += 2) ctx.rect(X(x), Y(y), cs, cs);
            }
            ctx.fill();
        }

        // Territory runs, batched per owner.
        const runs = decodeRuns(sd.o, g);
        const tint = sd.p.map((p) => badgeColor(p[1]));
        const n = sd.p.length;
        const yMin = Math.floor(camY);
        const yMax = Math.ceil(camY + cells);
        for (let owner = 1; owner <= n; owner++) {
            if (!runs.count[owner]) continue;
            // Land shows the owner's badge pattern (world-anchored), faded so heads and trails stand out.
            ctx.fillStyle = tile ? tint[owner - 1]! : badgeFill(ctx, sd.p[owner - 1]![1], Math.max(16, cs * 1.5), X(0), Y(0));
            ctx.globalAlpha = 0.5;
            ctx.beginPath();
            const r = runs.r;
            for (let i = 0; i < r.length; i += 3) {
                if (r[i] !== owner) continue;
                const start = r[i + 1]!;
                const y = Math.floor(start / g);
                if (y < yMin || y > yMax) continue;
                ctx.rect(X(start % g), Y(y), r[i + 2]! * cs + 0.5, cs + 0.5);
            }
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "#e9ecff";
        ctx.lineWidth = tile ? 6 : 4;
        ctx.strokeRect(X(0), Y(0), g * cs, g * cs);

        // Trails
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        for (let i = 0; i < v.p.length; i++) {
            const a = v.p[i]!;
            if (!a[3] || a.length < 6) continue;
            const [hx, hy] = headPos(a);
            ctx.beginPath();
            ctx.moveTo(X(a[4]! + 0.5), Y(a[5]! + 0.5));
            for (let j = 6; j + 1 < a.length; j += 2) ctx.lineTo(X(a[j]! + 0.5), Y(a[j + 1]! + 0.5));
            ctx.lineTo(X(hx + 0.5), Y(hy + 0.5));
            ctx.strokeStyle = tint[i] ?? "#fff";
            ctx.lineWidth = cs * 0.55;
            ctx.globalAlpha = 0.9;
            ctx.stroke();
            if (!tile) {
                const b = sd.p[i]?.[1];
                ctx.strokeStyle = b && b[2] ? badgeAccent(b) : "rgba(255,255,255,0.5)";
                ctx.lineWidth = Math.max(1.5, cs * 0.18);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }

        // Heads
        for (let i = 0; i < v.p.length; i++) {
            const a = v.p[i]!;
            if (!a[3]) continue;
            const [hx, hy] = headPos(a);
            const sx = X(hx);
            const sy = Y(hy);
            if (sx < -cs * 3 || sy < -cs * 3 || sx > SIZE + cs * 2 || sy > SIZE + cs * 2) continue;
            const blink = a[3] === 3 && Math.floor(t / 120) % 2 === 0;
            const pad = cs * 0.08;
            const big = i === meI ? cs * 0.25 : 0;
            ctx.globalAlpha = blink ? 0.5 : 1;
            const hs = cs - pad * 2 + big * 2;
            ctx.fillStyle = tile ? tint[i] ?? "#fff" : badgeFill(ctx, sd.p[i]?.[1], hs / 2, sx + pad - big, sy + pad - big);
            ctx.fillRect(sx + pad - big, sy + pad - big, hs, hs);
            ctx.strokeStyle = i === meI ? "#ffffff" : "rgba(10,12,25,0.9)";
            ctx.lineWidth = i === meI ? Math.max(3, cs * 0.18) : Math.max(2, cs * 0.12);
            ctx.strokeRect(sx + pad - big, sy + pad - big, cs - pad * 2 + big * 2, cs - pad * 2 + big * 2);
            ctx.globalAlpha = 1;
            if (!tile && cs >= 12) {
                // Eyes looking where we're heading
                const d = DIRS[DIR_LIST[a[2]!] ?? "up"];
                ctx.fillStyle = "#101320";
                const er = cs * 0.1;
                const cx = sx + cs / 2 + d[0] * cs * 0.18;
                const cy = sy + cs / 2 + d[1] * cs * 0.18;
                const ox = d[1] * cs * 0.18;
                const oy = d[0] * cs * 0.18;
                ctx.fillRect(cx - ox - er, cy - oy - er, er * 2, er * 2);
                ctx.fillRect(cx + ox - er, cy + oy - er, er * 2, er * 2);
            }
            if (i === meI && tile) {
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = 5;
                ctx.beginPath();
                ctx.arc(sx + cs / 2, sy + cs / 2, cs * 2.2 + 12, 0, Math.PI * 2);
                ctx.stroke();
            }
            if (!tile && i === meI) {
                ctx.font = `bold 18px ${FONT}`;
                ctx.textAlign = "center";
                ctx.textBaseline = "bottom";
                ctx.lineWidth = 4;
                ctx.strokeStyle = "rgba(0,0,0,0.7)";
                ctx.strokeText("YOU", sx + cs / 2, sy - 6 - big);
                ctx.fillStyle = "#ffffff";
                ctx.fillText("YOU", sx + cs / 2, sy - 6 - big);
            }
        }

        // Death bursts
        for (let i = 0; i + 3 < v.k.length; i += 4) {
            const age = v.k[i + 3]! / 12;
            const cx = X(v.k[i]! + 0.5);
            const cy = Y(v.k[i + 1]! + 0.5);
            ctx.globalAlpha = Math.max(0, 1 - age);
            ctx.fillStyle = tint[v.k[i + 2]!] ?? "#fff";
            for (let q = 0; q < 10; q++) {
                const an = (q / 10) * Math.PI * 2;
                const d = cs * (0.5 + age * 4);
                const sz = cs * 0.5 * (1 - age) + 2;
                ctx.fillRect(cx + Math.cos(an) * d - sz / 2, cy + Math.sin(an) * d - sz / 2, sz, sz);
            }
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(cx, cy, cs * (0.5 + age * 3), 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;

        const total = g * g;
        if (tile) {
            if (meI >= 0) {
                const pct = ((runs.count[meI + 1] ?? 0) * 100) / total;
                if (mp && mp[3]) text(ctx, `${pct.toFixed(1)}%`, 500, 70, 80, "#ffffff");
                else {
                    ctx.fillStyle = "rgba(0,0,0,0.55)";
                    ctx.fillRect(0, 410, SIZE, 180);
                    text(ctx, v.dm ? "RESPAWN" : "OUT", 500, 500, 100, tint[meI] ?? "#fff");
                }
            }
            return;
        }

        // Leaderboard: top 5 by land
        const order = sd.p.map((_, i) => i).filter((i) => (runs.count[i + 1] ?? 0) > 0);
        order.sort((a, b) => (runs.count[b + 1] ?? 0) - (runs.count[a + 1] ?? 0));
        const top = order.slice(0, 5);
        if (top.length) {
            ctx.fillStyle = "rgba(10,12,25,0.7)";
            ctx.fillRect(700, 14, 286, 20 + top.length * 34);
            top.forEach((i, k) => {
                const pct = ((runs.count[i + 1] ?? 0) * 100) / total;
                const col = i === meI ? "#ffffff" : "#c9cfee";
                const y = 36 + k * 34;
                text(ctx, `${k + 1}.`, 712, y, 17, col, "left");
                drawAvatar(ctx, badgeAv(sd.p[i]?.[1]), 756, y, 13);
                if (i === meI) text(ctx, "YOU", 778, y, 17, col, "left");
                text(ctx, `${pct.toFixed(1)}%`, 976, y, 17, col, "right");
            });
        }
        if (meI >= 0) {
            const pct = ((runs.count[meI + 1] ?? 0) * 100) / total;
            ctx.fillStyle = "rgba(10,12,25,0.7)";
            ctx.fillRect(14, 14, 250, 56);
            drawAvatar(ctx, badgeAv(sd.p[meI]?.[1]), 42, 42, 18);
            text(ctx, `YOU ${pct.toFixed(1)}%`, 70, 42, 22, "#ffffff", "left");
            if (!mp || !mp[3]) {
                ctx.fillStyle = "rgba(0,0,0,0.5)";
                ctx.fillRect(0, 430, SIZE, 140);
                text(ctx, v.dm ? "WIPED OUT! RESPAWNING..." : "WIPED OUT!", 500, 500, 40, "#ff6b9a", "center", 16);
            }
        }
    },
};
