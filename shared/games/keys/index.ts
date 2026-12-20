// Four-lane rhythm game. Tiles slide down a neon highway to a glowing hit line; press the
// lane as a tile reaches it. Every hit plays that tile's melody note, so the player
// performs the song. Long tiles must be held. Hits refill the life meter, misses and wrong
// presses drain it; the run ends when it is empty. Songs come round again and again, each
// time faster and with extra tiles (placed from the seed, so everyone gets the same chart).
//
// Time is real elapsed milliseconds (step dt). Charts are built in real ms per loop.
import { AVATAR_COLORS, avatarAccent, drawAvatar } from "../../avatar";
import { roundRect, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { Input, SoloGame, SoundTable } from "../../types";
import { MELODIES, PITCHES, SONGS } from "./songs";

// ------------------------------------------------------------------ tuning

/** Judgement windows, +/- ms from the tile's time. */
export const WIN_PERFECT = 45;
export const WIN_GREAT = 90;
export const WIN_GOOD = 135;
export const LIFE_MAX = 100;
export const MISS_LIFE = 10;
export const WRONG_LIFE = 4;
export const BREAK_LIFE = 6;
const HIT_LIFE = [0, 3, 2, 1];
const HIT_SCORE = [0, 300, 200, 100];
/** A hold released this close to its end still counts as completed. */
export const HOLD_TOL = 120;
/** A melody note at least this long (ms at loop speed 1) becomes a hold tile. */
const HOLD_MIN_MS = 900;
/** Extra tiles never come closer than this to their neighbours (real ms). */
const MIN_GAP = 170;
export const JT_MAX = 600;
const MAX_VIS = 24;
const SCORE_MAX = 1e9;

/** Tempo multiplier for a loop: rises 6% a loop up to 1.6x. */
export function speedOf(loop: number): number {
    return Math.min(1.6, 1 + 0.06 * Math.max(0, loop));
}

/** How far ahead (ms) tiles appear: shorter (faster scroll) on later loops. */
export function lookOf(loop: number): number {
    return Math.round(1600 / (1 + 0.08 * Math.min(10, Math.max(0, loop))));
}

/** Chance per gap of an extra tile. */
function densityOf(loop: number): number {
    return loop <= 0 ? 0 : Math.min(0.6, 0.05 + 0.1 * loop);
}

export const mult = (combo: number) => Math.min(4, 1 + Math.floor(combo / 10));

// ------------------------------------------------------------------ state

export const St = { Pending: 0, Holding: 1, Done: 2, Dead: 3 } as const;
export type St = (typeof St)[keyof typeof St];

export interface Note {
    /** Absolute time (ms since the run started). */
    t: number;
    lane: number;
    /** Hold length in ms (0 = tap tile). */
    len: number;
    /** MIDI pitch played on a hit. */
    p: number;
    st: St;
    /** What is holding it: 0 a key, 1 the finger / mouse. */
    by: number;
}

interface Seg {
    song: number;
    loop: number;
    /** Time the HUD switches to this loop. */
    sw: number;
    /** Time of the song's first beat. */
    t0: number;
    speed: number;
}

export interface KeysState {
    seed: number;
    t: number;
    notes: Note[];
    segs: Seg[];
    /** Next loop to build, and when it may switch in. */
    nextLoop: number;
    nextSw: number;
    order: number[];
    life: number;
    combo: number;
    best: number;
    score: number;
    j: number;
    jl: number;
    jt: number;
    /** Lanes held by keys (bits) and the lane under the finger (-1 none). */
    keys: number;
    finger: number;
    dead: boolean;
    lastThud: number;
    lastSeg: number;
    hits: number;
    misses: number;
    fx: string[];
}

export interface KeysView {
    sg: number; // song id
    lp: number; // loop number (0-based)
    st: number; // song time ms (negative before its first beat)
    n: number[]; // visible tiles: lane, ms until the hit line, hold ms, state (0 waiting, 1 held, 2 missed)
    hp: number; // life 0..100
    c: number; // combo
    s: number; // score
    j: number; // last judgement: 0 none, 1 perfect, 2 great, 3 good, 4 miss
    jl: number; // its lane
    jt: number; // ms since it
    k: number; // lanes pressed (bits)
}

// ------------------------------------------------------------------ chart

/** Lane path from the melody's contour: up moves right, down moves left, leaps move two. */
function laneFor(prev: number, dp: number): number {
    if (dp === 0) return prev;
    const step = Math.sign(dp) * (Math.abs(dp) >= 5 ? 2 : 1);
    let l = prev + step;
    if (l > 3) l = Math.max(0, prev - 1);
    if (l < 0) l = Math.min(3, prev + 1);
    return l;
}

/** Build one loop's tiles (absolute times from t0). Deterministic from seed + loop. */
export function buildChart(seed: number, song: number, loop: number, t0: number): Note[] {
    const mel = MELODIES[song]!;
    const s = SONGS[song]!;
    const speed = speedOf(loop);
    const stepMs = 60000 / s.bpm / 4;
    const rng = new Rng((seed ^ Math.imul(loop + 1, 0x9e3779b1)) >>> 0);
    const mirror = loop > 0 && rng.next() < 0.5;
    const shift = loop > 0 ? rng.int(2) : 0;
    const dens = densityOf(loop);
    const out: Note[] = [];
    let lane = 1 + shift;
    let prevP = -1;
    for (let i = 0; i < mel.notes.length; i++) {
        const m = mel.notes[i]!;
        if (prevP >= 0) lane = laneFor(lane, m.p - prevP);
        prevP = m.p;
        const dur = m.len * stepMs;
        const t = t0 + (m.step * stepMs) / speed;
        const len = dur >= HOLD_MIN_MS ? Math.round((dur * 0.7) / speed) : 0;
        out.push({ t: Math.round(t), lane: mirror ? 3 - lane : lane, len, p: m.p, st: St.Pending, by: 0 });
        // Extra tile in the gap after a tap tile (later loops).
        const nx = mel.notes[i + 1];
        if (dens > 0 && nx && len === 0) {
            const gap = ((nx.step - m.step) * stepMs) / speed;
            const roll = rng.next();
            const l2 = rng.int(3);
            if (gap >= 2 * MIN_GAP && roll < dens) {
                const prevLane = out[out.length - 1]!.lane;
                const xl = l2 >= prevLane ? l2 + 1 : l2;
                out.push({ t: Math.round(t + gap / 2), lane: xl, len: 0, p: m.p, st: St.Pending, by: 0 });
            }
        }
    }
    return out;
}

function chartEnd(notes: Note[]): number {
    let e = 0;
    for (const n of notes) e = Math.max(e, n.t + n.len);
    return e;
}

/** Song order: the first song always opens (the backing track matches it), then a seeded shuffle. */
function orderFor(seed: number): number[] {
    const rest = SONGS.map((_, i) => i).slice(1);
    new Rng(seed ^ 0x5eed).shuffle(rest);
    return [0, ...rest];
}

function addLoop(s: KeysState) {
    const loop = s.nextLoop;
    const song = s.order[loop % s.order.length]!;
    const sw = s.nextSw;
    const t0 = sw + lookOf(loop) + (loop === 0 ? 900 : 400);
    const notes = buildChart(s.seed, song, loop, t0);
    for (const n of notes) s.notes.push(n);
    s.segs.push({ song, loop, sw, t0, speed: speedOf(loop) });
    if (s.segs.length > 3) s.segs.shift();
    s.nextLoop++;
    s.nextSw = chartEnd(notes) + 250;
}

export function initState(seed: number): KeysState {
    const s: KeysState = {
        seed: seed >>> 0,
        t: 0,
        notes: [],
        segs: [],
        nextLoop: 0,
        nextSw: 0,
        order: orderFor(seed >>> 0),
        life: LIFE_MAX,
        combo: 0,
        best: 0,
        score: 0,
        j: 0,
        jl: 0,
        jt: JT_MAX,
        keys: 0,
        finger: -1,
        dead: false,
        lastThud: -1e9,
        lastSeg: 0,
        hits: 0,
        misses: 0,
        fx: [],
    };
    addLoop(s);
    return s;
}

function curSeg(s: KeysState): Seg {
    let g = s.segs[0]!;
    for (const x of s.segs) if (x.sw <= s.t) g = x;
    return g;
}

// ------------------------------------------------------------------ rules

function judge(s: KeysState, j: number, lane: number) {
    s.j = j;
    s.jl = lane;
    s.jt = 0;
}

function thud(s: KeysState) {
    if (s.t - s.lastThud >= 60) {
        s.fx.push("thud");
        s.lastThud = s.t;
    }
}

function hurt(s: KeysState, amount: number) {
    s.life = Math.max(0, s.life - amount);
    s.combo = 0;
    thud(s);
    if (s.life <= 0 && !s.dead) {
        s.dead = true;
        s.keys = 0;
        s.finger = -1;
        s.fx.push("over");
    }
}

function addScore(s: KeysState, pts: number) {
    s.score = Math.min(SCORE_MAX, s.score + pts);
}

/** A lane was pressed (key or finger). by: 0 key, 1 finger. */
export function press(s: KeysState, lane: number, by: number) {
    if (s.dead) return;
    let hit: Note | null = null;
    for (const n of s.notes) {
        if (n.t - s.t > WIN_GOOD) break; // sorted enough: later loops come after
        if (n.st !== St.Pending || n.lane !== lane) continue;
        if (Math.abs(n.t - s.t) <= WIN_GOOD && (!hit || n.t < hit.t)) hit = n;
    }
    if (!hit) {
        judge(s, 4, lane);
        hurt(s, WRONG_LIFE);
        return;
    }
    const off = Math.abs(hit.t - s.t);
    const j = off <= WIN_PERFECT ? 1 : off <= WIN_GREAT ? 2 : 3;
    judge(s, j, lane);
    s.combo = Math.min(1e6, s.combo + 1);
    s.best = Math.max(s.best, s.combo);
    s.hits++;
    s.life = Math.min(LIFE_MAX, s.life + HIT_LIFE[j]!);
    addScore(s, HIT_SCORE[j]! * mult(s.combo));
    s.fx.push(`n${hit.p}`);
    if (hit.len > 0) {
        hit.st = St.Holding;
        hit.by = by;
    } else hit.st = St.Done;
}

function finishHold(s: KeysState, n: Note) {
    n.st = St.Done;
    addScore(s, Math.round(n.len / 10) * mult(s.combo));
}

/** A key or the finger let go: holds it was keeping end here. */
export function release(s: KeysState, lane: number, by: number) {
    if (s.dead) return;
    for (const n of s.notes) {
        if (n.st !== St.Holding || n.by !== by || (by === 0 && n.lane !== lane)) continue;
        if (s.t >= n.t + n.len - HOLD_TOL) finishHold(s, n);
        else {
            n.st = St.Dead;
            s.misses++;
            judge(s, 4, n.lane);
            hurt(s, BREAK_LIFE);
        }
    }
}

const LANE_OF: Record<string, number> = { left: 0, down: 1, up: 2, right: 3 };

/** Finger x (0..1000) to a lane: the highway's lanes, widened to the screen edges. */
export function laneAt(x: number): number {
    return Math.max(0, Math.min(3, Math.floor((x - 140) / 180)));
}

function stepState(s: KeysState, dt: number) {
    dt = Math.max(0, Math.min(50, Number.isFinite(dt) ? dt : 0));
    s.jt = Math.min(JT_MAX, s.jt + dt);
    if (s.dead) return;
    s.t += dt;
    while (s.nextSw < s.t + 3000) addLoop(s);
    const seg = curSeg(s);
    if (seg.loop !== s.lastSeg) {
        s.lastSeg = seg.loop;
        s.fx.push("up");
    }
    let prune = false;
    for (const n of s.notes) {
        if (n.t > s.t) break;
        if (n.st === St.Holding && s.t >= n.t + n.len) finishHold(s, n);
        else if (n.st === St.Pending && s.t - n.t > WIN_GOOD) {
            n.st = St.Dead;
            s.misses++;
            judge(s, 4, n.lane);
            hurt(s, MISS_LIFE);
            if (s.dead) break;
        }
        if (n.st === St.Done || (n.st === St.Dead && n.t + n.len < s.t - 400)) prune = true;
    }
    if (prune) s.notes = s.notes.filter((n) => !(n.st === St.Done || (n.st === St.Dead && n.t + n.len < s.t - 400)));
}

function buildView(s: KeysState): KeysView {
    const seg = curSeg(s);
    const look = lookOf(seg.loop);
    const n: number[] = [];
    for (const x of s.notes) {
        if (n.length >= MAX_VIS * 4) break;
        let d = x.t - s.t;
        if (d > look) break;
        let len = x.len;
        let st = 0;
        if (x.st === St.Done) continue;
        if (x.st === St.Holding) {
            len = Math.max(0, x.t + x.len - s.t);
            d = 0;
            st = 1;
        } else if (x.st === St.Dead) st = 2;
        if (d + len < -300) continue;
        if (d < -300) {
            len -= -300 - d;
            d = -300;
        }
        n.push(x.lane, Math.round(d), Math.max(0, Math.min(4000, Math.round(len))), st);
    }
    const r = Math.round;
    return {
        sg: seg.song,
        lp: Math.min(9999, seg.loop),
        st: Math.max(-4000, Math.min(60000, r(s.t - seg.t0))),
        n,
        hp: Math.max(0, Math.min(LIFE_MAX, r(s.life))),
        c: Math.min(1e6, s.combo),
        s: Math.min(SCORE_MAX, r(s.score)),
        j: s.j,
        jl: s.jl,
        jt: Math.max(0, Math.min(JT_MAX, r(s.jt))),
        k: (s.keys | (s.finger >= 0 ? 1 << s.finger : 0)) & 15,
    };
}

// ------------------------------------------------------------------ sounds

const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

const sounds: SoundTable = {
    thud: [
        { f: 140, to: 50, d: 0.14, w: "sine", v: 0.35 },
        { f: 400, to: 120, d: 0.06, noise: true, v: 0.12 },
    ],
    up: [
        { f: 523, d: 0.07, w: "square", v: 0.08 },
        { f: 784, d: 0.07, w: "square", v: 0.08, at: 0.07 },
        { f: 1047, d: 0.12, w: "triangle", v: 0.12, at: 0.14 },
    ],
    over: [
        { f: 392, to: 98, d: 0.6, w: "sawtooth", v: 0.12 },
        { f: 800, to: 100, d: 0.5, noise: true, v: 0.15 },
    ],
};
// One bright, quickly fading "key" per melody pitch.
for (const p of PITCHES) {
    sounds[`n${p}`] = [
        { f: hz(p), d: 0.45, w: "triangle", v: 0.28 },
        { f: hz(p) * 2, d: 0.12, w: "square", v: 0.035 },
    ];
}

// ------------------------------------------------------------------ drawing

const LANE_COL = ["#2ef2ff", "#ff3df0", "#ffe53d", "#5dff8a"];
const LANE_DIM = ["#0e4b57", "#571452", "#574d10", "#14572c"];
const JUDGE = ["", "PERFECT", "GREAT", "GOOD", "MISS"];
const JUDGE_COL = ["#fff", "#7dfcff", "#8dff7a", "#ffd23d", "#ff4d6a"];
const HIT_Y = 830;
const TOP_Y = 160;
const LW = 180; // lane width at the hit line
const SHRINK = 0.5; // width lost at the far end
const BOT_F = -0.22; // the highway runs a little past the hit line

const cl = (x: unknown, lo: number, hi: number) => {
    const n = typeof x === "number" && Number.isFinite(x) ? x : lo;
    return n < lo ? lo : n > hi ? hi : n;
};
const yOf = (f: number) => HIT_Y - f * (HIT_Y - TOP_Y);
const scOf = (f: number) => 1 - SHRINK * f;
const xOf = (lane: number, f: number) => 500 + (lane - 1.5) * LW * scOf(f);

/** A quad spanning a lane between depths f0 (near) and f1 (far), `w` = fraction of lane width. */
function laneQuad(ctx: CanvasRenderingContext2D, lane: number, f0: number, f1: number, w: number) {
    const h0 = (LW * scOf(f0) * w) / 2;
    const h1 = (LW * scOf(f1) * w) / 2;
    const x0 = xOf(lane, f0);
    const x1 = xOf(lane, f1);
    ctx.beginPath();
    ctx.moveTo(x0 - h0, yOf(f0));
    ctx.lineTo(x0 + h0, yOf(f0));
    ctx.lineTo(x1 + h1, yOf(f1));
    ctx.lineTo(x1 - h1, yOf(f1));
    ctx.closePath();
}

/** Arrow pointing the lane's key direction (left, down, up, right). */
function arrow(ctx: CanvasRenderingContext2D, lane: number, x: number, y: number, r: number) {
    const a = [Math.PI, Math.PI / 2, -Math.PI / 2, 0][lane]!;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(-r * 0.4, -r * 0.8);
    ctx.lineTo(-r * 0.4, -r * 0.3);
    ctx.lineTo(-r, -r * 0.3);
    ctx.lineTo(-r, r * 0.3);
    ctx.lineTo(-r * 0.4, r * 0.3);
    ctx.lineTo(-r * 0.4, r * 0.8);
    ctx.closePath();
    ctx.restore();
}

function renderView(ctx: CanvasRenderingContext2D, v: KeysView, opts: { t: number; tile: boolean; av?: { bg: number; fg: number; pat: number } }) {
    const { tile, av } = opts;
    const sg = Math.round(cl(v.sg, 0, SONGS.length - 1));
    const lp = Math.round(cl(v.lp, 0, 9999));
    const st = cl(v.st, -4000, 60000);
    const hp = cl(v.hp, 0, LIFE_MAX);
    const combo = Math.round(cl(v.c, 0, 1e6));
    const score = Math.round(cl(v.s, 0, SCORE_MAX));
    const j = Math.round(cl(v.j, 0, 4));
    const jl = Math.round(cl(v.jl, 0, 3));
    const jt = cl(v.jt, 0, JT_MAX);
    const k = Math.round(cl(v.k, 0, 15));
    const song = SONGS[sg]!;
    const speed = speedOf(lp);
    const look = lookOf(lp);
    const beatMs = 60000 / song.bpm / speed;
    const beat = st / beatMs;
    const pulse = st >= 0 ? Math.pow(1 - (beat - Math.floor(beat)), 3) : 0;
    const lineCol = av ? (AVATAR_COLORS[av.bg] ?? "#ffffff") : "#ffffff";
    const acc0 = av ? avatarAccent(av) : "#2ef2ff";
    const lineAcc = acc0 === "#000000" ? "#ffffff" : acc0;

    // Background
    if (tile) {
        ctx.fillStyle = "#0a0420";
        ctx.fillRect(0, 0, 1000, 1000);
    } else {
        const g = ctx.createLinearGradient(0, 0, 0, 1000);
        g.addColorStop(0, "#05010f");
        g.addColorStop(0.55, "#1a0838");
        g.addColorStop(1, "#08021a");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 1000, 1000);
        // Horizon glow that thumps on the beat.
        ctx.globalAlpha = 0.12 + 0.18 * pulse;
        ctx.fillStyle = "#b03cff";
        ctx.fillRect(0, TOP_Y - 30, 1000, 24);
        ctx.globalAlpha = 1;
    }

    // Highway
    ctx.beginPath();
    ctx.moveTo(500 - 2 * LW * scOf(1), yOf(1));
    ctx.lineTo(500 + 2 * LW * scOf(1), yOf(1));
    ctx.lineTo(500 + 2 * LW * scOf(BOT_F), yOf(BOT_F));
    ctx.lineTo(500 - 2 * LW * scOf(BOT_F), yOf(BOT_F));
    ctx.closePath();
    ctx.fillStyle = "rgba(14,4,34,0.92)";
    ctx.fill();
    for (let l = 0; l < 4; l++) {
        if (k & (1 << l)) {
            laneQuad(ctx, l, 0, 1, 1);
            ctx.fillStyle = LANE_COL[l]!;
            ctx.globalAlpha = 0.12;
            ctx.fill();
            ctx.globalAlpha = 1;
        }
    }
    ctx.strokeStyle = "#6a2bd6";
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let l = 0; l <= 4; l++) {
        const xl = (f: number) => 500 + (l - 2) * LW * scOf(f);
        ctx.moveTo(xl(BOT_F), yOf(BOT_F));
        ctx.lineTo(xl(1), yOf(1));
    }
    ctx.stroke();
    // Beat lines scrolling toward the hit line.
    if (!tile && beatMs > 1) {
        ctx.strokeStyle = "rgba(160,90,255,0.35)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        const first = Math.ceil(beat);
        for (let b = first, i = 0; i < 16; b++, i++) {
            const f = (b * beatMs - st) / look;
            if (f > 1) break;
            ctx.moveTo(500 - 2 * LW * scOf(f), yOf(f));
            ctx.lineTo(500 + 2 * LW * scOf(f), yOf(f));
        }
        ctx.stroke();
    }

    // Tiles (far ones first)
    const n = Array.isArray(v.n) ? v.n : [];
    const cnt = Math.min(MAX_VIS, Math.floor(n.length / 4));
    for (let i = cnt - 1; i >= 0; i--) {
        const lane = Math.round(cl(n[i * 4], 0, 3));
        const d = cl(n[i * 4 + 1], -300, 4000);
        const len = cl(n[i * 4 + 2], 0, 4000);
        const s = Math.round(cl(n[i * 4 + 3], 0, 2));
        const f0 = Math.max(BOT_F, d / look);
        const f1 = Math.min(1, (d + len) / look);
        const col = s === 2 ? "#4a4458" : LANE_COL[lane]!;
        if (f0 > 1) continue;
        if (len > 0 && f1 > f0) {
            laneQuad(ctx, lane, f0, f1, 0.42);
            ctx.fillStyle = s === 2 ? "#2c2838" : LANE_DIM[lane]!;
            ctx.fill();
            laneQuad(ctx, lane, f0, f1, 0.16);
            ctx.fillStyle = col;
            ctx.globalAlpha = s === 1 ? 0.5 + 0.5 * pulse : 0.7;
            ctx.fill();
            ctx.globalAlpha = 1;
        }
        // Head tile (a held tile's head sits on the hit line)
        const fh = Math.min(1, f0 + 32 / (HIT_Y - TOP_Y));
        laneQuad(ctx, lane, f0, fh, 0.86);
        if (!tile && s !== 2) {
            ctx.shadowColor = col;
            ctx.shadowBlur = 18;
        }
        ctx.fillStyle = col;
        ctx.fill();
        ctx.shadowBlur = 0;
        if (!tile) {
            laneQuad(ctx, lane, (f0 + fh) / 2, fh, 0.7);
            ctx.fillStyle = "rgba(255,255,255,0.45)";
            ctx.fill();
        }
    }

    // Hit line in the player's badge colors
    const x0 = 500 - 2 * LW;
    if (!tile) {
        ctx.shadowColor = lineCol;
        ctx.shadowBlur = 20 + 20 * pulse;
    }
    ctx.fillStyle = lineCol;
    ctx.fillRect(x0 - 10, HIT_Y - 5, 4 * LW + 20, 10);
    ctx.shadowBlur = 0;
    ctx.fillStyle = lineAcc;
    for (let x = x0; x < x0 + 4 * LW; x += 45) ctx.fillRect(x + 8, HIT_Y - 2, 22, 4);
    // Receptors
    for (let l = 0; l < 4; l++) {
        const cx = xOf(l, 0);
        const on = (k & (1 << l)) !== 0;
        roundRect(ctx, cx - 62, HIT_Y - 34, 124, 68, 14);
        ctx.lineWidth = on ? 6 : 3;
        ctx.strokeStyle = on ? LANE_COL[l]! : lineCol;
        ctx.stroke();
        arrow(ctx, l, cx, HIT_Y + 72, 22);
        ctx.fillStyle = on ? LANE_COL[l]! : "rgba(255,255,255,0.3)";
        ctx.fill();
    }
    if (av) {
        drawAvatar(ctx, av, x0 - 60, HIT_Y, 34);
        drawAvatar(ctx, av, x0 + 4 * LW + 60, HIT_Y, 34);
    }

    // Sparks
    if (j >= 1 && j <= 3 && jt < 350) {
        const cx = xOf(jl, 0);
        const a = 1 - jt / 350;
        const rad = 30 + jt * 0.45;
        const rays = tile ? 6 : 12;
        ctx.strokeStyle = j === 1 ? "#ffffff" : LANE_COL[jl]!;
        ctx.globalAlpha = a;
        ctx.lineWidth = tile ? 6 : 4;
        ctx.beginPath();
        for (let i = 0; i < rays; i++) {
            const ang = (i / rays) * Math.PI * 2 + jl;
            ctx.moveTo(cx + Math.cos(ang) * rad * 0.6, HIT_Y + Math.sin(ang) * rad * 0.6);
            ctx.lineTo(cx + Math.cos(ang) * rad, HIT_Y + Math.sin(ang) * rad);
        }
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, HIT_Y, rad * 0.8, 0, Math.PI * 2);
        ctx.strokeStyle = LANE_COL[jl]!;
        ctx.stroke();
        ctx.globalAlpha = 1;
    } else if (j === 4 && jt < 300) {
        const cx = xOf(jl, 0);
        ctx.globalAlpha = 1 - jt / 300;
        ctx.strokeStyle = "#ff4d6a";
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(cx - 30, HIT_Y - 30);
        ctx.lineTo(cx + 30, HIT_Y + 30);
        ctx.moveTo(cx + 30, HIT_Y - 30);
        ctx.lineTo(cx - 30, HIT_Y + 30);
        ctx.stroke();
        ctx.globalAlpha = 1;
    }

    // Judgement and combo
    if (j > 0 && jt < JT_MAX) {
        const pop = jt < 80 ? 1 + (80 - jt) / 200 : 1;
        ctx.globalAlpha = jt < 400 ? 1 : 1 - (jt - 400) / 200;
        text(ctx, JUDGE[j]!, 500, 690, Math.round(40 * pop), JUDGE_COL[j]!, "center", tile ? 0 : 16);
        ctx.globalAlpha = 1;
    }
    if (combo >= 2) {
        const m = mult(combo);
        text(ctx, String(combo), 500, 420, tile ? 90 : 80, m >= 4 ? "#ffe53d" : "#ffffff", "center", tile ? 0 : 20);
        text(ctx, m > 1 ? `COMBO  x${m}` : "COMBO", 500, 490, 24, LANE_COL[m - 1]!, "center");
    }

    // HUD: score, song, life
    text(ctx, String(score), 30, 44, tile ? 48 : 34, "#ffffff", "left");
    if (!tile) {
        text(ctx, song.title, 970, 36, 20, "#c9a6ff", "right");
        text(ctx, `LOOP ${lp + 1}  x${speed.toFixed(2)}`, 970, 66, 16, "#8a6ac9", "right");
    }
    const lifeW = 940;
    ctx.fillStyle = "#1d1236";
    ctx.fillRect(30, 92, lifeW, 22);
    ctx.fillStyle = hp > 50 ? "#5dff8a" : hp > 25 ? "#ffe53d" : "#ff4d6a";
    ctx.fillRect(30, 92, (lifeW * hp) / LIFE_MAX, 22);
    ctx.strokeStyle = "#6a2bd6";
    ctx.lineWidth = 2;
    ctx.strokeRect(30, 92, lifeW, 22);

    // Intro / next-loop banner
    if (st < 0 && hp > 0) {
        text(ctx, lp === 0 ? "GET READY" : `LOOP ${lp + 1}`, 500, 290, 44, "#ffffff", "center", tile ? 0 : 18);
        text(ctx, lp === 0 ? song.title : `${song.title}  FASTER!`, 500, 350, 22, "#c9a6ff", "center");
    }
    if (hp <= 0) {
        ctx.fillStyle = "rgba(0,0,0,0.6)";
        ctx.fillRect(0, 0, 1000, 1000);
        text(ctx, "GAME OVER", 500, 450, 64, "#ff4d6a", "center", tile ? 0 : 24);
        text(ctx, `SCORE ${score}`, 500, 540, 26, "#ffffff", "center");
    }
    if (!tile) scanlines(ctx, 0.08);
}

