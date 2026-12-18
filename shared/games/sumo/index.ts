// Bumper sumo: discs on a round island that shrinks during each heat. Shove the
// others into the sea; the last one standing wins the heat. Several heats per round.
import { circle, clear, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { drawAvatar } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeAv, badgeColor, badgeFill, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";

const CX = 500;
const CY = 535; // island centre (HUD lives above)
const R0 = 430; // island radius at heat start
const RMIN = 130; // island radius at the end of a heat
const ACC = 1150; // px/s² at full stick
const DRAG = 3.4; // 1/s  -> top speed ≈ ACC / DRAG ≈ 340 px/s
const DASH_V = 560; // px/s burst
const DASH_MS = 260; // heavier while dashing
const DASH_CD = 1500;
const NUDGE = 85; // swipe nudge px/s
const BOUNCE = 1.12; // restitution (>1 = a bit of extra kick for fun)
const CREDIT_MS = 3000;
const READY_MS = 1500;
const HEAT_MS = 40000;
const SOLO_HEAT_MS = 30000;
const BOARD_MS = 2600;
const FALL_MS = 700;
const RESPAWN_MS = 1500;
const SUB = 2; // physics substeps per tick

type Phase = 0 | 1 | 2; // ready, fight, board

interface SP {
    id: string;
    av: Avatar;
    x: number;
    y: number;
    vx: number;
    vy: number;
    sa: number; // stick angle
    sm: number; // stick magnitude
    face: number; // radians
    cd: number; // dash cooldown ms
    dash: number; // dash time remaining ms
    st: 0 | 1 | 2; // standing, falling, out
    fallT: number;
    hitBy: string | null;
    hitT: number; // state time of last touch
    score: number;
    gain: number; // points this heat
    respawn: number; // demo: ms until back
    shield: number; // demo: ms of spawn blink (no pushing off)
    skipAct: boolean;
    inHeat: boolean;
}

export interface SumoState {
    rng: Rng;
    demo: boolean;
    ps: SP[];
    ph: Phase;
    phT: number; // ms in current phase
    heat: number;
    heatLen: number;
    started: number; // players at heat start
    fallen: number; // fallers so far this heat
    R: number;
    r: number; // disc radius
    time: number; // total ms
    kos: { k: string; v: string; t: number }[];
    sparks: { x: number; y: number; t: number }[];
    ver: number;
    fx: { p?: string; s: string }[];
    bumped: boolean;
}

/** Per player: [x, y, st, cd, face, score, gain?]. */
type PV = number[];

export interface SumoStatic {
    r: number;
    n: [string, Badge][]; // id, badge (same order as view.p)
}

export interface SumoView {
    ph: Phase;
    h: number;
    tl: number; // seconds left in heat (or board / ready)
    R: number;
    p: PV[];
    k: [number, number, number][]; // knocker idx, victim idx, age tenths
    sp: number[]; // sparks flat [x, y, age, ...]
    staticData?: SumoStatic;
    fx?: unknown;
}

const sounds: SoundTable = {
    bump: [{ f: 180, to: 90, d: 0.07, w: "triangle", v: 0.3 }],
    dash: [{ f: 300, to: 900, d: 0.1, w: "sawtooth", v: 0.12 }],
    fall: [
        { f: 700, to: 120, d: 0.45, w: "sine", v: 0.25 },
        { f: 900, to: 200, d: 0.3, noise: true, v: 0.2, at: 0.35 },
    ],
    ko: [
        { f: 660, d: 0.07 },
        { f: 990, d: 0.15, at: 0.07 },
    ],
    out: [{ f: 400, to: 80, d: 0.6, w: "sawtooth", v: 0.2 }],
    ready: [{ f: 440, d: 0.12, w: "triangle", v: 0.25 }],
    go: [
        { f: 660, d: 0.08, v: 0.25 },
        { f: 1320, d: 0.25, v: 0.25, at: 0.08 },
    ],
    win: [
        { f: 523, d: 0.1, w: "triangle" },
        { f: 784, d: 0.1, w: "triangle", at: 0.1 },
        { f: 1047, d: 0.3, w: "triangle", at: 0.2 },
    ],
    back: [{ f: 300, to: 600, d: 0.12, w: "triangle", v: 0.15 }],
};

function discRadius(n: number) {
    return n > 18 ? 23 : n > 10 ? 27 : 31;
}

function newPlayer(p: ArenaPlayer): SP {
    return {
        id: p.id,
        av: p.av,
        x: CX,
        y: CY,
        vx: 0,
        vy: 0,
        sa: 0,
        sm: 0,
        face: Math.PI / 2,
        cd: 0,
        dash: 0,
        st: 0,
        fallT: 0,
        hitBy: null,
        hitT: -1e9,
        score: 0,
        gain: 0,
        respawn: 0,
        shield: 0,
        skipAct: false,
        inHeat: true,
    };
}

function startHeat(s: SumoState) {
    s.heat++;
    s.ph = 0;
    s.phT = 0;
    s.R = R0;
    s.fallen = 0;
    s.kos = [];
    s.sparks = [];
    s.r = discRadius(s.ps.length);
    s.heatLen = s.ps.length <= 1 ? SOLO_HEAT_MS : HEAT_MS;
    const order = s.rng.shuffle(s.ps.map((_, i) => i));
    const ring = s.ps.length <= 1 ? 0 : R0 * 0.64;
    const off = s.rng.next() * Math.PI * 2;
    order.forEach((pi, k) => {
        const p = s.ps[pi]!;
        const a = off + (k / order.length) * Math.PI * 2;
        p.x = CX + Math.cos(a) * ring;
        p.y = CY + Math.sin(a) * ring;
        p.vx = p.vy = 0;
        p.face = a + Math.PI; // look at the centre
        p.st = 0;
        p.fallT = 0;
        p.dash = 0;
        p.cd = 0;
        p.hitBy = null;
        p.hitT = -1e9;
        p.gain = 0;
        p.respawn = 0;
        p.shield = 0;
        p.inHeat = true;
    });
    s.started = s.ps.length;
    s.fx.push({ s: "ready" });
}

function standing(s: SumoState) {
    let n = 0;
    for (const p of s.ps) if (p.st === 0) n++;
    return n;
}

function award(s: SumoState, p: SP, pts: number) {
    p.gain += pts;
    if (!s.demo) p.score += pts;
}

function knockOff(s: SumoState, p: SP) {
    p.st = 1;
    p.fallT = 0;
    p.dash = 0;
    if (p.inHeat) {
        award(s, p, s.fallen);
        s.fallen++;
    }
    s.fx.push({ s: "fall" });
    s.fx.push({ p: p.id, s: "out" });
    if (p.hitBy && s.time - p.hitT <= CREDIT_MS) {
        const k = s.ps.find((q) => q.id === p.hitBy);
        if (k && k !== p) {
            award(s, k, 2);
            s.kos.push({ k: k.id, v: p.id, t: s.time });
            if (s.kos.length > 4) s.kos.shift();
            s.fx.push({ p: k.id, s: "ko" });
        }
    }
    if (s.demo) p.respawn = RESPAWN_MS;
}

function dash(s: SumoState, p: SP, a: number) {
    if (p.st !== 0 || p.cd > 0 || s.ph === 2) return;
    p.vx += Math.cos(a) * DASH_V;
    p.vy += Math.sin(a) * DASH_V;
    p.face = a;
    p.dash = DASH_MS;
    p.cd = DASH_CD;
    s.fx.push({ p: p.id, s: "dash" });
}

function mass(p: SP) {
    return p.dash > 0 ? 2.2 : 1;
}

function physics(s: SumoState, dt: number) {
    const sec = dt / 1000;
    const drag = Math.exp(-DRAG * sec);
    const canMove = s.ph === 1;
    for (const p of s.ps) {
        if (p.st !== 0) continue;
        if (canMove && p.sm > 0) {
            p.vx += Math.cos(p.sa) * ACC * p.sm * sec;
            p.vy += Math.sin(p.sa) * ACC * p.sm * sec;
        }
        p.vx *= drag;
        p.vy *= drag;
        p.x += p.vx * sec;
        p.y += p.vy * sec;
    }
    // Disc-disc collisions.
    const r2 = s.r * 2;
    const n = s.ps.length;
    for (let i = 0; i < n; i++) {
        const a = s.ps[i]!;
        if (a.st !== 0) continue;
        for (let j = i + 1; j < n; j++) {
            const b = s.ps[j]!;
            if (b.st !== 0) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 >= r2 * r2) continue;
            const d = Math.sqrt(d2) || 0.01;
            const nx = d2 ? dx / d : 1;
            const ny = d2 ? dy / d : 0;
            const ma = mass(a);
            const mb = mass(b);
            const ia = 1 / ma;
            const ib = 1 / mb;
            // Separate.
            const over = r2 - d;
            a.x -= nx * over * (ia / (ia + ib));
            a.y -= ny * over * (ia / (ia + ib));
            b.x += nx * over * (ib / (ia + ib));
            b.y += ny * over * (ib / (ia + ib));
            const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
            if (rv < 0) {
                const j = (-(1 + BOUNCE) * rv) / (ia + ib) + 25; // small base shove
                a.vx -= j * ia * nx;
                a.vy -= j * ia * ny;
                b.vx += j * ib * nx;
                b.vy += j * ib * ny;
                if (-rv > 120) {
                    if (!s.bumped) s.fx.push({ s: "bump" });
                    s.bumped = true;
                    if (s.sparks.length < 10) s.sparks.push({ x: a.x + nx * s.r, y: a.y + ny * s.r, t: s.time });
                }
            }
            a.hitBy = b.id;
            a.hitT = s.time;
            b.hitBy = a.id;
            b.hitT = s.time;
        }
    }
    // Edge.
    for (const p of s.ps) {
        if (p.st !== 0) continue;
        const d = Math.hypot(p.x - CX, p.y - CY);
        if (d > s.R) {
            if (p.shield > 0) {
                // Demo spawn protection: gently slide back on.
                p.x = CX + ((p.x - CX) / d) * s.R;
                p.y = CY + ((p.y - CY) / d) * s.R;
                p.vx *= -0.3;
                p.vy *= -0.3;
            } else knockOff(s, p);
        }
    }
}

