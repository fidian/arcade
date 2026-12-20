// Multiplayer grid snake arena. Everyone shares one walled world: eat pellets to
// grow, boost to outrun (it burns length), and make rivals crash into your body.
// Hitting a wall, any snake body (yours too), or another head ends your run.
import { angleToDir, circle, clear, DIRS, OPPOSITE, roundRect, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, badgeFill, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Dir, Fx, Input, SoundTable, WithStatic } from "../../types";

const START_LEN = 5;
const MIN_LEN = 4;
const NORMAL_PERIOD = 3; // ticks per cell
const BOOST_PERIOD = 2;
const BOOST_MS = 2000;
const DRAIN_MS = 500; // one segment per this much boosting
const INV_MS = 1000;
const RESPAWN_MS = 1500;
const MAX_FOOD = 650;
const VIEW_CELLS = 30;
const DIR_LIST: Dir[] = ["up", "right", "down", "left"];
const DIR_CH: Record<Dir, string> = { up: "u", right: "r", down: "d", left: "l" };
const CH_DIR: Record<string, [number, number]> = { u: [0, -1], r: [1, 0], d: [0, 1], l: [-1, 0] };

interface Snake {
    id: string;
    av: Avatar;
    body: number[]; // cell indices, head first
    dir: Dir;
    q: Dir[];
    alive: boolean;
    out: boolean;
    respawn: number;
    inv: number;
    boost: number;
    drain: number;
    acc: number;
    grow: number;
    maxLen: number;
    kills: number;
    stickDir: Dir | null;
    dirTick: number; // tick of the last discrete dir input
}

export interface SnakeState {
    rng: Rng;
    w: number;
    h: number;
    demo: boolean;
    started: number;
    tick: number;
    snakes: Snake[];
    food: number[]; // 0/1 per cell
    foodN: number;
    ver: number;
    fx: Fx[];
}

/** Alive: [roster, x, y, body, flags, score]; dead: [roster, score, out?1:0]. */
type SnakeEntry = [number, number, number, string, number, number] | [number, number, number];

export interface SnakeStatic {
    /** Roster: [id, badge]. Entries reference it by index. */
    p: [string, Badge][];
}

export interface SnakeView extends WithStatic<SnakeStatic> {
    w: number;
    h: number;
    s: SnakeEntry[];
    f: string; // food cells, 3 base-36 chars each
}

function worldSize(n: number) {
    return Math.min(120, Math.max(40, 60 + 2 * n));
}

function foodTarget(s: SnakeState) {
    return Math.round(20 + (s.w * s.h) / 45 + s.snakes.length * 2);
}

function addFood(s: SnakeState, cell: number) {
    if (s.food[cell] || s.foodN >= MAX_FOOD) return;
    s.food[cell] = 1;
    s.foodN++;
}

function occupied(s: SnakeState): Int16Array {
    const occ = new Int16Array(s.w * s.h).fill(-1);
    s.snakes.forEach((sn, i) => {
        if (!sn.alive) return;
        for (const c of sn.body) occ[c] = i;
    });
    return occ;
}

function randomFood(s: SnakeState, occ?: Int16Array) {
    for (let tries = 0; tries < 20; tries++) {
        const c = s.rng.int(s.w * s.h);
        if (s.food[c] || (occ && occ[c]! >= 0)) continue;
        addFood(s, c);
        return;
    }
}

