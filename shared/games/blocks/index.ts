// Falling-block puzzle. Classic 7 shapes, seeded 7-bag (everyone gets the same
// pieces), rotation with wall kicks, ghost piece, hold, levels.
import { AVATAR_COLORS, avatarFill, drawAvatar } from "../../avatar";
import { block, clear, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";

const W = 10;
const H = 22; // rows 0-1 are hidden spawn rows
const HIDDEN = 2;

// Original palette (not the official guideline colors).
const COLORS = ["", "#ff4fa3", "#ffd23f", "#b05cff", "#3ee08f", "#ff6b3d", "#2f8bff", "#ffffff"];
const NAMES = ["", "I", "O", "T", "S", "Z", "J", "L"];

type Cell = [number, number];
const BASE: Record<number, { n: number; c: Cell[] }> = {
    1: { n: 4, c: [[0, 1], [1, 1], [2, 1], [3, 1]] },
    2: { n: 4, c: [[1, 0], [2, 0], [1, 1], [2, 1]] },
    3: { n: 3, c: [[1, 0], [0, 1], [1, 1], [2, 1]] },
    4: { n: 3, c: [[1, 0], [2, 0], [0, 1], [1, 1]] },
    5: { n: 3, c: [[0, 0], [1, 0], [1, 1], [2, 1]] },
    6: { n: 3, c: [[0, 0], [0, 1], [1, 1], [2, 1]] },
    7: { n: 3, c: [[2, 0], [0, 1], [1, 1], [2, 1]] },
};

// SHAPES[type][rotation] = cells
const SHAPES: Record<number, Cell[][]> = {};
for (const [k, { n, c }] of Object.entries(BASE)) {
    const t = Number(k);
    const rots: Cell[][] = [c];
    for (let r = 1; r < 4; r++) {
        const prev = rots[r - 1]!;
        rots.push(t === 2 ? prev : prev.map(([x, y]) => [n - 1 - y, x] as Cell));
    }
    SHAPES[t] = rots;
}

// Wall kicks (x right, y DOWN), rotating clockwise from rotation r.
const KICKS_CW: Cell[][] = [
    [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
    [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
    [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
    [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
];
const KICKS_CW_I: Cell[][] = [
    [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
    [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
    [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
    [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
];

interface Piece {
    t: number;
    r: number;
    x: number;
    y: number;
}

export interface BlocksState {
    board: number[];
    rng: Rng;
    bag: number[];
    queue: number[];
    cur: Piece | null;
    hold: number;
    holdUsed: boolean;
    score: number;
    lines: number;
    level: number;
    fall: number; // ms accumulated toward next gravity step
    lockT: number; // ms resting on the ground
    lockMoves: number;
    held: { left: boolean; right: boolean; down: boolean };
    das: number; // ms a horizontal key has been held
    dasDir: "left" | "right" | null;
    clearing: number[]; // rows flashing before removal
    clearT: number;
    skipAct: boolean;
    over: boolean;
    fx: string[];
}

export interface BlocksView {
    b: string;
    c: Piece | null;
    g: number;
    n: number[];
    h: number;
    s: number;
    l: number;
    lv: number;
    cl: number[];
    o: boolean;
}

const DAS = 170;
const ARR = 45;
const LOCK = 500;

function gravityMs(level: number) {
    return Math.max(16, 1000 * Math.pow(0.8 - (level - 1) * 0.007, level - 1));
}

function cells(p: Piece): Cell[] {
    return SHAPES[p.t]![p.r]!.map(([x, y]) => [x + p.x, y + p.y] as Cell);
}

function fits(s: BlocksState, p: Piece): boolean {
    for (const [x, y] of cells(p)) {
        if (x < 0 || x >= W || y >= H) return false;
        if (y >= 0 && s.board[y * W + x]) return false;
    }
    return true;
}

function refill(s: BlocksState) {
    while (s.queue.length < 4) {
        if (!s.bag.length) s.bag = s.rng.shuffle([1, 2, 3, 4, 5, 6, 7]);
        s.queue.push(s.bag.pop()!);
    }
}

function spawn(s: BlocksState, t?: number) {
    refill(s);
    const type = t ?? s.queue.shift()!;
    refill(s);
    const p: Piece = { t: type, r: 0, x: 3, y: 0 };
    s.fall = 0;
    s.lockT = 0;
    s.lockMoves = 0;
    if (!fits(s, p)) {
        s.cur = null;
        s.over = true;
        s.fx.push("over");
        return;
    }
    // Drop one row immediately if possible, like arcade machines.
    const down = { ...p, y: 1 };
    s.cur = fits(s, down) ? down : p;
}

function tryMove(s: BlocksState, dx: number, dy: number): boolean {
    if (!s.cur) return false;
    const p = { ...s.cur, x: s.cur.x + dx, y: s.cur.y + dy };
    if (!fits(s, p)) return false;
    s.cur = p;
    if (dx && s.lockMoves < 15 && onGround(s)) {
        s.lockT = 0;
        s.lockMoves++;
    }
    return true;
}

function onGround(s: BlocksState): boolean {
    return !!s.cur && !fits(s, { ...s.cur, y: s.cur.y + 1 });
}

function rotate(s: BlocksState) {
    if (!s.cur || s.cur.t === 2) return;
    const from = s.cur.r;
    const kicks = (s.cur.t === 1 ? KICKS_CW_I : KICKS_CW)[from]!;
    for (const [kx, ky] of kicks) {
        const p = { ...s.cur, r: (from + 1) % 4, x: s.cur.x + kx, y: s.cur.y + ky };
        if (fits(s, p)) {
            s.cur = p;
            s.fx.push("rotate");
            if (s.lockMoves < 15 && onGround(s)) {
                s.lockT = 0;
                s.lockMoves++;
            }
            return;
        }
    }
}

function ghostY(s: BlocksState): number {
    if (!s.cur) return 0;
    let y = s.cur.y;
    while (fits(s, { ...s.cur, y: y + 1 })) y++;
    return y;
}

function hardDrop(s: BlocksState) {
    if (!s.cur) return;
    const y = ghostY(s);
    s.score += (y - s.cur.y) * 2;
    s.cur.y = y;
    s.fx.push("drop");
    lock(s);
}

function lock(s: BlocksState) {
    if (!s.cur) return;
    let above = true;
    for (const [x, y] of cells(s.cur)) {
        if (y >= 0) s.board[y * W + x] = s.cur.t;
        if (y >= HIDDEN) above = false;
    }
    s.cur = null;
    s.holdUsed = false;
    if (above) {
        s.over = true;
        s.fx.push("over");
        return;
    }
    const full: number[] = [];
    for (let y = 0; y < H; y++) {
        let ok = true;
        for (let x = 0; x < W; x++) if (!s.board[y * W + x]) ok = false;
        if (ok) full.push(y);
    }
    if (full.length) {
        s.clearing = full;
        s.clearT = 0;
        s.score += [0, 100, 300, 500, 800][full.length]! * s.level;
        s.fx.push(full.length === 4 ? "quad" : "clear");
    } else {
        s.fx.push("lock");
        spawn(s);
    }
}

function finishClear(s: BlocksState) {
    for (const row of s.clearing) {
        s.board.splice(row * W, W);
        s.board.unshift(...new Array(W).fill(0));
    }
    s.lines += s.clearing.length;
    const lv = Math.floor(s.lines / 10) + 1;
    if (lv > s.level) {
        s.level = lv;
        s.fx.push("level");
    }
    s.clearing = [];
    spawn(s);
}

function doHold(s: BlocksState) {
    if (!s.cur || s.holdUsed) return;
    const t = s.cur.t;
    s.holdUsed = true;
    if (s.hold) {
        const h = s.hold;
        s.hold = t;
        spawn(s, h);
    } else {
        s.hold = t;
        spawn(s);
    }
    s.holdUsed = true;
    s.fx.push("hold");
}

const sounds: SoundTable = {
    move: [{ f: 220, d: 0.03, v: 0.08 }],
    rotate: [{ f: 520, to: 700, d: 0.05, v: 0.1 }],
    lock: [{ f: 140, d: 0.06, w: "triangle", v: 0.3 }],
    drop: [{ f: 900, to: 120, d: 0.08, noise: true, v: 0.4 }],
    hold: [{ f: 330, to: 440, d: 0.08, w: "triangle" }],
    clear: [
        { f: 600, d: 0.08 },
        { f: 900, d: 0.15, at: 0.08 },
    ],
    quad: [
        { f: 523, d: 0.08 },
        { f: 659, d: 0.08, at: 0.08 },
        { f: 784, d: 0.08, at: 0.16 },
        { f: 1047, d: 0.3, at: 0.24 },
    ],
    level: [
        { f: 392, d: 0.1, w: "triangle" },
        { f: 523, d: 0.1, w: "triangle", at: 0.1 },
        { f: 784, d: 0.25, w: "triangle", at: 0.2 },
    ],
    over: [{ f: 400, to: 60, d: 1.0, w: "sawtooth", v: 0.25 }],
};

export const blocks: SoloGame<BlocksState, BlocksView> = {
    id: "blocks",
    label: "Falling blocks",
    kind: "solo",
    timeLimitSec: 240,
    help: "← → move · ↑ / tap rotate · ↓ soft drop · Space / flick down = drop · Shift / flick up = hold",
    sounds,

    init(seed) {
        const s: BlocksState = {
            board: new Array(W * H).fill(0),
            rng: new Rng(seed),
            bag: [],
            queue: [],
            cur: null,
            hold: 0,
            holdUsed: false,
            score: 0,
            lines: 0,
            level: 1,
            fall: 0,
            lockT: 0,
            lockMoves: 0,
            held: { left: false, right: false, down: false },
            das: 0,
            dasDir: null,
            clearing: [],
            clearT: 0,
            skipAct: false,
            over: false,
            fx: [],
        };
        spawn(s);
        return s;
    },

    input(s, ev: Input) {
        if (s.over) return;
        switch (ev.k) {
            case "dir":
                if (ev.d === "left" || ev.d === "right") {
                    if (tryMove(s, ev.d === "left" ? -1 : 1, 0)) s.fx.push("move");
                    if (ev.src === "key") {
                        s.held[ev.d] = true;
                        s.dasDir = ev.d;
                        s.das = 0;
                    }
                } else if (ev.d === "up") {
                    rotate(s);
                } else if (ev.d === "down") {
                    if (ev.src === "key") s.held.down = true;
                    else if (tryMove(s, 0, 1)) s.score += 1;
                }
                break;
            case "dirUp":
                if (ev.d === "left" || ev.d === "right" || ev.d === "down") s.held[ev.d] = false;
                if (ev.d === s.dasDir) s.dasDir = s.held.left ? "left" : s.held.right ? "right" : null;
                break;
            case "flick":
                if (ev.d === "down") hardDrop(s);
                else if (ev.d === "up") doHold(s);
                break;
            case "tap":
                rotate(s);
                s.skipAct = true;
                break;
            case "act":
                if (s.skipAct) s.skipAct = false;
                else hardDrop(s);
                break;
            case "act2":
                doHold(s);
                break;
        }
    },

    step(s, dt) {
        if (s.over) return;
        if (s.clearing.length) {
            s.clearT += dt;
            if (s.clearT >= 300) finishClear(s);
            return;
        }
        if (!s.cur) return;

        // Auto-repeat for held left/right keys.
        if (s.dasDir && s.held[s.dasDir]) {
            const before = s.das;
            s.das += dt;
            if (s.das >= DAS) {
                const prevSteps = before < DAS ? 0 : Math.floor((before - DAS) / ARR) + 1;
                const steps = Math.floor((s.das - DAS) / ARR) + 1;
                for (let i = prevSteps; i < steps; i++) tryMove(s, s.dasDir === "left" ? -1 : 1, 0);
            }
        }

        const g = s.held.down ? Math.min(gravityMs(s.level), 40) : gravityMs(s.level);
        s.fall += dt;
        while (s.fall >= g && s.cur) {
            s.fall -= g;
            if (tryMove(s, 0, 1)) {
                if (s.held.down) s.score += 1;
            } else break;
        }
        if (s.cur && onGround(s)) {
            s.lockT += dt;
            if (s.lockT >= LOCK) lock(s);
        } else s.lockT = 0;
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => s.score,
    over: (s) => s.over,

    view(s) {
        return {
            b: s.board.slice(HIDDEN * W).join(""),
            c: s.cur ? { ...s.cur } : null,
            g: ghostY(s),
            n: s.queue.slice(0, 3),
            h: s.hold,
            s: s.score,
            l: s.lines,
            lv: s.level,
            cl: s.clearing.map((r) => r - HIDDEN),
            o: s.over,
        };
    },

    preview() {
        const rows = [
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000000",
            "0000000330",
            "0000003330",
            "1000044650",
            "1200446655",
            "1220766625",
            "1222777555",
            "1227044455",
        ];
        return {
            b: rows.join(""),
            c: { t: 3, r: 0, x: 3, y: 5 },
            g: 15,
            n: [1, 5, 2],
            h: 6,
            s: 12840,
            l: 23,
            lv: 3,
            cl: [],
            o: false,
        };
    },

    render(ctx, v, { t, tile, av }) {
        clear(ctx, "#05050f");
        const CS = 45;
        const ox = 50;
        const oy = 50;
        // The player's badge color (frame + panels), or the game's own blue.
        const frame = av ? (AVATAR_COLORS[av.bg] ?? "#5a5aff") : "#5a5aff";
        if (av) {
            // Well frame made of the badge pattern.
            const F = 16;
            ctx.fillStyle = tile ? frame : avatarFill(ctx, av, 32);
            ctx.fillRect(ox - F, oy - F, W * CS + F * 2, 20 * CS + F * 2);
            ctx.fillStyle = "#000000";
            ctx.fillRect(ox - 3, oy - 3, W * CS + 6, 20 * CS + 6);
        }
        // Well
        ctx.fillStyle = "#0d0d22";
        ctx.fillRect(ox, oy, W * CS, 20 * CS);
        if (!tile) {
            ctx.strokeStyle = "rgba(120,120,255,0.08)";
            ctx.lineWidth = 1;
            for (let x = 1; x < W; x++) {
                ctx.beginPath();
                ctx.moveTo(ox + x * CS, oy);
                ctx.lineTo(ox + x * CS, oy + 20 * CS);
                ctx.stroke();
            }
            for (let y = 1; y < 20; y++) {
                ctx.beginPath();
                ctx.moveTo(ox, oy + y * CS);
                ctx.lineTo(ox + W * CS, oy + y * CS);
                ctx.stroke();
            }
        }
        if (!av) {
            ctx.strokeStyle = "#5a5aff";
            ctx.lineWidth = 6;
            ctx.shadowColor = "#5a5aff";
            ctx.shadowBlur = tile ? 0 : 18;
            ctx.strokeRect(ox - 4, oy - 4, W * CS + 8, 20 * CS + 8);
            ctx.shadowBlur = 0;
        }

        const flash = v.cl.length && Math.floor(t / 60) % 2 === 0;
        for (let y = 0; y < 20; y++) {
            const clearing = v.cl.includes(y);
            for (let x = 0; x < W; x++) {
                const c = Number(v.b[y * W + x]);
                if (!c) continue;
                block(ctx, ox + x * CS, oy + y * CS, CS, clearing && flash ? "#ffffff" : COLORS[c]!, tile);
            }
        }

        if (v.c) {
            const cur = v.c;
            const shape = SHAPES[cur.t]![cur.r]!;
            // Ghost
            ctx.strokeStyle = COLORS[cur.t]!;
            ctx.lineWidth = 3;
            for (const [x, y] of shape) {
                const gy = y + v.g - HIDDEN;
                if (gy >= 0) ctx.strokeRect(ox + (x + cur.x) * CS + 3, oy + gy * CS + 3, CS - 6, CS - 6);
            }
            for (const [x, y] of shape) {
                const py = y + cur.y - HIDDEN;
                if (py >= 0) block(ctx, ox + (x + cur.x) * CS, oy + py * CS, CS, COLORS[cur.t]!, tile);
            }
        }

        // Side panel
        const px = 560;
        const mini = (type: number, x: number, y: number, size: number) => {
            if (!type) return;
            const shape = SHAPES[type]![0]!;
            const xs = shape.map((c) => c[0]);
            const ys = shape.map((c) => c[1]);
            const w = Math.max(...xs) - Math.min(...xs) + 1;
            const h = Math.max(...ys) - Math.min(...ys) + 1;
            const sx = x + (4 - w) * size / 2 - Math.min(...xs) * size;
            const sy = y + (2 - h) * size / 2 - Math.min(...ys) * size;
            for (const [cx, cy] of shape) block(ctx, sx + cx * size, sy + cy * size, size, COLORS[type]!, tile);
        };
        const box = (label: string, y: number, h: number) => {
            ctx.strokeStyle = frame;
            ctx.lineWidth = 4;
            ctx.strokeRect(px, y, 390, h);
            text(ctx, label, px + 195, y + 28, 30, "#9fa8ff");
        };
        box("NEXT", 46, 330);
        v.n.forEach((type, i) => mini(type, px + 115, 90 + i * 95, i === 0 ? 40 : 32));
        box("HOLD", 400, 150);
        mini(v.h, px + 125, 455, 36);
        text(ctx, "SCORE", px + 195, 600, 30, "#9fa8ff");
        text(ctx, String(v.s).padStart(7, "0"), px + 195, 650, 48, "#ffffff", "center", tile ? 0 : 12);
        text(ctx, "LINES", px + 100, 740, 28, "#9fa8ff");
        text(ctx, String(v.l), px + 100, 790, 44, "#ffd23f");
        text(ctx, "LEVEL", px + 290, 740, 28, "#9fa8ff");
        text(ctx, String(v.lv), px + 290, 790, 44, "#3ee08f");
        if (av) {
            if (tile) {
                ctx.fillStyle = frame;
                ctx.beginPath();
                ctx.arc(px + 195, 890, 56, 0, Math.PI * 2);
                ctx.fill();
            } else drawAvatar(ctx, av, px + 195, 890, 60);
        }

        if (v.o) {
            ctx.fillStyle = "rgba(0,0,0,0.7)";
            ctx.fillRect(ox, oy + 350, W * CS, 200);
            text(ctx, "GAME OVER", ox + (W * CS) / 2, oy + 450, 56, "#ff4fa3", "center", 20);
        }
        if (!tile) scanlines(ctx);
    },
};

export { NAMES as BLOCK_NAMES };
