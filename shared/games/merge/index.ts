// Sliding-merge number puzzle on a 4x4 board. Slide every tile one way; equal
// neighbors fuse (once per move) into their sum. A new tile spawns from the seeded
// Rng after every move that changed the board, so everyone gets the same spawns for
// the same moves.
import { AVATAR_COLORS, avatarFill, drawAvatar } from "../../avatar";
import { clear, roundRect, text } from "../../draw";
import { Rng } from "../../rng";
import type { Dir, Input, SoloGame, SoundTable } from "../../types";

const N = 4;
const SLIDE_MS = 110; // tiles glide to their new cells
const POP_MS = 170; // then merged tiles pop and new tiles grow
const ANIM_MS = SLIDE_MS + POP_MS;
const SWIPE_GAP = 220; // ms of swipe silence before a new swipe counts as a new move
const OVER_DELAY = 450; // let the final move animate before reporting game over

export interface MergeState {
    /** Exponents: 0 = empty, 1 = 2, 2 = 4, ... */
    grid: number[];
    rng: Rng;
    score: number;
    best: number; // best exponent reached
    moves: number;
    clock: number;
    lastSwipe: number;
    /** Last move: [from, to, exponent] per tile that existed before it. */
    slid: number[];
    merged: number[];
    spawned: number;
    animT: number;
    bestT: number; // ms since a new best tile appeared (for a flash)
    stuck: boolean;
    stuckT: number;
    fx: string[];
}

export interface MergeView {
    g: string; // 16 chars, base-36 exponents
    m: number[]; // [from, to, exp] * n for the last move
    mg: number[]; // merged target cells
    n: number; // spawned cell or -1
    a: number; // ms into the move animation (capped)
    s: number;
    b: number; // best exponent
    bt: number; // ms since a new best tile (capped)
    mv: number;
    o: boolean;
}

// Original palette: cool night blues rising through teal and lime into hot
// coral and magenta, ending in white-hot.
const TILE = [
    "",
    "#34479a", // 2
    "#3355b8", // 4
    "#2a86d6", // 8
    "#14b3c7", // 16
    "#12c48e", // 32
    "#6cd23a", // 64
    "#d4d42a", // 128
    "#ffb02e", // 256
    "#ff7a3a", // 512
    "#ff4d6a", // 1024
    "#e83aa8", // 2048
    "#a94cff", // 4096
    "#6f5bff", // 8192
    "#ffffff", // 16384+
];
const INK = ["", "#cfe0ff", "#e6efff", "#ffffff", "#ffffff", "#06261c", "#0b2506", "#262606", "#2a1600", "#2a0b00", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#3a1060"];

function tileColor(e: number) {
    return TILE[Math.min(e, TILE.length - 1)]!;
}
function inkColor(e: number) {
    return INK[Math.min(e, INK.length - 1)]!;
}

/** Cell indices of each line, ordered from the edge tiles slide toward. */
function lines(d: Dir): number[][] {
    const out: number[][] = [];
    for (let i = 0; i < N; i++) {
        const line: number[] = [];
        for (let j = 0; j < N; j++) {
            if (d === "left") line.push(i * N + j);
            else if (d === "right") line.push(i * N + (N - 1 - j));
            else if (d === "up") line.push(j * N + i);
            else line.push((N - 1 - j) * N + i);
        }
        out.push(line);
    }
    return out;
}

/** Pure slide on a grid. Returns the new grid plus animation data. */
export function slide(grid: number[], d: Dir) {
    const g = new Array(N * N).fill(0);
    const slid: number[] = [];
    const merged: number[] = [];
    let gained = 0;
    for (const line of lines(d)) {
        let w = 0; // write position along the line
        let canMerge = false;
        for (const idx of line) {
            const e = grid[idx]!;
            if (!e) continue;
            if (canMerge && g[line[w - 1]!] === e) {
                const to = line[w - 1]!;
                g[to] = e + 1;
                gained += 2 ** (e + 1);
                merged.push(to);
                slid.push(idx, to, e);
                canMerge = false;
            } else {
                const to = line[w]!;
                g[to] = e;
                slid.push(idx, to, e);
                w++;
                canMerge = true;
            }
        }
    }
    const changed = g.some((v, i) => v !== grid[i]);
    return { g, slid, merged, gained, changed };
}

function canMove(grid: number[]): boolean {
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const e = grid[y * N + x]!;
            if (!e) return true;
            if (x < N - 1 && grid[y * N + x + 1] === e) return true;
            if (y < N - 1 && grid[(y + 1) * N + x] === e) return true;
        }
    }
    return false;
}