// ------------------------------------------------------------------ game

let previewCache: KeysView | null = null;

/** Press every tile exactly on time for `ms` (used by preview and tests). */
export function autoPlay(s: KeysState, ms: number, dt = 16) {
    for (let e = 0; e < ms && !s.dead; e += dt) {
        keys.step(s, dt);
        for (const n of s.notes) {
            if (n.t > s.t) break;
            if (n.st === St.Pending && s.t - n.t < dt) {
                keys.input(s, { k: "dir", d: (["left", "down", "up", "right"] as const)[n.lane]!, src: "key" });
                if (n.len === 0) keys.input(s, { k: "dirUp", d: (["left", "down", "up", "right"] as const)[n.lane]! });
            }
        }
        // Let go of keys whose holds have finished.
        for (let l = 0; l < 4; l++) {
            if (!(s.keys & (1 << l))) continue;
            if (!s.notes.some((n) => n.st === St.Holding && n.lane === l)) keys.input(s, { k: "dirUp", d: (["left", "down", "up", "right"] as const)[l]! });
        }
    }
}

export const keys: SoloGame<KeysState, KeysView> = {
    id: "keys",
    label: "Neon keys",
    kind: "solo",
    timeLimitSec: 180,
    help: "Arrows (or tap the lane) as tiles hit the line · hold long tiles",
    sounds,

    init: initState,

    input(s, ev: Input) {
        switch (ev.k) {
            case "dir": {
                if (ev.src !== "key") return; // swipes come with trace, which already pressed
                const l = LANE_OF[ev.d];
                if (l === undefined || s.dead) return;
                if (s.keys & (1 << l)) return; // still down
                s.keys |= 1 << l;
                press(s, l, 0);
                return;
            }
            case "dirUp": {
                const l = LANE_OF[ev.d];
                if (l === undefined) return;
                s.keys &= ~(1 << l);
                release(s, l, 0);
                return;
            }
            case "trace": {
                if (!Number.isFinite(ev.x) || s.dead) return;
                if (ev.s === 0) {
                    const l = laneAt(ev.x);
                    s.finger = l;
                    press(s, l, 1);
                } else if (ev.s === 2) {
                    s.finger = -1;
                    release(s, 0, 1);
                }
                return;
            }
        }
    },

    step: stepState,

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => Math.min(SCORE_MAX, Math.round(s.score)),
    over: (s) => s.dead,
    view: buildView,

    preview() {
        if (previewCache) return { ...previewCache, n: previewCache.n.slice() };
        const s = initState(2026);
        autoPlay(s, 116500); // the opening song, back again and faster, with a hold tile in view
        s.jt = 90;
        s.j = 1;
        s.keys = 0;
        s.finger = 2;
        previewCache = buildView(s);
        return { ...previewCache, n: previewCache.n.slice() };
    },

    render(ctx, v, opts) {
        renderView(ctx, v, opts);
    },
};