function spawnSnake(s: SnakeState, sn: Snake) {
    const occ = occupied(s);
    const m = Math.min(6, Math.floor(s.w / 4));
    let best = -1;
    let bestDir: Dir = "right";
    for (let tries = 0; tries < 80; tries++) {
        const x = m + s.rng.int(s.w - 2 * m);
        const y = m + s.rng.int(s.h - 2 * m);
        let clear = true;
        for (let dy = -4; dy <= 4 && clear; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
                const cx = x + dx;
                const cy = y + dy;
                if (cx < 0 || cy < 0 || cx >= s.w || cy >= s.h) continue;
                if (occ[cy * s.w + cx]! >= 0) {
                    clear = false;
                    break;
                }
            }
        }
        // Face toward the middle along the longer axis so you don't start at a wall.
        const ddx = s.w / 2 - x;
        const ddy = s.h / 2 - y;
        const d: Dir = Math.abs(ddx) > Math.abs(ddy) ? (ddx > 0 ? "right" : "left") : ddy > 0 ? "down" : "up";
        best = y * s.w + x;
        bestDir = d;
        if (clear) break;
    }
    const [dx, dy] = DIRS[bestDir];
    const hx = best % s.w;
    const hy = Math.floor(best / s.w);
    sn.body = [];
    for (let i = 0; i < START_LEN; i++) {
        const x = Math.max(0, Math.min(s.w - 1, hx - dx * i));
        const y = Math.max(0, Math.min(s.h - 1, hy - dy * i));
        sn.body.push(y * s.w + x);
    }
    for (const c of sn.body) {
        if (s.food[c]) {
            s.food[c] = 0;
            s.foodN--;
        }
    }
    sn.dir = bestDir;
    sn.q = [];
    sn.alive = true;
    sn.inv = INV_MS;
    sn.boost = 0;
    sn.drain = 0;
    sn.acc = 0;
    sn.grow = 0;
    sn.stickDir = null;
    sn.maxLen = Math.max(sn.maxLen, START_LEN);
    s.fx.push({ p: sn.id, s: "spawn" });
}

function newSnake(p: ArenaPlayer): Snake {
    return {
        id: p.id,
        av: p.av,
        body: [],
        dir: "right",
        q: [],
        alive: false,
        out: false,
        respawn: 0,
        inv: 0,
        boost: 0,
        drain: 0,
        acc: 0,
        grow: 0,
        maxLen: START_LEN,
        kills: 0,
        stickDir: null,
        dirTick: -10,
    };
}

function kill(s: SnakeState, sn: Snake) {
    sn.alive = false;
    sn.boost = 0;
    // The corpse becomes a trail of pellets.
    for (const c of sn.body) addFood(s, c);
    sn.body = [];
    if (s.demo) sn.respawn = RESPAWN_MS;
    else sn.out = true;
    s.fx.push({ s: "die" });
    s.fx.push({ p: sn.id, s: "dead" });
}

function turn(sn: Snake, d: Dir) {
    const last = sn.q.length ? sn.q[sn.q.length - 1]! : sn.dir;
    if (d === last || d === OPPOSITE[last]) return;
    if (sn.q.length < 2) sn.q.push(d);
}

function moveSnakes(s: SnakeState) {
    const moved: Snake[] = [];
    for (const sn of s.snakes) {
        if (!sn.alive) continue;
        const boosting = sn.boost > 0;
        sn.acc++;
        if (sn.acc < (boosting ? BOOST_PERIOD : NORMAL_PERIOD)) continue;
        sn.acc = 0;
        if (sn.q.length) sn.dir = sn.q.shift()!;
        const [dx, dy] = DIRS[sn.dir];
        const head = sn.body[0]!;
        const x = (head % s.w) + dx;
        const y = Math.floor(head / s.w) + dy;
        if (x < 0 || y < 0 || x >= s.w || y >= s.h) {
            kill(s, sn);
            continue;
        }
        sn.body.unshift(y * s.w + x);
        if (sn.grow > 0) sn.grow--;
        else sn.body.pop();
        moved.push(sn);
    }
    if (!moved.length) return;

    // Collision map of every solid cell except the heads that just moved.
    const occ = new Int16Array(s.w * s.h).fill(-1);
    const heads = new Map<number, number>();
    s.snakes.forEach((sn, i) => {
        if (!sn.alive || sn.inv > 0) return;
        const movedNow = moved.includes(sn);
        for (let j = movedNow ? 1 : 0; j < sn.body.length; j++) occ[sn.body[j]!] = i;
        if (movedNow) heads.set(sn.body[0]!, (heads.get(sn.body[0]!) ?? 0) + 1);
    });
    const dead: Snake[] = [];
    for (const sn of moved) {
        if (!sn.alive || sn.inv > 0) continue;
        const h = sn.body[0]!;
        const hit = occ[h]!;
        if ((heads.get(h) ?? 0) > 1) dead.push(sn); // head-on: both go
        else if (hit >= 0) {
            dead.push(sn);
            const killer = s.snakes[hit]!;
            if (killer !== sn) {
                killer.kills++;
                s.fx.push({ p: killer.id, s: "kill" });
            }
        }
    }
    for (const sn of dead) kill(s, sn);

    for (const sn of moved) {
        if (!sn.alive) continue;
        const h = sn.body[0]!;
        if (s.food[h]) {
            s.food[h] = 0;
            s.foodN--;
            sn.grow++;
            s.fx.push({ p: sn.id, s: "eat" });
        }
    }
}