function spawn(s: MergeState): number {
    const empty: number[] = [];
    s.grid.forEach((e, i) => {
        if (!e) empty.push(i);
    });
    if (!empty.length) return -1;
    const at = empty[s.rng.int(empty.length)]!;
    s.grid[at] = s.rng.next() < 0.9 ? 1 : 2;
    return at;
}

function move(s: MergeState, d: Dir) {
    if (s.stuck) return;
    const r = slide(s.grid, d);
    if (!r.changed) {
        s.fx.push("bump");
        return;
    }
    s.grid = r.g;
    s.slid = r.slid;
    s.merged = r.merged;
    s.score += r.gained;
    s.moves++;
    s.animT = 0;
    s.spawned = spawn(s);
    let top = 0;
    for (const e of s.grid) top = Math.max(top, e);
    if (r.merged.length) {
        let hi = 0;
        for (const i of r.merged) hi = Math.max(hi, s.grid[i]!);
        s.fx.push(`m${Math.min(hi, 14)}`);
    } else s.fx.push("slide");
    if (top > s.best) {
        // A 4 at the very start is not worth a fanfare.
        if (top >= 4) {
            s.fx.push("best");
            s.bestT = 0;
        }
        s.best = top;
    }
    if (!canMove(s.grid)) {
        s.stuck = true;
        s.stuckT = 0;
        s.fx.push("over");
    }
}

const sounds: SoundTable = {
    slide: [{ f: 1400, to: 300, d: 0.05, noise: true, v: 0.12 }],
    bump: [{ f: 110, d: 0.05, w: "triangle", v: 0.15 }],
    best: [
        { f: 660, d: 0.07, w: "triangle", v: 0.18, at: 0.06 },
        { f: 880, d: 0.07, w: "triangle", v: 0.18, at: 0.13 },
        { f: 1320, d: 0.22, w: "triangle", v: 0.18, at: 0.2 },
    ],
    over: [
        { f: 392, to: 330, d: 0.25, w: "triangle", v: 0.25 },
        { f: 311, to: 262, d: 0.3, w: "triangle", v: 0.25, at: 0.25 },
        { f: 233, to: 110, d: 0.7, w: "sawtooth", v: 0.18, at: 0.55 },
    ],
};
// Merge "plink": pitch climbs a musical step for every doubling.
for (let e = 1; e <= 14; e++) {
    const f = 220 * Math.pow(2, (e * 2.5) / 12);
    sounds[`m${e}`] = [
        { f, to: f * 1.5, d: 0.07, w: "square", v: 0.12 },
        { f: f * 2, d: 0.09, w: "triangle", v: 0.12, at: 0.05 },
    ];
}

// ---------------------------------------------------------------- layout

const BX = 80;
const BY = 150;
const BS = 840;
const GAP = 16;
const CELL = (BS - GAP * (N + 1)) / N;

function cellXY(i: number): [number, number] {
    return [BX + GAP + (i % N) * (CELL + GAP), BY + GAP + Math.floor(i / N) * (CELL + GAP)];
}

