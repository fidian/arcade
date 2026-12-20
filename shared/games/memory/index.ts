// Concentration / pairs. Flip two cards; a matching pair stays up. Levels grow from
// 4x4 to 6x6. Five hearts for the whole game: a mismatch only costs a heart when you
// could have known better (you flipped a card you had already seen, or the first
// card's partner had already been shown). Pure first-time guesses are free.
import { AVATAR_COLORS, avatarAccent, avatarFill } from "../../avatar";
import { circle, clear, roundRect, text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";

const LEVELS: [number, number][] = [
    [4, 4], // cols, rows: 8 pairs
    [5, 4], // 10 pairs
    [6, 5], // 15 pairs
    [6, 6], // 18 pairs
];
const HEARTS = 5;
const HIDE_MS = 700; // how long a mismatch stays visible
const FLIP_MS = 220;
const CLEAR_MS = 1800; // level-clear banner before the next layout
const OVER_DELAY = 800;

// Card faces: vector symbols with their own colors.
const SYMBOLS = [
    "star", "heart", "moon", "bolt", "diamond", "leaf", "ring", "arrow", "crown",
    "drop", "flame", "key", "plus", "hex", "tri", "sun", "cloud", "bow",
] as const;
type Sym = (typeof SYMBOLS)[number];
const SYM_COLORS = [
    "#ffd23f", "#ff4f7b", "#c9d4ff", "#fff35c", "#4fe3ff", "#4ddc6a", "#ff9e3d", "#5a8cff", "#ffc23a",
    "#3fa9ff", "#ff6a2a", "#e6b85a", "#ff5ad1", "#9b6bff", "#2fe0b0", "#ffb347", "#a7e8ff", "#ff7fb0",
];

interface Card {
    sym: number;
    up: boolean;
    done: boolean;
    seen: boolean;
    flipT: number; // ms since last face change
}

export interface MemoryState {
    rng: Rng;
    level: number;
    cols: number;
    rows: number;
    cards: Card[];
    cursor: number;
    open: number[]; // face-up unmatched cards this turn (0..2)
    hideT: number; // countdown until a mismatch flips back
    hearts: number;
    hurtT: number;
    score: number;
    matches: number;
    levelT: number; // ms spent on this level
    clearT: number; // >= 0 while the level-clear banner shows
    bonus: number;
    matchT: number;
    lastMatch: number[];
    skipAct: boolean;
    dead: boolean;
    deadT: number;
    fx: string[];
}

export interface MemoryView {
    w: number;
    h: number;
    /** One char per card: '?' face down, A.. face up, a.. matched. */
    c: string;
    /** Cards mid-flip: [index, ageMs, symbol] triples. */
    f: number[];
    cu: number;
    hp: number;
    ht: number; // ms since heart lost (capped)
    s: number;
    lv: number;
    mt: number[]; // [a, b, ageMs] of the latest match while it sparkles
    cb: number; // clear banner bonus, -1 when not shown
    o: boolean;
}

export function setupLevel(s: MemoryState) {
    const [cols, rows] = LEVELS[Math.min(s.level - 1, LEVELS.length - 1)]!;
    s.cols = cols;
    s.rows = rows;
    const pairs = (cols * rows) >> 1;
    const pool = s.rng.shuffle(SYMBOLS.map((_, i) => i)).slice(0, pairs);
    const deck = s.rng.shuffle([...pool, ...pool]);
    s.cards = deck.map((sym) => ({ sym, up: false, done: false, seen: false, flipT: 1e4 }));
    s.cursor = 0;
    s.open = [];
    s.hideT = 0;
    s.levelT = 0;
    s.clearT = -1;
}

function hideOpen(s: MemoryState) {
    for (const i of s.open) {
        const c = s.cards[i]!;
        c.up = false;
        c.flipT = 0;
    }
    s.open = [];
    s.hideT = 0;
}

function flip(s: MemoryState, i: number) {
    if (s.dead || s.clearT >= 0) return;
    const c = s.cards[i];
    if (!c || c.done) return;
    // Flipping while a mismatch is still showing hurries it away.
    if (s.open.length >= 2) hideOpen(s);
    if (c.up) return;
    c.up = true;
    c.flipT = 0;
    s.cursor = i;
    s.open.push(i);
    s.fx.push("flip");
    if (s.open.length < 2) return;

    const [a, b] = s.open as [number, number];
    const A = s.cards[a]!;
    const B = s.cards[b]!;
    if (A.sym === B.sym) {
        A.done = B.done = true;
        s.open = [];
        s.matches++;
        s.score += 100 * s.level;
        s.lastMatch = [a, b];
        s.matchT = 0;
        if (s.cards.every((k) => k.done)) {
            const pairs = s.cards.length / 2;
            const par = pairs * 5; // seconds
            const timeBonus = Math.max(0, Math.round(par - s.levelT / 1000)) * 20 * s.level;
            s.bonus = 250 * s.level + timeBonus;
            s.score += s.bonus;
            s.clearT = 0;
            s.fx.push("clear");
        } else s.fx.push("match");
    } else {
        // Could the player have known? (B was seen before, or A's partner was.)
        const partner = s.cards.findIndex((k, j) => j !== a && k.sym === A.sym);
        const knew = B.seen || (partner >= 0 && s.cards[partner]!.seen);
        s.hideT = HIDE_MS;
        if (knew) {
            s.hearts--;
            s.hurtT = 0;
            s.fx.push("hurt");
            if (s.hearts <= 0) {
                s.dead = true;
                s.deadT = 0;
                s.fx.push("over");
            }
        } else s.fx.push("miss");
    }
    A.seen = true;
    B.seen = true;
}

function moveCursor(s: MemoryState, dx: number, dy: number) {
    const x = (s.cursor % s.cols) + dx;
    const y = Math.floor(s.cursor / s.cols) + dy;
    s.cursor = ((y + s.rows) % s.rows) * s.cols + ((x + s.cols) % s.cols);
}

const sounds: SoundTable = {
    flip: [{ f: 2200, to: 900, d: 0.04, noise: true, v: 0.15 }],
    move: [{ f: 440, d: 0.02, w: "triangle", v: 0.06 }],
    match: [
        { f: 660, d: 0.07, w: "triangle", v: 0.2 },
        { f: 990, d: 0.14, w: "triangle", v: 0.2, at: 0.07 },
    ],
    miss: [{ f: 300, to: 240, d: 0.14, w: "triangle", v: 0.15 }],
    hurt: [
        { f: 220, to: 150, d: 0.16, w: "sawtooth", v: 0.2 },
        { f: 160, to: 90, d: 0.2, w: "sawtooth", v: 0.2, at: 0.14 },
    ],
    clear: [
        { f: 523, d: 0.09, w: "square", v: 0.15 },
        { f: 659, d: 0.09, w: "square", v: 0.15, at: 0.09 },
        { f: 784, d: 0.09, w: "square", v: 0.15, at: 0.18 },
        { f: 1047, d: 0.12, w: "square", v: 0.15, at: 0.27 },
        { f: 1319, d: 0.3, w: "triangle", v: 0.2, at: 0.39 },
    ],
    over: [{ f: 440, to: 70, d: 1.0, w: "sawtooth", v: 0.22 }],
};

// ---------------------------------------------------------------- symbols

function star(ctx: CanvasRenderingContext2D, pts: number, ro: number, ri: number, rot = -Math.PI / 2) {
    ctx.beginPath();
    for (let i = 0; i < pts * 2; i++) {
        const r = i % 2 ? ri : ro;
        const a = rot + (i * Math.PI) / pts;
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
}

function poly(ctx: CanvasRenderingContext2D, p: number[]) {
    ctx.beginPath();
    ctx.moveTo(p[0]!, p[1]!);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i]!, p[i + 1]!);
    ctx.closePath();
}