function encodeBody(body: number[], w: number): string {
    let out = "";
    let prev = "";
    let run = 0;
    for (let i = 1; i < body.length; i++) {
        const a = body[i - 1]!;
        const b = body[i]!;
        const d = b - a;
        const ch = d === 1 ? "r" : d === -1 ? "l" : d === w ? "d" : "u";
        if (ch === prev) run++;
        else {
            if (prev) out += prev + (run > 1 ? run : "");
            prev = ch;
            run = 1;
        }
    }
    if (prev) out += prev + (run > 1 ? run : "");
    return out;
}

/** Decode head + run-length body string into [x, y] cells (head first). */
export function decodeBody(x: number, y: number, str: string): [number, number][] {
    const out: [number, number][] = [[x, y]];
    let i = 0;
    while (i < str.length) {
        const ch = str[i++]!;
        let n = 0;
        while (i < str.length && str.charCodeAt(i) >= 48 && str.charCodeAt(i) <= 57) n = n * 10 + str.charCodeAt(i++) - 48;
        const [dx, dy] = CH_DIR[ch] ?? [0, 0];
        for (let k = 0; k < (n || 1); k++) {
            x += dx;
            y += dy;
            out.push([x, y]);
        }
    }
    return out;
}

/** Run-length body string from [x, y] cells (head first); the inverse of decodeBody. */
function encodeCells(cells: [number, number][]): string {
    let out = "";
    let prev = "";
    let run = 0;
    for (let i = 1; i < cells.length; i++) {
        const dx = cells[i]![0] - cells[i - 1]![0];
        const dy = cells[i]![1] - cells[i - 1]![1];
        const ch = dx === 1 ? "r" : dx === -1 ? "l" : dy === 1 ? "d" : "u";
        if (ch === prev) run++;
        else {
            if (prev) out += prev + (run > 1 ? run : "");
            prev = ch;
            run = 1;
        }
    }
    if (prev) out += prev + (run > 1 ? run : "");
    return out;
}

/**
 * Changes between two views. A snake that moved one cell (or only lost its tail) is sent
 * as m: [index, headX, headY, length, flags, score]; any other change sends the entry whole
 * in e: [index, entry]. Food is sent as cells added (fa) and eaten (fr), 3 base-36 chars each.
 */
export interface SnakePatch {
    m?: [number, number, number, number, number, number][];
    e?: [number, SnakeEntry][];
    fa?: string;
    fr?: string;
}

/** Apply a move op to the previous body: maybe a new head, then cut to length. */
function movedBody(x: number, y: number, prev: [number, number][], len: number): [number, number][] {
    const h = prev[0]!;
    const cells = h[0] === x && h[1] === y ? prev : [[x, y] as [number, number], ...prev];
    return cells.slice(0, len);
}

/** Walk two sorted food strings: cells only in a (removed) and only in b (added). */
function foodChanges(a: string, b: string): { fa: string; fr: string } {
    let i = 0;
    let j = 0;
    let fa = "";
    let fr = "";
    while (i < a.length || j < b.length) {
        const x = i < a.length ? a.substr(i, 3) : null;
        const y = j < b.length ? b.substr(j, 3) : null;
        if (x !== null && (y === null || x < y)) {
            fr += x;
            i += 3;
        } else if (y !== null && (x === null || y < x)) {
            fa += y;
            j += 3;
        } else {
            i += 3;
            j += 3;
        }
    }
    return { fa, fr };
}

/** Rebuild a sorted food string from the old one plus changes. */
function applyFood(f: string, fa: string, fr: string): string {
    const gone = new Set<string>();
    for (let i = 0; i < fr.length; i += 3) gone.add(fr.substr(i, 3));
    const cells: string[] = [];
    for (let i = 0; i < f.length; i += 3) {
        const c = f.substr(i, 3);
        if (!gone.has(c)) cells.push(c);
    }
    for (let i = 0; i < fa.length; i += 3) cells.push(fa.substr(i, 3));
    // Fixed-width base-36 sorts the same as the numbers, matching view()'s order.
    cells.sort();
    return cells.join("");
}