function drawTile(ctx: CanvasRenderingContext2D, x: number, y: number, e: number, scale: number, tile: boolean) {
    const sz = CELL * scale;
    const cx = x + CELL / 2;
    const cy = y + CELL / 2;
    const tx = cx - sz / 2;
    const ty = cy - sz / 2;
    const col = tileColor(e);
    if (tile) {
        ctx.fillStyle = col;
        ctx.fillRect(tx, ty, sz, sz);
    } else {
        if (e >= 10) {
            ctx.shadowColor = col;
            ctx.shadowBlur = 30;
        }
        ctx.fillStyle = col;
        roundRect(ctx, tx, ty, sz, sz, 18 * scale);
        ctx.fill();
        ctx.shadowBlur = 0;
        // Glassy top highlight and a darker lip at the bottom.
        ctx.fillStyle = "rgba(255,255,255,0.16)";
        roundRect(ctx, tx + 8 * scale, ty + 6 * scale, sz - 16 * scale, sz * 0.36, 12 * scale);
        ctx.fill();
        ctx.fillStyle = "rgba(0,0,0,0.22)";
        ctx.fillRect(tx + 14 * scale, ty + sz - 10 * scale, sz - 28 * scale, 5 * scale);
    }
    const label = String(2 ** e);
    const fs = [0, 78, 78, 62, 48, 38, 32][label.length] ?? 28;
    text(ctx, label, cx, cy + 4 * scale, fs * scale, inkColor(e));
}

const ease = (p: number) => 1 - Math.pow(1 - p, 3);