/** Draw symbol centered at 0,0 within radius ~1 (caller scales). */
function drawSymbol(ctx: CanvasRenderingContext2D, sym: Sym, col: string, bg: string) {
    ctx.fillStyle = col;
    ctx.strokeStyle = col;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    switch (sym) {
        case "star":
            star(ctx, 5, 1, 0.42);
            ctx.fill();
            break;
        case "heart":
            ctx.beginPath();
            ctx.moveTo(0, 0.9);
            ctx.bezierCurveTo(-1.1, 0.1, -0.9, -0.9, 0, -0.35);
            ctx.bezierCurveTo(0.9, -0.9, 1.1, 0.1, 0, 0.9);
            ctx.fill();
            break;
        case "moon":
            ctx.beginPath();
            ctx.arc(0, 0, 0.85, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = bg;
            ctx.beginPath();
            ctx.arc(0.4, -0.25, 0.7, 0, Math.PI * 2);
            ctx.fill();
            break;
        case "bolt":
            poly(ctx, [0.2, -1, -0.6, 0.15, -0.05, 0.15, -0.3, 1, 0.6, -0.2, 0.05, -0.2, 0.35, -1]);
            ctx.fill();
            break;
        case "diamond":
            poly(ctx, [0, -1, 0.7, 0, 0, 1, -0.7, 0]);
            ctx.fill();
            ctx.fillStyle = "rgba(255,255,255,0.45)";
            poly(ctx, [0, -1, 0.7, 0, 0, 0]);
            ctx.fill();
            break;
        case "leaf":
            ctx.beginPath();
            ctx.moveTo(-0.8, 0.8);
            ctx.quadraticCurveTo(-0.9, -0.9, 0.85, -0.85);
            ctx.quadraticCurveTo(0.9, 0.9, -0.8, 0.8);
            ctx.fill();
            ctx.strokeStyle = bg;
            ctx.lineWidth = 0.1;
            ctx.beginPath();
            ctx.moveTo(-0.75, 0.75);
            ctx.lineTo(0.5, -0.5);
            ctx.stroke();
            break;
        case "ring":
            ctx.lineWidth = 0.3;
            ctx.beginPath();
            ctx.arc(0, 0.15, 0.62, 0, Math.PI * 2);
            ctx.stroke();
            poly(ctx, [0, -1, 0.3, -0.7, 0, -0.42, -0.3, -0.7]);
            ctx.fill();
            break;
        case "arrow":
            poly(ctx, [-0.9, -0.25, 0.1, -0.25, 0.1, -0.75, 0.95, 0, 0.1, 0.75, 0.1, 0.25, -0.9, 0.25]);
            ctx.fill();
            break;
        case "crown":
            poly(ctx, [-0.9, 0.7, -0.95, -0.55, -0.45, -0.05, 0, -0.85, 0.45, -0.05, 0.95, -0.55, 0.9, 0.7]);
            ctx.fill();
            break;
        case "drop":
            ctx.beginPath();
            ctx.moveTo(0, -1);
            ctx.bezierCurveTo(0.35, -0.45, 0.75, 0, 0.75, 0.3);
            ctx.arc(0, 0.3, 0.75, 0, Math.PI);
            ctx.bezierCurveTo(-0.75, 0, -0.35, -0.45, 0, -1);
            ctx.fill();
            break;
        case "flame":
            ctx.beginPath();
            ctx.moveTo(0, -1);
            ctx.bezierCurveTo(0.9, -0.2, 0.9, 0.95, 0, 0.95);
            ctx.bezierCurveTo(-0.9, 0.95, -0.8, 0, -0.3, -0.35);
            ctx.bezierCurveTo(-0.25, 0, -0.1, 0.05, 0, -1);
            ctx.fill();
            ctx.fillStyle = "#fff2a8";
            ctx.beginPath();
            ctx.moveTo(0, -0.1);
            ctx.bezierCurveTo(0.45, 0.3, 0.4, 0.85, 0, 0.85);
            ctx.bezierCurveTo(-0.4, 0.85, -0.4, 0.4, 0, -0.1);
            ctx.fill();
            break;
        case "key":
            ctx.lineWidth = 0.22;
            ctx.beginPath();
            ctx.arc(-0.45, -0.45, 0.38, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(-0.2, -0.2);
            ctx.lineTo(0.85, 0.85);
            ctx.moveTo(0.5, 0.5);
            ctx.lineTo(0.75, 0.25);
            ctx.moveTo(0.7, 0.7);
            ctx.lineTo(0.95, 0.45);
            ctx.stroke();
            break;
        case "plus":
            poly(ctx, [-0.3, -0.9, 0.3, -0.9, 0.3, -0.3, 0.9, -0.3, 0.9, 0.3, 0.3, 0.3, 0.3, 0.9, -0.3, 0.9, -0.3, 0.3, -0.9, 0.3, -0.9, -0.3, -0.3, -0.3]);
            ctx.fill();
            break;
        case "hex":
            star(ctx, 3, 0.9, 0.9, 0);
            ctx.fill();
            ctx.fillStyle = bg;
            star(ctx, 3, 0.4, 0.4, 0);
            ctx.fill();
            break;
        case "tri":
            poly(ctx, [0, -0.9, 0.95, 0.75, -0.95, 0.75]);
            ctx.fill();
            break;
        case "sun":
            star(ctx, 10, 1, 0.68);
            ctx.fill();
            ctx.fillStyle = bg;
            ctx.beginPath();
            ctx.arc(0, 0, 0.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(0, 0, 0.38, 0, Math.PI * 2);
            ctx.fill();
            break;
        case "cloud":
            ctx.beginPath();
            ctx.arc(-0.45, 0.2, 0.4, 0, Math.PI * 2);
            ctx.arc(0.05, -0.15, 0.55, 0, Math.PI * 2);
            ctx.arc(0.5, 0.25, 0.4, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillRect(-0.45, 0.2, 0.95, 0.4);
            break;
        case "bow":
            poly(ctx, [-0.95, -0.6, 0, 0, -0.95, 0.6]);
            ctx.fill();
            poly(ctx, [0.95, -0.6, 0, 0, 0.95, 0.6]);
            ctx.fill();
            ctx.beginPath();
            ctx.arc(0, 0, 0.22, 0, Math.PI * 2);
            ctx.fill();
            break;
    }
}

function heartShape(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(r, r);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(0, 0.9);
    ctx.bezierCurveTo(-1.1, 0.1, -0.9, -0.9, 0, -0.35);
    ctx.bezierCurveTo(0.9, -0.9, 1.1, 0.1, 0, 0.9);
    ctx.fill();
    ctx.restore();
}

const BACK = "#2a1f5e";
const FACE = "#151a33";

function layout(w: number, h: number) {
    const top = 120;
    const cs = Math.min(960 / w, (1000 - top - 20) / h);
    const ox = (1000 - cs * w) / 2;
    const oy = top + (1000 - top - 20 - cs * h) / 2;
    return { cs, ox, oy };
}

export const memory: SoloGame<MemoryState, MemoryView> = {
    id: "memory",
    label: "Memory pairs",
    kind: "solo",
    timeLimitSec: 180,
    help: "Tap two cards to find pairs · or arrows / swipes move, Space flips · wrong guesses on seen cards cost a heart",
    sounds,

    init(seed) {
        const s: MemoryState = {
            rng: new Rng(seed),
            level: 1,
            cols: 4,
            rows: 4,
            cards: [],
            cursor: 0,
            open: [],
            hideT: 0,
            hearts: HEARTS,
            hurtT: 1e4,
            score: 0,
            matches: 0,
            levelT: 0,
            clearT: -1,
            bonus: 0,
            matchT: 1e4,
            lastMatch: [],
            skipAct: false,
            dead: false,
            deadT: 0,
            fx: [],
        };
        setupLevel(s);
        return s;
    },

    input(s, ev: Input) {
        if (s.dead) return;
        switch (ev.k) {
            case "dir": {
                const [dx, dy] = ev.d === "left" ? [-1, 0] : ev.d === "right" ? [1, 0] : ev.d === "up" ? [0, -1] : [0, 1];
                moveCursor(s, dx, dy);
                s.fx.push("move");
                break;
            }
            case "tap": {
                s.skipAct = true;
                const { cs, ox, oy } = layout(s.cols, s.rows);
                const cx = Math.floor((ev.x - ox) / cs);
                const cy = Math.floor((ev.y - oy) / cs);
                if (cx >= 0 && cy >= 0 && cx < s.cols && cy < s.rows) flip(s, cy * s.cols + cx);
                break;
            }
            case "act":
                if (s.skipAct) s.skipAct = false;
                else flip(s, s.cursor);
                break;
            case "act2":
                flip(s, s.cursor);
                break;
        }
    },

    step(s, dt) {
        for (const c of s.cards) if (c.flipT < 1e4) c.flipT += dt;
        s.hurtT = Math.min(1e4, s.hurtT + dt);
        s.matchT = Math.min(1e4, s.matchT + dt);
        if (s.dead) {
            s.deadT += dt;
            return;
        }
        if (s.clearT >= 0) {
            s.clearT += dt;
            if (s.clearT >= CLEAR_MS) {
                s.level++;
                setupLevel(s);
            }
            return;
        }
        s.levelT += dt;
        if (s.hideT > 0) {
            s.hideT -= dt;
            if (s.hideT <= 0) hideOpen(s);
        }
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => s.score,
    over: (s) => s.dead && s.deadT >= OVER_DELAY,

    view(s) {
        let c = "";
        const f: number[] = [];
        s.cards.forEach((k, i) => {
            c += k.done ? String.fromCharCode(97 + k.sym) : k.up ? String.fromCharCode(65 + k.sym) : "?";
            if (k.flipT < FLIP_MS) f.push(i, Math.round(k.flipT), k.sym);
        });
        return {
            w: s.cols,
            h: s.rows,
            c,
            f,
            cu: s.cursor,
            hp: s.hearts,
            ht: Math.round(Math.min(s.hurtT, 2000)),
            s: s.score,
            lv: s.level,
            mt: s.matchT < 600 ? [s.lastMatch[0]!, s.lastMatch[1]!, Math.round(s.matchT)] : [],
            cb: s.clearT >= 0 ? s.bonus : -1,
            o: s.dead && s.deadT >= OVER_DELAY,
        };
    },

    preview() {
        // 4x4: a few matched, two face up, the rest hidden.
        return {
            w: 4,
            h: 4,
            c: "?b?A??h??b??h?D?",
            f: [],
            cu: 6,
            hp: 4,
            ht: 2000,
            s: 1450,
            lv: 1,
            mt: [],
            cb: -1,
            o: false,
        };
    },

    render(ctx, v, { t, tile, av }) {
        clear(ctx, "#0a0b1e");
        const hurt = v.ht < 400;
        if (hurt && !tile) {
            ctx.fillStyle = `rgba(255,40,80,${0.25 * (1 - v.ht / 400)})`;
            ctx.fillRect(0, 0, 1000, 1000);
        }

        // HUD
        text(ctx, `LV ${v.lv}`, 30, 60, 34, "#9f8cff", "left");
        text(ctx, String(v.s), 500, 60, 46, "#ffffff", "center", tile ? 0 : 10);
        for (let i = 0; i < HEARTS; i++) {
            const x = 950 - i * 56;
            const shake = hurt && i === v.hp ? Math.sin(t / 25) * 6 : 0;
            heartShape(ctx, x + shake, 58, 24, i < v.hp ? "#ff3d6e" : "#3a2a4a");
        }

        const { cs, ox, oy } = layout(v.w, v.h);
        const pad = cs * 0.07;
        const flips = new Map<number, [number, number]>();
        for (let i = 0; i + 2 < v.f.length; i += 3) flips.set(v.f[i]!, [v.f[i + 1]!, v.f[i + 2]!]);
        const sparkle = v.mt.length ? v.mt : null;

        for (let i = 0; i < v.c.length; i++) {
            const ch = v.c[i]!;
            const x = ox + (i % v.w) * cs + pad;
            const y = oy + Math.floor(i / v.w) * cs + pad;
            const sz = cs - pad * 2;
            const code = ch.charCodeAt(0);
            const done = code >= 97;
            let sym = ch === "?" ? -1 : done ? code - 97 : code - 65;
            let sx = 1; // horizontal squash for the flip
            const fl = flips.get(i);
            if (fl) {
                const p = fl[0] / FLIP_MS;
                sx = Math.abs(Math.cos(p * Math.PI));
                // First half shows the old face.
                if (p < 0.5) sym = sym >= 0 ? -1 : fl[1];
            }
            let lift = 1;
            if (sparkle && (sparkle[0] === i || sparkle[1] === i)) lift = 1 + 0.12 * Math.sin((sparkle[2]! / 600) * Math.PI);
            const w = sz * sx * lift;
            const hgt = sz * lift;
            const cx = x + sz / 2;
            const cy = y + sz / 2;
            ctx.save();
            ctx.translate(cx, cy);
            if (sym < 0 && av) {
                // Card back in the player's badge: its pattern, edged in the pattern color.
                if (tile) {
                    ctx.fillStyle = AVATAR_COLORS[av.bg] ?? BACK;
                    ctx.fillRect(-w / 2, -hgt / 2, w, hgt);
                } else {
                    ctx.fillStyle = avatarFill(ctx, av, Math.max(8, Math.round(sz / 16) * 4));
                    roundRect(ctx, -w / 2, -hgt / 2, w, hgt, sz * 0.1);
                    ctx.fill();
                    ctx.strokeStyle = av.pat ? avatarAccent(av) : "rgba(255,255,255,0.35)";
                    ctx.lineWidth = 5;
                    ctx.stroke();
                    if (!av.pat && w > 20) {
                        // A solid badge gets a faint diamond so the back still reads as a card back.
                        ctx.scale(sx, 1);
                        ctx.fillStyle = "rgba(0,0,0,0.22)";
                        poly(ctx, [0, -sz * 0.28, sz * 0.2, 0, 0, sz * 0.28, -sz * 0.2, 0]);
                        ctx.fill();
                    }
                }
            } else if (sym < 0) {
                // Card back: violet with a small diamond lattice.
                ctx.fillStyle = BACK;
                if (tile) ctx.fillRect(-w / 2, -hgt / 2, w, hgt);
                else {
                    roundRect(ctx, -w / 2, -hgt / 2, w, hgt, sz * 0.1);
                    ctx.fill();
                    ctx.strokeStyle = "#5c48c9";
                    ctx.lineWidth = 4;
                    ctx.stroke();
                    if (w > 20) {
                        ctx.scale(sx, 1);
                        ctx.fillStyle = "#3b2d85";
                        poly(ctx, [0, -sz * 0.28, sz * 0.2, 0, 0, sz * 0.28, -sz * 0.2, 0]);
                        ctx.fill();
                        circle(ctx, 0, 0, sz * 0.06, "#7a66ff");
                    }
                }
            } else {
                const col = SYM_COLORS[sym]!;
                ctx.fillStyle = done ? "#10131f" : FACE;
                if (tile) ctx.fillRect(-w / 2, -hgt / 2, w, hgt);
                else {
                    if (done) ctx.globalAlpha = 0.55;
                    roundRect(ctx, -w / 2, -hgt / 2, w, hgt, sz * 0.1);
                    ctx.fill();
                    ctx.strokeStyle = col;
                    ctx.lineWidth = 4;
                    ctx.stroke();
                }
                ctx.scale(sx * lift * sz * 0.34, lift * sz * 0.34);
                drawSymbol(ctx, SYMBOLS[sym]!, col, done ? "#10131f" : FACE);
            }
            ctx.restore();
            if (sparkle && sparkle[0] === i && !tile) {
                // Sparks burst out of the matched pair.
                for (const k of [sparkle[0], sparkle[1]]) {
                    const kx = ox + (k! % v.w) * cs + cs / 2;
                    const ky = oy + Math.floor(k! / v.w) * cs + cs / 2;
                    const r = cs * (0.3 + (sparkle[2]! / 600) * 0.5);
                    for (let a = 0; a < 8; a++) {
                        const ang = (a * Math.PI) / 4 + sparkle[2]! / 400;
                        circle(ctx, kx + Math.cos(ang) * r, ky + Math.sin(ang) * r, 6 * (1 - sparkle[2]! / 600) + 1, "#ffffff");
                    }
                }
            }
        }

        // Cursor (keyboard / swipe users)
        if (!tile && v.cb < 0 && !v.o) {
            const x = ox + (v.cu % v.w) * cs;
            const y = oy + Math.floor(v.cu / v.w) * cs;
            ctx.strokeStyle = `rgba(255,255,255,${0.6 + 0.4 * Math.sin(t / 150)})`;
            ctx.lineWidth = 6;
            roundRect(ctx, x + 3, y + 3, cs - 6, cs - 6, cs * 0.12);
            ctx.stroke();
        }

        if (v.cb >= 0) {
            ctx.fillStyle = "rgba(10,8,30,0.8)";
            ctx.fillRect(0, 380, 1000, 240);
            text(ctx, "LEVEL CLEAR!", 500, 455, 58, "#4ddc6a", "center", tile ? 0 : 20);
            text(ctx, `BONUS +${v.cb}`, 500, 545, 38, "#ffd23f");
        }
        if (v.o) {
            ctx.fillStyle = "rgba(10,8,30,0.8)";
            ctx.fillRect(0, 380, 1000, 240);
            text(ctx, "GAME OVER", 500, 455, 64, "#ff3d6e", "center", tile ? 0 : 14 + 10 * Math.sin(t / 200));
            text(ctx, `SCORE ${v.s}`, 500, 545, 36, "#ffffff");
        }
    },
};