function endHeat(s: SumoState) {
    const st = s.ps.filter((p) => p.st === 0 && p.inHeat);
    for (const p of st) award(s, p, s.fallen);
    if (st.length === 1 && (s.started >= 2 || s.ps.length === 1)) {
        award(s, st[0]!, 3);
        s.fx.push({ p: st[0]!.id, s: "win" });
    }
    s.ph = 2;
    s.phT = 0;
}

function spawnDemo(s: SumoState, p: SP) {
    const a = s.rng.next() * Math.PI * 2;
    const d = s.rng.next() * s.R * 0.55;
    p.x = CX + Math.cos(a) * d;
    p.y = CY + Math.sin(a) * d;
    p.vx = p.vy = 0;
    p.st = 0;
    p.fallT = 0;
    p.hitBy = null;
    p.shield = 1200;
    p.inHeat = false; // demo: no heat points for respawned discs
    s.fx.push({ p: p.id, s: "back" });
}

export const sumo: ArenaGame<SumoState, SumoView> = {
    id: "sumo",
    label: "Bumper sumo",
    kind: "arena",
    timeLimitSec: 150,
    help: "Steer: drag / arrows · Tap or Space = dash (tap aims it) · Push others off the island!",
    sounds,

    init(seed, players, demo) {
        const s: SumoState = {
            rng: new Rng(seed),
            demo,
            ps: players.map(newPlayer),
            ph: 0,
            phT: 0,
            heat: 0,
            heatLen: HEAT_MS,
            started: 0,
            fallen: 0,
            R: R0,
            r: discRadius(players.length),
            time: 0,
            kos: [],
            sparks: [],
            ver: 1,
            fx: [],
            bumped: false,
        };
        startHeat(s);
        return s;
    },

    join(s, pl) {
        const old = s.ps.find((p) => p.id === pl.id);
        if (old) {
            old.av = pl.av;
            s.ver++;
            return;
        }
        const p = newPlayer(pl);
        s.ps.push(p);
        s.ver++;
        spawnDemo(s, p);
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        s.ps.splice(i, 1);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p) return;
        switch (ev.k) {
            case "stick":
                p.sa = ev.a;
                p.sm = Math.max(0, Math.min(1, ev.m));
                break;
            case "dir":
                // Keys also produce a stick event; only swipes add a nudge.
                if (ev.src === "swipe" && p.st === 0 && s.ph === 1) {
                    const a = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 }[ev.d];
                    p.vx += Math.cos(a) * NUDGE;
                    p.vy += Math.sin(a) * NUDGE;
                }
                break;
            case "tap":
                p.skipAct = true;
                dash(s, p, Math.atan2(ev.y - p.y, ev.x - p.x));
                break;
            case "act":
            case "act2": {
                if (ev.k === "act" && p.skipAct) {
                    p.skipAct = false;
                    break;
                }
                const sp = Math.hypot(p.vx, p.vy);
                const a = p.sm > 0.1 ? p.sa : sp > 30 ? Math.atan2(p.vy, p.vx) : p.face;
                dash(s, p, a);
                break;
            }
        }
    },

    step(s, dt) {
        s.time += dt;
        s.phT += dt;
        s.bumped = false;
        for (const p of s.ps) {
            p.cd = Math.max(0, p.cd - dt);
            p.dash = Math.max(0, p.dash - dt);
            p.shield = Math.max(0, p.shield - dt);
            if (p.st === 0) {
                const sp = Math.hypot(p.vx, p.vy);
                if (p.sm > 0.2) p.face = p.sa;
                else if (sp > 50) p.face = Math.atan2(p.vy, p.vx);
            } else if (p.st === 1) {
                p.fallT += dt;
                if (p.fallT >= FALL_MS) p.st = 2;
            }
            if (s.demo && p.st !== 0 && p.respawn > 0) {
                p.respawn -= dt;
                if (p.respawn <= 0 && s.ph !== 2) spawnDemo(s, p);
            }
        }
        if (s.ph === 0) {
            if (s.phT >= READY_MS) {
                s.ph = 1;
                s.phT = 0;
                s.fx.push({ s: "go" });
            }
        } else if (s.ph === 1) {
            // Short grace period, then the island crumbles steadily.
            const f = Math.max(0, Math.min(1, (s.phT - 3000) / (s.heatLen - 3000)));
            s.R = R0 - (R0 - RMIN) * f;
            for (let i = 0; i < SUB; i++) physics(s, dt / SUB);
            const left = standing(s);
            const done =
                s.phT >= s.heatLen ||
                (!s.demo && ((s.started >= 2 && left <= 1) || (s.started === 1 && left === 0)));
            if (done) endHeat(s);
        } else {
            if (s.phT >= BOARD_MS) startHeat(s);
        }
        s.kos = s.kos.filter((k) => s.time - k.t < 3500);
        s.sparks = s.sparks.filter((k) => s.time - k.t < 400);
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const p of s.ps) out[p.id] = p.score;
        return out;
    },

    alive: () => true,
    over: () => false,

    view(s) {
        const idx = new Map(s.ps.map((p, i) => [p.id, i]));
        const p: PV[] = s.ps.map((q) => {
            let st = 0;
            if (q.st === 1) st = 2 + Math.min(4, Math.floor((q.fallT / FALL_MS) * 5));
            else if (q.st === 2) st = 7;
            else if (q.shield > 0) st = 8;
            else if (q.dash > 0) st = 1;
            const f = (Math.round((q.face / (Math.PI * 2)) * 16) + 16) % 16;
            const row = [Math.round(q.x), Math.round(q.y), st, Math.ceil(q.cd / 100), f, q.score];
            if (s.ph === 2) row.push(q.gain);
            return row;
        });
        let tl: number;
        if (s.ph === 0) tl = Math.ceil((READY_MS - s.phT) / 1000);
        else if (s.ph === 1) tl = Math.max(0, Math.ceil((s.heatLen - s.phT) / 1000));
        else tl = Math.ceil((BOARD_MS - s.phT) / 1000);
        const sp: number[] = [];
        for (const k of s.sparks) sp.push(Math.round(k.x), Math.round(k.y), Math.floor((s.time - k.t) / 100));
        return {
            ph: s.ph,
            h: s.heat,
            tl,
            R: Math.round(s.R),
            p,
            k: s.kos
                .filter((k) => idx.has(k.k) && idx.has(k.v))
                .map((k) => [idx.get(k.k)!, idx.get(k.v)!, Math.floor((s.time - k.t) / 100)]),
            sp,
            static: { ver: s.ver, data: { r: s.r, n: s.ps.map((q) => [q.id, toBadge(q.av)]) } as SumoStatic },
        };
    },

    preview() {
        const badges: Badge[] = [
            [0, 10, 1],
            [5, 4, 2],
            [2, 0, 3],
            [4, 11, 4],
            [7, 2, 5],
            [1, 8, 6],
            [9, 10, 7],
            [3, 11, 0],
        ];
        const pos = [
            [430, 470, 0, 0, 1, 7],
            [480, 520, 1, 12, 9, 5],
            [640, 420, 0, 4, 10, 3],
            [330, 640, 0, 0, 14, 4],
            [610, 690, 0, 9, 7, 2],
            [720, 560, 4, 0, 0, 1],
            [380, 380, 0, 0, 3, 6],
            [560, 300, 0, 2, 5, 0],
        ];
        return {
            ph: 1,
            h: 2,
            tl: 17,
            R: 300,
            p: pos,
            k: [[1, 5, 4]],
            sp: [455, 495, 1],
            staticData: {
                r: 31,
                n: badges.map((b, i) => [`p${i}`, b]),
            },
        } as SumoView;
    },

    render(ctx, v, { t, me, tile }) {
        const sd = v.staticData;
        const r = sd?.r ?? 28;
        const names = sd?.n ?? [];
        // Sea
        clear(ctx, "#0a1a33");
        if (!tile) {
            ctx.lineWidth = 3;
            for (let i = 0; i < 6; i++) {
                const rr = ((t / 25 + i * 90) % 540) + R0 * 0.6;
                ctx.strokeStyle = `rgba(90,170,255,${0.16 * (1 - (rr - R0 * 0.6) / 540)})`;
                ctx.beginPath();
                ctx.arc(CX, CY, rr, 0, Math.PI * 2);
                ctx.stroke();
            }
        }
        // Ghost of the original island (where the edge used to be)
        ctx.strokeStyle = "rgba(255,255,255,0.08)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(CX, CY, R0, 0, Math.PI * 2);
        ctx.stroke();
        // Island: sand rim, mat, rings
        const R = v.R;
        const shrinking = v.ph === 1;
        const warn = shrinking && Math.floor(t / 250) % 2 === 0 && v.tl <= 10;
        if (!tile) {
            ctx.save();
            ctx.shadowColor = warn ? "#ff5d3d" : "#ffb347";
            ctx.shadowBlur = 30;
            circle(ctx, CX, CY, R, "#f4cd7a");
            ctx.restore();
        } else circle(ctx, CX, CY, R, "#f4cd7a");
        circle(ctx, CX, CY, Math.max(0, R - 14), warn ? "#e8664e" : "#d9705a");
        circle(ctx, CX, CY, Math.max(0, R - 30), "#c95f4b");
        if (!tile) {
            ctx.strokeStyle = "rgba(255,240,220,0.35)";
            ctx.lineWidth = 4;
            for (const f of [0.66, 0.33]) {
                ctx.beginPath();
                ctx.arc(CX, CY, Math.max(1, (R - 30) * f), 0, Math.PI * 2);
                ctx.stroke();
            }
            // Edge dashes that crawl inward feel
            ctx.strokeStyle = "rgba(255,255,255,0.55)";
            ctx.setLineDash([18, 22]);
            ctx.lineDashOffset = -t / 30;
            ctx.beginPath();
            ctx.arc(CX, CY, Math.max(1, R - 7), 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
        }
        circle(ctx, CX, CY, 10, "rgba(255,240,220,0.5)");

        // Sparks
        for (let i = 0; i + 2 < v.sp.length; i += 3) {
            const age = v.sp[i + 2]! / 4;
            ctx.strokeStyle = `rgba(255,255,200,${1 - age})`;
            ctx.lineWidth = 4;
            const x = v.sp[i]!;
            const y = v.sp[i + 1]!;
            const rr = 10 + age * 40;
            for (let k = 0; k < 6; k++) {
                const a = (k / 6) * Math.PI * 2;
                ctx.beginPath();
                ctx.moveTo(x + Math.cos(a) * rr * 0.5, y + Math.sin(a) * rr * 0.5);
                ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
                ctx.stroke();
            }
        }

        // Players: draw falling ones first (beneath), then standing, then me on top.
        const order = v.p.map((_, i) => i);
        const meIdx = names.findIndex((n) => n[0] === me);
        order.sort((a, b) => {
            const fa = v.p[a]![2]! >= 2 && v.p[a]![2]! <= 7 ? 0 : 1;
            const fb = v.p[b]![2]! >= 2 && v.p[b]![2]! <= 7 ? 0 : 1;
            return fa - fb || (a === meIdx ? 1 : 0) - (b === meIdx ? 1 : 0);
        });
        for (const i of order) {
            const q = v.p[i]!;
            const [x, y, st, cd, fq] = q as [number, number, number, number, number];
            if (st === 7) continue;
            const badge = names[i]?.[1];
            const color = badgeColor(badge);
            const isMe = i === meIdx;
            const face = (fq! / 16) * Math.PI * 2;
            let rr = r;
            let alpha = 1;
            if (st >= 2 && st <= 6) {
                const k = (st - 1) / 5;
                rr = r * (1 - k * 0.75);
                alpha = 1 - k * 0.7;
                // splash ring
                ctx.strokeStyle = `rgba(160,220,255,${0.8 - k * 0.6})`;
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.arc(x, y, r * (0.8 + k * 1.4), 0, Math.PI * 2);
                ctx.stroke();
            }
            if (st === 8 && Math.floor(t / 100) % 2 === 0) alpha = 0.35;
            ctx.globalAlpha = alpha;
            if (st === 1 && !tile) {
                for (let k = 3; k >= 1; k--) {
                    circle(ctx, x - Math.cos(face) * k * r * 0.55, y - Math.sin(face) * k * r * 0.55, rr * (1 - k * 0.15), color + "44");
                }
            }
            if (!tile && st < 2) circle(ctx, x + 5, y + 8, rr, "rgba(0,0,0,0.28)");
            ctx.fillStyle = tile ? color : badgeFill(ctx, badge, Math.max(8, rr * 0.9), x, y);
            ctx.beginPath();
            ctx.arc(x, y, rr, 0, Math.PI * 2);
            ctx.fill();
            ctx.lineWidth = tile ? 4 : 5;
            ctx.strokeStyle = tile ? "rgba(0,0,0,0.45)" : badgeAccent(badge);
            ctx.beginPath();
            ctx.arc(x, y, rr - 2, 0, Math.PI * 2);
            ctx.stroke();
            if (!tile) circle(ctx, x - rr * 0.3, y - rr * 0.35, rr * 0.28, "rgba(255,255,255,0.35)");
            // Eyes looking where it's heading
            if (st < 2 || st === 8) {
                const ex = Math.cos(face);
                const ey = Math.sin(face);
                const px = -ey;
                const py = ex;
                for (const side of [-1, 1]) {
                    const cx = x + ex * rr * 0.35 + px * side * rr * 0.32;
                    const cy = y + ey * rr * 0.35 + py * side * rr * 0.32;
                    circle(ctx, cx, cy, rr * 0.22, "#fff");
                    circle(ctx, cx + ex * rr * 0.08, cy + ey * rr * 0.08, rr * 0.11, "#111");
                }
            }
            ctx.globalAlpha = 1;
            if (st < 2 || st === 8) {
                // Dash cooldown ring
                if (isMe || !tile) {
                    const frac = 1 - Math.min(1, cd / 15);
                    ctx.lineWidth = isMe ? 6 : 3;
                    ctx.strokeStyle = cd > 0 ? "rgba(255,255,255,0.5)" : isMe ? "#7ff0ff" : "rgba(255,255,255,0.0)";
                    if (cd > 0 || isMe) {
                        ctx.beginPath();
                        ctx.arc(x, y, rr + 7, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
                        ctx.stroke();
                    }
                }
                if (isMe) {
                    const k = tile ? 1.8 : 1;
                    const pulse = 3 + Math.sin(t / 120) * 3;
                    ctx.strokeStyle = "#fff";
                    ctx.lineWidth = 3 * k;
                    ctx.beginPath();
                    ctx.arc(x, y, rr + 14 + pulse, 0, Math.PI * 2);
                    ctx.stroke();
                    ctx.fillStyle = "#fff";
                    ctx.beginPath();
                    ctx.moveTo(x, y - rr - 22);
                    ctx.lineTo(x - 13 * k, y - rr - 22 - 20 * k);
                    ctx.lineTo(x + 13 * k, y - rr - 22 - 20 * k);
                    ctx.closePath();
                    ctx.fill();
                }
            }
        }

        // HUD
        ctx.fillStyle = "rgba(4,10,24,0.75)";
        ctx.fillRect(0, 0, 1000, 78);
        text(ctx, `HEAT ${v.h}`, 24, 40, tile ? 40 : 30, "#ffd166", "left");
        const left = v.p.filter((q) => q[2]! < 2 || q[2] === 8).length;
        text(ctx, `${left}/${v.p.length}`, 976, 40, tile ? 40 : 30, "#7ff0ff", "right");
        if (v.ph === 1) text(ctx, `${v.tl}`, 500, 40, tile ? 48 : 40, v.tl <= 5 ? "#ff6b6b" : "#fff", "center", tile ? 0 : 10);
        if (!tile && meIdx >= 0) text(ctx, `SCORE ${v.p[meIdx]![5]}`, 280, 40, 20, "#fff", "left");

        if (v.ph === 0) {
            text(ctx, `HEAT ${v.h}`, 500, 420, tile ? 110 : 90, "#ffd166", "center", tile ? 0 : 20);
            text(ctx, v.tl > 0 ? "READY..." : "PUSH!", 500, 540, tile ? 80 : 60, "#fff", "center", tile ? 0 : 12);
        } else if (v.ph === 1 && v.tl > (v.p.length <= 1 ? 30 : 40) - 1) {
            text(ctx, "PUSH!", 500, 480, tile ? 120 : 100, "#fff", "center", tile ? 0 : 24);
        }

        // Knock-off feed
        if (!tile && v.ph !== 2) {
            v.k.forEach(([ki, vi], n) => {
                const y = 108 + n * 30;
                drawAvatar(ctx, badgeAv(names[ki]?.[1]), 34, y, 12);
                text(ctx, ">", 58, y, 18, "#ffffff");
                drawAvatar(ctx, badgeAv(names[vi]?.[1]), 82, y, 12);
            });
        }
        // Me out: tell them
        if (meIdx >= 0 && v.ph === 1 && v.p[meIdx]![2] === 7) {
            text(ctx, "SPLASH! WAIT FOR NEXT HEAT", 500, 960, tile ? 40 : 26, "#9fd8ff");
        }

        if (v.ph === 2) {
            ctx.fillStyle = "rgba(4,10,24,0.82)";
            ctx.fillRect(170, 150, 660, 720);
            ctx.strokeStyle = "#ffd166";
            ctx.lineWidth = 4;
            ctx.strokeRect(170, 150, 660, 720);
            text(ctx, `HEAT ${v.h} RESULTS`, 500, 205, tile ? 44 : 34, "#ffd166");
            const rows = v.p.map((q, i) => ({ i, s: q[5]!, g: q[6] ?? 0 }));
            rows.sort((a, b) => b.s - a.s || b.g - a.g || a.i - b.i);
            let shown = rows.slice(0, 10);
            if (meIdx >= 0 && !shown.some((x) => x.i === meIdx)) shown = [...rows.slice(0, 9), rows.find((x) => x.i === meIdx)!];
            const fs = tile ? 40 : 26;
            const lh = tile ? 60 : 58;
            shown.slice(0, tile ? 10 : 10).forEach((row, n) => {
                const y = 275 + n * lh;
                if (y > 850) return;
                const isMe = row.i === meIdx;
                if (isMe) {
                    ctx.fillStyle = "rgba(127,240,255,0.18)";
                    ctx.fillRect(185, y - lh / 2 + 4, 630, lh - 8);
                }
                const rank = rows.indexOf(row) + 1;
                text(ctx, `${rank}`, 215, y, fs, "#9fa8c0", "left");
                drawAvatar(ctx, badgeAv(names[row.i]?.[1]), 300, y, fs * 0.7);
                if (isMe) text(ctx, "YOU", 340, y, fs, "#fff", "left");
                text(ctx, `+${row.g}`, 690, y, fs, row.g > 0 ? "#06d6a0" : "#667", "right");
                text(ctx, `${row.s}`, 800, y, fs, "#fff", "right");
            });
        }
        if (!tile) scanlines(ctx, 0.08);
    },
};