function snakeDiff(prev: SnakeView, next: SnakeView): SnakePatch | null {
    if (prev.w !== next.w || prev.h !== next.h || prev.s.length !== next.s.length) return null;
    const d: SnakePatch = {};
    const m: NonNullable<SnakePatch["m"]> = [];
    const e: NonNullable<SnakePatch["e"]> = [];
    for (let i = 0; i < next.s.length; i++) {
        const a = prev.s[i]!;
        const b = next.s[i]!;
        if (a.length === b.length && a.every((x, k) => x === b[k])) continue;
        if (a.length === 6 && b.length === 6 && a[0] === b[0]) {
            const prevCells = decodeBody(a[1], a[2], a[3]);
            const len = decodeBody(b[1], b[2], b[3]).length;
            const rebuilt = movedBody(b[1], b[2], prevCells, len);
            if (rebuilt.length === len && encodeCells(rebuilt) === b[3] && rebuilt[0]![0] === b[1] && rebuilt[0]![1] === b[2]) {
                m.push([i, b[1], b[2], len, b[4], b[5]]);
                continue;
            }
        }
        e.push([i, b]);
    }
    if (m.length) d.m = m;
    if (e.length) d.e = e;
    if (prev.f !== next.f) {
        const { fa, fr } = foodChanges(prev.f, next.f);
        if (fa.length + fr.length > next.f.length) return null;
        if (fa) d.fa = fa;
        if (fr) d.fr = fr;
    }
    return d;
}

function snakePatch(prev: SnakeView, d: SnakePatch): SnakeView {
    const s = prev.s.slice();
    for (const [i, x, y, len, flags, score] of d.m ?? []) {
        const a = s[i]!;
        if (a.length !== 6) throw new Error("move for a snake that isn't alive");
        const cells = movedBody(x, y, decodeBody(a[1], a[2], a[3]), len);
        s[i] = [a[0], x, y, encodeCells(cells), flags, score];
    }
    for (const [i, entry] of d.e ?? []) s[i] = entry;
    const f = d.fa || d.fr ? applyFood(prev.f, d.fa ?? "", d.fr ?? "") : prev.f;
    return { ...prev, s, f };
}

const sounds: SoundTable = {
    eat: [{ f: 880, to: 1320, d: 0.05, w: "triangle", v: 0.12 }],
    boost: [{ f: 200, to: 600, d: 0.18, w: "sawtooth", v: 0.1 }],
    kill: [
        { f: 660, d: 0.06, v: 0.15 },
        { f: 990, d: 0.06, v: 0.15, at: 0.06 },
        { f: 1320, d: 0.12, v: 0.15, at: 0.12 },
    ],
    die: [{ f: 600, to: 80, d: 0.18, noise: true, v: 0.12 }],
    dead: [{ f: 330, to: 60, d: 0.6, w: "sawtooth", v: 0.2 }],
    spawn: [
        { f: 392, d: 0.06, w: "triangle", v: 0.15 },
        { f: 587, d: 0.1, w: "triangle", v: 0.15, at: 0.06 },
    ],
};

const FOOD_COLORS = ["#ffe45c", "#6ff7ff", "#ff7ad9", "#a6ff5c", "#ffa64d"];
const NAME_FALLBACK = "#9aa";

function score(sn: Snake) {
    return sn.maxLen + 5 * sn.kills;
}