export const merge: SoloGame<MergeState, MergeView> = {
    id: "merge",
    label: "Sliding merge numbers",
    kind: "solo",
    timeLimitSec: 180,
    help: "Swipe / arrows: slide every tile · equal tiles fuse and double · don't fill the board",
    sounds,

    init(seed) {
        const s: MergeState = {
            grid: new Array(N * N).fill(0),
            rng: new Rng(seed),
            score: 0,
            best: 1,
            moves: 0,
            clock: 0,
            lastSwipe: -1e9,
            slid: [],
            merged: [],
            spawned: -1,
            animT: ANIM_MS,
            bestT: 1e4,
            stuck: false,
            stuckT: 0,
            fx: [],
        };
        spawn(s);
        spawn(s);
        for (const e of s.grid) s.best = Math.max(s.best, e);
        return s;
    },

    input(s, ev: Input) {
        if (s.stuck) return;
        if (ev.k === "dir") {
            if (ev.src === "swipe") {
                // One swipe stroke emits a dir event every ~30px; only the first counts.
                const fresh = s.clock - s.lastSwipe > SWIPE_GAP;
                s.lastSwipe = s.clock;
                if (!fresh) return;
            }
            move(s, ev.d);
        } else if (ev.k === "flick") {
            // A very short fast swipe may produce only a flick.
            if (s.clock - s.lastSwipe > SWIPE_GAP) move(s, ev.d);
            s.lastSwipe = s.clock;
        }
    },

    step(s, dt) {
        s.clock += dt;
        s.animT = Math.min(ANIM_MS, s.animT + dt);
        s.bestT = Math.min(1e4, s.bestT + dt);
        if (s.stuck) s.stuckT += dt;
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => s.score,
    over: (s) => s.stuck && s.stuckT >= OVER_DELAY,

    view(s) {
        return {
            g: s.grid.map((e) => e.toString(36)).join(""),
            m: s.animT < ANIM_MS ? s.slid : [],
            mg: s.animT < ANIM_MS ? s.merged : [],
            n: s.animT < ANIM_MS ? s.spawned : -1,
            a: Math.round(s.animT),
            s: s.score,
            b: s.best,
            bt: Math.round(Math.min(s.bestT, 2000)),
            mv: s.moves,
            o: s.stuck && s.stuckT >= OVER_DELAY,
        };
    },

    preview() {
        // 2 4 8 16 / 32 64 128 256 / ... a satisfying ramp mid-game.
        const g = [1, 0, 2, 1, 2, 3, 1, 0, 4, 5, 6, 2, 10, 9, 8, 7];
        return {
            g: g.map((e) => e.toString(36)).join(""),
            m: [],
            mg: [13],
            n: 1,
            a: SLIDE_MS + 80,
            s: 11348,
            b: 10,
            bt: 2000,
            mv: 412,
            o: false,
        };
    },

    render(ctx, v, { t, tile, av }) {
        clear(ctx, "#070a1c");
        if (!tile) {
            // Soft diagonal stripes in the backdrop.
            ctx.fillStyle = "rgba(90,120,255,0.035)";
            for (let i = -1000; i < 1000; i += 80) {
                ctx.beginPath();
                ctx.moveTo(i, 0);
                ctx.lineTo(i + 40, 0);
                ctx.lineTo(i + 1040, 1000);
                ctx.lineTo(i + 1000, 1000);
                ctx.fill();
            }
        }

        // HUD
        text(ctx, "SCORE", 80, 52, 26, "#7d8fd8", "left");
        text(ctx, String(v.s), 80, 102, 46, "#ffffff", "left", tile ? 0 : 10);
        const bestFlash = v.bt < 900 && Math.floor(v.bt / 120) % 2 === 0;
        text(ctx, "BEST TILE", 920, 52, 26, "#7d8fd8", "right");
        text(ctx, String(2 ** v.b), 920, 102, 46, bestFlash ? "#ffffff" : tileColor(v.b), "right", tile ? 0 : bestFlash ? 24 : 8);

        // The player's badge: in the HUD and as a patterned rim around the board.
        if (av) {
            const R = 12;
            if (tile) {
                ctx.fillStyle = AVATAR_COLORS[av.bg] ?? "#fff";
                ctx.fillRect(BX - R, BY - R, BS + R * 2, BS + R * 2);
                ctx.beginPath();
                ctx.arc(500, 84, 40, 0, Math.PI * 2);
                ctx.fill();
            } else {
                drawAvatar(ctx, av, 500, 84, 44);
                ctx.fillStyle = avatarFill(ctx, av, 36);
                roundRect(ctx, BX - R, BY - R, BS + R * 2, BS + R * 2, 36);
                ctx.fill();
            }
        }

        // Board
        ctx.fillStyle = "#121a3d";
        if (tile) ctx.fillRect(BX, BY, BS, BS);
        else {
            ctx.shadowColor = av ? (AVATAR_COLORS[av.bg] ?? "#3b5bff") : "#3b5bff";
            ctx.shadowBlur = 30;
            roundRect(ctx, BX, BY, BS, BS, 28);
            ctx.fill();
            ctx.shadowBlur = 0;
        }
        ctx.fillStyle = "#1b2552";
        for (let i = 0; i < N * N; i++) {
            const [x, y] = cellXY(i);
            if (tile) ctx.fillRect(x, y, CELL, CELL);
            else {
                roundRect(ctx, x, y, CELL, CELL, 18);
                ctx.fill();
            }
        }

        if (v.m.length && v.a < SLIDE_MS) {
            // Slide phase: draw the pre-move tiles gliding to their targets.
            const p = ease(v.a / SLIDE_MS);
            for (let k = 0; k + 2 < v.m.length; k += 3) {
                const [fx, fy] = cellXY(v.m[k]!);
                const [tx, ty] = cellXY(v.m[k + 1]!);
                drawTile(ctx, fx + (tx - fx) * p, fy + (ty - fy) * p, v.m[k + 2]!, 1, tile);
            }
        } else {
            const pp = v.m.length ? Math.min(1, (v.a - SLIDE_MS) / POP_MS) : 1;
            for (let i = 0; i < N * N; i++) {
                const e = parseInt(v.g[i] ?? "0", 36);
                if (!e) continue;
                const [x, y] = cellXY(i);
                let sc = 1;
                if (pp < 1 && i === v.n) sc = 0.2 + 0.8 * ease(pp);
                else if (pp < 1 && v.mg.includes(i)) sc = 1 + 0.2 * Math.sin(pp * Math.PI);
                drawTile(ctx, x, y, e, sc, tile);
            }
        }

        if (v.o) {
            ctx.fillStyle = "rgba(4,6,20,0.72)";
            ctx.fillRect(BX, BY + BS / 2 - 130, BS, 260);
            const pulse = tile ? 0 : 14 + 10 * Math.sin(t / 200);
            text(ctx, "GAME OVER", 500, BY + BS / 2 - 40, 64, "#ff4d6a", "center", pulse);
            text(ctx, `SCORE ${v.s}`, 500, BY + BS / 2 + 50, 36, "#ffffff");
        }
    },
};