export const snake: ArenaGame<SnakeState, SnakeView> = {
    id: "snake",
    label: "Snake arena",
    kind: "arena",
    timeLimitSec: 180,
    help: "Arrows / swipe to steer · Space / tap = speed boost (costs length) · trap others with your body",
    sounds,

    init(seed, players, demo) {
        const w = worldSize(players.length);
        const s: SnakeState = {
            rng: new Rng(seed),
            w,
            h: w,
            demo,
            started: players.length,
            tick: 0,
            snakes: [],
            food: new Array(w * w).fill(0),
            foodN: 0,
            ver: 1,
            fx: [],
        };
        for (const p of players) {
            const sn = newSnake(p);
            s.snakes.push(sn);
            spawnSnake(s, sn);
        }
        const occ = occupied(s);
        const target = foodTarget(s);
        for (let i = 0; i < target * 3 && s.foodN < target; i++) randomFood(s, occ);
        s.fx = [];
        return s;
    },

    join(s, p) {
        let sn = s.snakes.find((x) => x.id === p.id);
        if (!sn) {
            sn = newSnake(p);
            s.snakes.push(sn);
        } else {
            sn.av = p.av;
        }
        if (!sn.alive) {
            sn.out = false;
            spawnSnake(s, sn);
        }
        s.ver++;
    },

    leave(s, id) {
        const i = s.snakes.findIndex((x) => x.id === id);
        if (i < 0) return;
        const sn = s.snakes[i]!;
        if (sn.alive) for (const c of sn.body) addFood(s, c);
        s.snakes.splice(i, 1);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const sn = s.snakes.find((x) => x.id === id);
        if (!sn || !sn.alive) return;
        switch (ev.k) {
            case "dir":
                sn.dirTick = s.tick;
                turn(sn, ev.d);
                break;
            case "flick":
                turn(sn, ev.d);
                break;
            case "stick": {
                if (ev.m < 0.4) {
                    sn.stickDir = null;
                    break;
                }
                // Ignore near-diagonals (two arrow keys held) and sticks that arrive
                // alongside a discrete dir event (keyboard and swipes send both).
                const c = Math.abs(Math.cos(ev.a));
                const si = Math.abs(Math.sin(ev.a));
                if (Math.max(c, si) < 0.85) break;
                const d = angleToDir(ev.a);
                if (d === sn.stickDir) break;
                sn.stickDir = d;
                if (s.tick - sn.dirTick > 2) turn(sn, d);
                break;
            }
            case "act":
            case "act2":
                if (sn.boost > 0) sn.boost = 0;
                else if (sn.body.length > MIN_LEN) {
                    sn.boost = BOOST_MS;
                    s.fx.push({ p: sn.id, s: "boost" });
                }
                break;
        }
    },

    step(s, dt) {
        s.tick++;
        for (const sn of s.snakes) {
            if (sn.alive) {
                if (sn.inv > 0) sn.inv = Math.max(0, sn.inv - dt);
                if (sn.boost > 0) {
                    sn.boost = Math.max(0, sn.boost - dt);
                    sn.drain += dt;
                    if (sn.drain >= DRAIN_MS) {
                        sn.drain -= DRAIN_MS;
                        if (sn.grow > 0) sn.grow--;
                        else if (sn.body.length > MIN_LEN) addFood(s, sn.body.pop()!);
                    }
                    if (sn.body.length <= MIN_LEN) sn.boost = 0;
                } else sn.drain = 0;
            } else if (s.demo && !sn.out) {
                sn.respawn -= dt;
                if (sn.respawn <= 0) spawnSnake(s, sn);
            }
        }
        moveSnakes(s);
        for (const sn of s.snakes) if (sn.alive) sn.maxLen = Math.max(sn.maxLen, sn.body.length + sn.grow);
        if (s.tick % 4 === 0 && s.foodN < foodTarget(s)) randomFood(s, occupied(s));
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const sn of s.snakes) out[sn.id] = score(sn);
        return out;
    },

    alive: (s, id) => {
        const sn = s.snakes.find((x) => x.id === id);
        return !!sn && !sn.out;
    },

    over(s) {
        if (s.demo) return false;
        const alive = s.snakes.filter((x) => !x.out).length;
        return s.started >= 2 ? alive <= 1 : alive === 0;
    },

    // Only changes go out each tick: a moving snake is its new head, food is cells added/eaten.
    diff: snakeDiff,
    patch: (prev, d) => snakePatch(prev, d as SnakePatch),

    view(s) {
        const entries: SnakeEntry[] = s.snakes.map((sn, i) => {
            if (!sn.alive) return [i, score(sn), sn.out ? 1 : 0];
            const head = sn.body[0]!;
            const flags = (sn.boost > 0 ? 1 : 0) | (sn.inv > 0 ? 2 : 0) | (DIR_LIST.indexOf(sn.dir) << 2);
            return [i, head % s.w, Math.floor(head / s.w), encodeBody(sn.body, s.w), flags, score(sn)];
        });
        let f = "";
        for (let c = 0; c < s.food.length; c++) if (s.food[c]) f += c.toString(36).padStart(3, "0");
        return {
            w: s.w,
            h: s.h,
            s: entries,
            f,
            static: { ver: s.ver, data: { p: s.snakes.map((sn) => [sn.id, toBadge(sn.av)] as [string, Badge]) } },
        };
    },

    preview() {
        const w = 30;
        const enc = (cells: number[]) => cells.map((c) => c.toString(36).padStart(3, "0")).join("");
        const food: number[] = [];
        for (let i = 0; i < 70; i++) food.push(((i * 137 + 11) % 28 + 1) + (((i * 61 + 7) % 28) + 1) * w);
        return {
            w,
            h: w,
            s: [
                [0, 14, 12, "l3d4r6d2l2", 1 << 2, 19],
                [1, 5, 22, "d2r4u5", 0, 12],
                [2, 22, 25, "u3r2u4l3", 3 << 2, 13],
                [3, 24, 6, "l4d2", (1 << 2) | 1, 8],
            ],
            f: enc(food.filter((c, i, a) => a.indexOf(c) === i)),
            staticData: {
                p: [
                    ["a", [9, 10, 1]],
                    ["b", [3, 11, 2]],
                    ["c", [2, 7, 3]],
                    ["d", [6, 2, 7]],
                ],
            },
        };
    },

    render(ctx, v, { t, me, tile }) {
        clear(ctx, "#05070f");
        const roster = v.staticData?.p ?? [];
        const W = v.w;
        const H = v.h;

        // Decode snakes.
        type Drawn = { ri: number; cells: [number, number][]; flags: number; score: number; id: string; b: Badge | undefined; color: string };
        const live: Drawn[] = [];
        let mine: Drawn | null = null;
        let myScore = 0;
        let myOut = false;
        let meDead = false;
        for (const e of v.s) {
            const r = roster[e[0]];
            const id = r?.[0] ?? "";
            if (e.length === 3) {
                if (me && id === me) {
                    meDead = true;
                    myScore = e[1];
                    myOut = e[2] === 1;
                }
                continue;
            }
            const d: Drawn = { ri: e[0], cells: decodeBody(e[1], e[2], e[3]), flags: e[4], score: e[5], id, b: r?.[1], color: r ? badgeColor(r[1]) : NAME_FALLBACK };
            live.push(d);
            if (me && id === me) {
                mine = d;
                myScore = d.score;
            }
        }

        // Camera: follow me, clamped to the world; otherwise the whole map.
        let vc = Math.max(W, H);
        let camX = 0;
        let camY = 0;
        if (mine && W > VIEW_CELLS) {
            vc = VIEW_CELLS;
            const [hx, hy] = mine.cells[0]!;
            camX = Math.max(0, Math.min(W - vc, hx + 0.5 - vc / 2));
            camY = Math.max(0, Math.min(H - vc, hy + 0.5 - vc / 2));
        }
        const cs = 1000 / vc;
        const ox = (1000 - Math.min(W, vc) * cs) / 2 - camX * cs;
        const oy = (1000 - Math.min(H, vc) * cs) / 2 - camY * cs;
        const sx = (x: number) => ox + x * cs;
        const sy = (y: number) => oy + y * cs;
        const vis = (x: number, y: number) => x >= camX - 1 && y >= camY - 1 && x <= camX + vc && y <= camY + vc;

        // Floor + grid + walls.
        ctx.fillStyle = "#0c1224";
        ctx.fillRect(sx(0), sy(0), W * cs, H * cs);
        if (!tile && cs >= 8) {
            ctx.strokeStyle = "rgba(90,140,255,0.08)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            const x0 = Math.max(0, Math.floor(camX));
            const y0 = Math.max(0, Math.floor(camY));
            for (let x = x0; x <= Math.min(W, x0 + vc + 1); x++) {
                ctx.moveTo(sx(x), sy(0));
                ctx.lineTo(sx(x), sy(H));
            }
            for (let y = y0; y <= Math.min(H, y0 + vc + 1); y++) {
                ctx.moveTo(sx(0), sy(y));
                ctx.lineTo(sx(W), sy(y));
            }
            ctx.stroke();
        }
        ctx.strokeStyle = "#ff3b6b";
        ctx.lineWidth = tile ? 6 : Math.max(4, cs * 0.25);
        if (!tile) {
            ctx.shadowColor = "#ff3b6b";
            ctx.shadowBlur = 16;
        }
        ctx.strokeRect(sx(0), sy(0), W * cs, H * cs);
        ctx.shadowBlur = 0;

        // Food.
        const pulse = tile ? 1 : 0.85 + 0.15 * Math.sin(t / 180);
        for (let i = 0; i < v.f.length; i += 3) {
            const c = parseInt(v.f.substr(i, 3), 36);
            const x = c % W;
            const y = Math.floor(c / W);
            if (!vis(x, y)) continue;
            const col = FOOD_COLORS[c % FOOD_COLORS.length]!;
            if (tile || cs < 8) {
                ctx.fillStyle = col;
                ctx.fillRect(sx(x) + cs * 0.25, sy(y) + cs * 0.25, cs * 0.5, cs * 0.5);
            } else circle(ctx, sx(x) + cs / 2, sy(y) + cs / 2, cs * 0.26 * (c % 2 ? pulse : 2 - pulse), col);
        }

        // Snakes (me last so I'm on top).
        if (mine) {
            live.splice(live.indexOf(mine), 1);
            live.push(mine);
        }
        for (const d of live) {
            const inv = (d.flags & 2) !== 0;
            if (inv && Math.floor(t / 90) % 2 === 0) ctx.globalAlpha = 0.35;
            const boost = (d.flags & 1) !== 0;
            const isMe = d === mine;
            const n = d.cells.length;
            if (tile || cs < 8) {
                ctx.fillStyle = d.color;
                for (const [x, y] of d.cells) if (vis(x, y)) ctx.fillRect(sx(x), sy(y), cs, cs);
            } else {
                // One thick rounded stroke through the cell centers keeps the body joined:
                // an accent-colored outline, then the badge pattern (anchored to the world).
                ctx.lineCap = "round";
                ctx.lineJoin = "round";
                ctx.beginPath();
                for (let k = 0; k < n; k++) {
                    const [x, y] = d.cells[k]!;
                    if (k === 0) ctx.moveTo(sx(x) + cs / 2, sy(y) + cs / 2);
                    else ctx.lineTo(sx(x) + cs / 2, sy(y) + cs / 2);
                }
                if (n === 1) ctx.lineTo(sx(d.cells[0]![0]) + cs / 2 + 0.1, sy(d.cells[0]![1]) + cs / 2);
                ctx.strokeStyle = badgeAccent(d.b);
                ctx.lineWidth = cs * 0.9;
                ctx.stroke();
                ctx.strokeStyle = badgeFill(ctx, d.b, cs, ox, oy);
                ctx.lineWidth = cs * 0.72;
                ctx.stroke();
                const [hx0, hy0] = d.cells[0]!;
                ctx.fillStyle = d.color;
                roundRect(ctx, sx(hx0) + cs * 0.02, sy(hy0) + cs * 0.02, cs * 0.96, cs * 0.96, cs * 0.38);
                ctx.fill();
                ctx.strokeStyle = badgeAccent(d.b);
                ctx.lineWidth = Math.max(1.5, cs * 0.07);
                ctx.stroke();
            }
            const [hx, hy] = d.cells[0]!;
            if (!tile && cs >= 8 && vis(hx, hy)) {
                const cx = sx(hx) + cs / 2;
                const cy = sy(hy) + cs / 2;
                const dir = DIR_LIST[(d.flags >> 2) & 3]!;
                const [fx, fy] = DIRS[dir];
                if (boost) {
                    ctx.shadowColor = d.color;
                    ctx.shadowBlur = 25;
                    circle(ctx, cx, cy, cs * 0.5, d.color);
                    ctx.shadowBlur = 0;
                }
                if (isMe) {
                    ctx.strokeStyle = "#ffffff";
                    ctx.lineWidth = Math.max(2, cs * 0.12);
                    roundRect(ctx, sx(hx) - 1, sy(hy) - 1, cs + 2, cs + 2, cs * 0.35);
                    ctx.stroke();
                }
                // Eyes look where the snake is going.
                const px = -fy;
                const py = fx;
                for (const side of [-1, 1]) {
                    const ex = cx + fx * cs * 0.15 + px * side * cs * 0.22;
                    const ey = cy + fy * cs * 0.15 + py * side * cs * 0.22;
                    circle(ctx, ex, ey, cs * 0.16, "#ffffff");
                    circle(ctx, ex + fx * cs * 0.06, ey + fy * cs * 0.06, cs * 0.08, "#0a0a14");
                }
                if (cs >= 15 && isMe) {
                    const ly = fy < 0 ? cy + cs * 1.05 : cy - cs * 1.05;
                    text(ctx, "YOU", cx, ly, Math.max(14, cs * 0.5), "#ffffff");
                }
            } else if (tile && isMe) {
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = 6;
                ctx.strokeRect(sx(hx) - 3, sy(hy) - 3, cs + 6, cs + 6);
            }
            ctx.globalAlpha = 1;
        }

        if (tile) {
            if (me && (mine || meDead)) text(ctx, String(myScore), 30, 50, 60, mine ? mine.color : "#888", "left");
            if (myOut) text(ctx, "OUT", 500, 500, 110, "#ff3b6b");
            return;
        }

        // Minimap when zoomed in.
        if (vc < Math.max(W, H)) {
            const ms = 180;
            const mx = 1000 - ms - 16;
            const my = 16;
            const k = ms / Math.max(W, H);
            ctx.fillStyle = "rgba(5,8,20,0.75)";
            ctx.fillRect(mx, my, ms, ms);
            ctx.strokeStyle = "rgba(255,59,107,0.7)";
            ctx.lineWidth = 2;
            ctx.strokeRect(mx, my, W * k, H * k);
            for (const d of live) {
                const isMe = d === mine;
                ctx.fillStyle = isMe ? "#ffffff" : d.color;
                const step = Math.max(1, Math.floor(d.cells.length / 12));
                for (let j = 0; j < d.cells.length; j += step) {
                    const [x, y] = d.cells[j]!;
                    ctx.fillRect(mx + x * k - 1, my + y * k - 1, isMe ? 4 : 3, isMe ? 4 : 3);
                }
            }
            ctx.strokeStyle = "rgba(255,255,255,0.6)";
            ctx.strokeRect(mx + camX * k, my + camY * k, vc * k, vc * k);
        }

        // Leaderboard (top 5) from current scores.
        const board = v.s
            .map((e) => ({ r: roster[e[0]], sc: e.length === 3 ? e[1] : e[5], dead: e.length === 3 }))
            .sort((a, b) => b.sc - a.sc)
            .slice(0, 5);
        ctx.fillStyle = "rgba(5,8,20,0.6)";
        ctx.fillRect(12, 12, 200, 24 + board.length * 38);
        board.forEach((b, i) => {
            const y = 38 + i * 38;
            const mineRow = me && b.r?.[0] === me;
            if (b.dead) ctx.globalAlpha = 0.4;
            drawAvatar(ctx, badgeAv(b.r?.[1]), 36, y, 14);
            ctx.globalAlpha = 1;
            if (mineRow) text(ctx, "YOU", 62, y, 20, "#ffffff", "left");
            text(ctx, String(b.sc), 200, y, 20, mineRow ? "#ffffff" : "#ffe45c", "right");
        });

        if (me && (mine || meDead)) {
            const len = mine ? mine.cells.length : 0;
            ctx.fillStyle = "rgba(5,8,20,0.6)";
            ctx.fillRect(12, 930, 420, 58);
            text(ctx, `LEN ${len}  SCORE ${myScore}`, 28, 960, 22, "#ffffff", "left");
            if (mine && mine.flags & 1) text(ctx, "BOOST!", 500, 960, 26, "#6ff7ff", "center", 12);
            if (meDead) {
                ctx.fillStyle = "rgba(5,8,20,0.7)";
                ctx.fillRect(0, 420, 1000, 160);
                text(ctx, myOut ? "CRASHED!" : "RESPAWNING", 500, 480, 56, "#ff3b6b", "center", 16);
                text(ctx, myOut ? "watching the arena" : "get ready...", 500, 540, 24, "#b8c4ff");
            }
        }
    },
};
