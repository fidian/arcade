// Two-team capture the flag on a symmetric top-down map. Tag intruders in your
// half, grab the enemy pennant, bring it home while yours is safe.
import { circle, clear, scanlines, text } from "../../draw";
import type { Avatar } from "../../avatar";
import { AVATAR_COLORS } from "../../avatar";
import { Rng } from "../../rng";
import { badgeAccent, badgeColor, badgeFill, toBadge, type Badge } from "../badge";
import type { ArenaGame, ArenaPlayer, Input, SoundTable } from "../../types";

const W = 48;
const H = 44;
const TS = 1000 / W; // tile size in px
const OY = 1000 - H * TS; // map top (banner above)
const MID = W / 2;
const PR = 0.42; // collision half-size (tiles)
const SPEED = 6.6; // tiles/s
const CARRY_SPEED = 5.6;
const SPRINT_MUL = 1.75;
const SPRINT_MS = 700;
const SPRINT_CD = 3000;
const TAG_DIST = 1.0;
const FLAG_DIST = 1.1;
const ZONE_R = 1.9;
const RESPAWN_MS = 3000;
const DEMO_RESPAWN_MS = 1500;
const DROP_RETURN_MS = 10000;
const WIN_CAPS = 5;
const TEAM_COL = ["#ff4d5e", "#3d8bff"];
const TEAM_DARK = ["#2b0e17", "#0d1a35"];
const TEAM_NAME = ["RED", "BLUE"];
const HOME: [number, number][] = [
    [4.5, H / 2],
    [W - 4.5, H / 2],
];

interface CP {
    id: string;
    av: Avatar;
    team: number;
    x: number;
    y: number;
    ma: number; // move angle
    mm: number; // move magnitude 0..1
    glide: boolean; // keep going after a swipe was released
    lastSrc: "key" | "swipe" | "";
    skipAct: boolean;
    sprint: number;
    cd: number;
    dead: number; // ms until respawn
    carry: boolean;
    pts: number;
}

interface Flag {
    st: 0 | 1 | 2; // home, carried, dropped
    x: number;
    y: number;
    by: string | null;
    dropT: number;
}

export interface CtfState {
    rng: Rng;
    demo: boolean;
    grid: Uint8Array; // 1 = wall
    rects: number[];
    ps: CP[];
    flags: [Flag, Flag];
    caps: [number, number];
    msg: { k: number; team: number; t: number } | null;
    time: number;
    ver: number;
    fx: { p?: string; s: string }[];
    spawnN: [number, number];
}

export interface CtfStatic {
    w: number;
    h: number;
    r: number[]; // wall rects flat: x, y, w, h (tiles)
    n: [string, Badge, number][]; // id, badge, team
}

export interface CtfView {
    sc: [number, number];
    p: number[][]; // [x*10, y*10, flags(1 carry, 2 sprint, 4 dead), cd tenths]
    f: number[][]; // [st, x*10, y*10, return tenths]
    m: number[] | 0; // [kind, team, age tenths] 1 took, 2 captured, 3 returned, 4 dropped
    staticData?: CtfStatic;
    fx?: unknown;
}

const sounds: SoundTable = {
    tag: [
        { f: 900, to: 300, d: 0.12, w: "square", v: 0.2 },
        { f: 200, d: 0.08, noise: true, v: 0.25, at: 0.05 },
    ],
    tagged: [{ f: 500, to: 70, d: 0.5, w: "sawtooth", v: 0.2 }],
    grab: [
        { f: 520, d: 0.06, w: "triangle" },
        { f: 780, d: 0.12, w: "triangle", at: 0.06 },
    ],
    alarm: [
        { f: 880, d: 0.1, w: "square", v: 0.12 },
        { f: 660, d: 0.1, w: "square", v: 0.12, at: 0.12 },
    ],
    capture: [
        { f: 523, d: 0.1 },
        { f: 659, d: 0.1, at: 0.1 },
        { f: 784, d: 0.1, at: 0.2 },
        { f: 1047, d: 0.35, at: 0.3 },
    ],
    ret: [{ f: 600, to: 1200, d: 0.15, w: "triangle", v: 0.2 }],
    sprint: [{ f: 200, to: 600, d: 0.1, noise: true, v: 0.15 }],
    spawn: [{ f: 330, to: 660, d: 0.12, w: "triangle", v: 0.12 }],
};

// ------------------------------------------------------------------ map

function genMap(rng: Rng): Uint8Array {
    for (let attempt = 0; attempt < 40; attempt++) {
        const g = new Uint8Array(W * H);
        const set = (x: number, y: number) => {
            for (const [xx, yy] of [
                [x, y],
                [W - 1 - x, y],
                [x, H - 1 - y],
                [W - 1 - x, H - 1 - y],
            ] as const)
                g[yy * W + xx] = 1;
        };
        for (let x = 0; x < W; x++) {
            set(x, 0);
        }
        for (let y = 0; y < H; y++) set(0, y);
        // Quadrant obstacles (x < MID, y < H/2), mirrored four ways.
        const n = 11 + rng.int(4);
        for (let i = 0; i < n; i++) {
            const long = rng.next() < 0.5;
            const w = long ? (rng.next() < 0.5 ? 1 : 4 + rng.int(3)) : 2 + rng.int(3);
            const h = long ? (w === 1 ? 4 + rng.int(4) : 1) : 1 + rng.int(3);
            const x = 3 + rng.int(MID - 3 - w);
            const y = 2 + rng.int(H / 2 - 2 - h);
            // keep the base area clear
            if (x < 12 && y + h > 13) continue;
            for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) set(xx, yy);
            // Some long walls get an elbow to make L-shaped cover.
            if (long && rng.next() < 0.5) {
                if (w === 1 && x + 3 < MID - 1) for (let k = 1; k < 3; k++) set(x + k, rng.next() < 0.5 ? y : y + h - 1);
                else if (h === 1 && y + 3 < H / 2 && !(x < 12 && y + 3 > 13)) for (let k = 1; k < 3; k++) set(x, y + k);
            }
        }
        // Designed pillars on the centre line.
        for (let y = 8; y < 11; y++) for (let x = MID - 1; x < MID; x++) set(x, y);
        // Base walls: a little bracket behind each flag.
        for (let y = 17; y < 20; y++) set(1, y);
        // Flood-fill from red flag; seal unreachable pockets.
        const seen = new Uint8Array(W * H);
        const st = [Math.floor(HOME[0]![1]) * W + Math.floor(HOME[0]![0])];
        seen[st[0]!] = 1;
        let reach = 0;
        while (st.length) {
            const c = st.pop()!;
            reach++;
            const x = c % W;
            const y = (c - x) / W;
            for (const [dx, dy] of [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
            ] as const) {
                const nx = x + dx;
                const ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const k = ny * W + nx;
                if (!seen[k] && !g[k]) {
                    seen[k] = 1;
                    st.push(k);
                }
            }
        }
        let floor = 0;
        for (let k = 0; k < W * H; k++) if (!g[k]) floor++;
        const enemyHome = Math.floor(HOME[1]![1]) * W + Math.floor(HOME[1]![0]);
        if (!seen[enemyHome] || reach < floor * 0.9) continue;
        for (let k = 0; k < W * H; k++) if (!seen[k]) g[k] = 1;
        return g;
    }
    // Fallback: open field with a border.
    const g = new Uint8Array(W * H);
    for (let x = 0; x < W; x++) g[x] = g[(H - 1) * W + x] = 1;
    for (let y = 0; y < H; y++) g[y * W] = g[y * W + W - 1] = 1;
    return g;
}

/** Greedy merge of wall tiles into rectangles (cheap to draw). */
function toRects(g: Uint8Array): number[] {
    const used = new Uint8Array(W * H);
    const out: number[] = [];
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            if (!g[y * W + x] || used[y * W + x]) continue;
            let w = 1;
            while (x + w < W && g[y * W + x + w] && !used[y * W + x + w]) w++;
            let h = 1;
            outer: while (y + h < H) {
                for (let k = 0; k < w; k++) if (!g[(y + h) * W + x + k] || used[(y + h) * W + x + k]) break outer;
                h++;
            }
            for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) used[yy * W + xx] = 1;
            out.push(x, y, w, h);
        }
    }
    return out;
}

function wallAt(s: CtfState, x: number, y: number) {
    const tx = Math.floor(x);
    const ty = Math.floor(y);
    if (tx < 0 || ty < 0 || tx >= W || ty >= H) return true;
    return s.grid[ty * W + tx] === 1;
}

function blocked(s: CtfState, x: number, y: number) {
    return (
        wallAt(s, x - PR, y - PR) || wallAt(s, x + PR, y - PR) || wallAt(s, x - PR, y + PR) || wallAt(s, x + PR, y + PR)
    );
}

// ------------------------------------------------------------------ logic

function spawnPoint(s: CtfState, team: number): [number, number] {
    const k = s.spawnN[team]!++;
    const col = Math.floor(k / 7) % 3;
    const row = (k % 7) - 3;
    const x = team === 0 ? 2.6 + col * 1.3 : W - 2.6 - col * 1.3;
    const y = H / 2 + row * 1.25 + (col % 2) * 0.6;
    return [x, y];
}

function placeAtBase(s: CtfState, p: CP) {
    const [x, y] = spawnPoint(s, p.team);
    p.x = x;
    p.y = y;
    if (blocked(s, x, y)) {
        p.x = HOME[p.team]![0];
        p.y = HOME[p.team]![1];
    }
}

function newPlayer(p: ArenaPlayer, team: number): CP {
    return {
        id: p.id,
        av: p.av,
        team,
        x: 0,
        y: 0,
        ma: 0,
        mm: 0,
        glide: false,
        lastSrc: "",
        skipAct: false,
        sprint: 0,
        cd: 0,
        dead: 0,
        carry: false,
        pts: 0,
    };
}

function inHalf(team: number, x: number) {
    return team === 0 ? x < MID : x >= MID;
}

function resetFlag(s: CtfState, team: number) {
    const f = s.flags[team]!;
    f.st = 0;
    f.x = HOME[team]![0];
    f.y = HOME[team]![1];
    f.by = null;
    f.dropT = 0;
}

function dropFlag(s: CtfState, p: CP) {
    if (!p.carry) return;
    p.carry = false;
    const f = s.flags[1 - p.team]!;
    f.st = 2;
    f.x = p.x;
    f.y = p.y;
    f.by = null;
    f.dropT = 0;
    s.msg = { k: 4, team: 1 - p.team, t: s.time };
}

function tag(s: CtfState, tagger: CP, victim: CP) {
    dropFlag(s, victim);
    victim.dead = s.demo ? DEMO_RESPAWN_MS : RESPAWN_MS;
    victim.sprint = 0;
    victim.glide = false;
    victim.mm = 0;
    placeAtBase(s, victim);
    tagger.pts += 20;
    s.fx.push({ p: tagger.id, s: "tag" });
    s.fx.push({ p: victim.id, s: "tagged" });
}

export const ctf: ArenaGame<CtfState, CtfView> = {
    id: "ctf",
    label: "Capture the flag",
    kind: "arena",
    teams: true,
    timeLimitSec: 180,
    help: "Move: drag / arrows (swipe = keep running, tap yourself = stop) · Space / tap = sprint · Tag intruders in your half",
    sounds,

    init(seed, players, demo) {
        const rng = new Rng(seed);
        const grid = genMap(rng);
        const s: CtfState = {
            rng,
            demo,
            grid,
            rects: toRects(grid),
            ps: [],
            flags: [
                { st: 0, x: HOME[0]![0], y: HOME[0]![1], by: null, dropT: 0 },
                { st: 0, x: HOME[1]![0], y: HOME[1]![1], by: null, dropT: 0 },
            ],
            caps: [0, 0],
            msg: null,
            time: 0,
            ver: 1,
            fx: [],
            spawnN: [0, 0],
        };
        let bal = 0;
        for (const p of players) {
            const team = p.team === 0 || p.team === 1 ? p.team : bal++ % 2;
            const cp = newPlayer(p, team);
            placeAtBase(s, cp);
            s.ps.push(cp);
        }
        return s;
    },

    join(s, p) {
        const old = s.ps.find((q) => q.id === p.id);
        if (old) {
            old.av = p.av;
            s.ver++;
            return;
        }
        let team = p.team;
        if (team !== 0 && team !== 1) {
            const red = s.ps.filter((q) => q.team === 0).length;
            team = red <= s.ps.length - red ? 0 : 1;
        }
        const cp = newPlayer(p, team);
        placeAtBase(s, cp);
        s.ps.push(cp);
        s.ver++;
    },

    leave(s, id) {
        const i = s.ps.findIndex((p) => p.id === id);
        if (i < 0) return;
        const p = s.ps[i]!;
        dropFlag(s, p);
        s.ps.splice(i, 1);
        s.ver++;
    },

    input(s, id, ev: Input) {
        const p = s.ps.find((q) => q.id === id);
        if (!p) return;
        switch (ev.k) {
            case "stick":
                if (ev.m > 0) {
                    p.ma = ev.a;
                    p.mm = Math.min(1, Math.max(0.35, ev.m));
                    p.glide = false;
                } else {
                    // Released: a swipe keeps you running that way; keys stop.
                    p.glide = p.lastSrc === "swipe" && p.mm > 0;
                    if (!p.glide) p.mm = 0;
                    else p.mm = 1;
                }
                break;
            case "dir":
                p.lastSrc = ev.src;
                if (ev.src === "swipe") {
                    // A swipe with no joystick yet: run in that direction.
                    if (p.mm === 0) {
                        p.ma = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 }[ev.d];
                        p.mm = 1;
                        p.glide = true;
                    }
                }
                break;
            case "dirUp":
                p.lastSrc = "key";
                break;
            case "tap": {
                const tx = ev.x / TS;
                const ty = (ev.y - OY) / TS;
                if (Math.hypot(tx - p.x, ty - p.y) < 2.5) {
                    p.mm = 0;
                    p.glide = false;
                    p.skipAct = true;
                }
                break;
            }
            case "act":
            case "act2":
                if (ev.k === "act" && p.skipAct) {
                    p.skipAct = false;
                    break;
                }
                if (p.dead <= 0 && p.cd <= 0) {
                    p.sprint = SPRINT_MS;
                    p.cd = SPRINT_CD;
                    s.fx.push({ p: p.id, s: "sprint" });
                }
                break;
        }
    },

    step(s, dt) {
        s.time += dt;
        const sec = dt / 1000;
        // Move
        for (const p of s.ps) {
            p.cd = Math.max(0, p.cd - dt);
            p.sprint = Math.max(0, p.sprint - dt);
            if (p.dead > 0) {
                p.dead -= dt;
                if (p.dead <= 0) {
                    p.dead = 0;
                    s.fx.push({ p: p.id, s: "spawn" });
                }
                continue;
            }
            if (p.mm <= 0) continue;
            let sp = (p.carry ? CARRY_SPEED : SPEED) * p.mm;
            if (p.sprint > 0) sp *= SPRINT_MUL;
            const dx = Math.cos(p.ma) * sp * sec;
            const dy = Math.sin(p.ma) * sp * sec;
            // Two sub-moves to avoid skipping thin walls.
            for (let k = 0; k < 2; k++) {
                const nx = p.x + dx / 2;
                if (!blocked(s, nx, p.y)) p.x = nx;
                const ny = p.y + dy / 2;
                if (!blocked(s, p.x, ny)) p.y = ny;
            }
        }
        // Tags: tagger and victim both in the tagger's half.
        for (const a of s.ps) {
            if (a.dead > 0 || !inHalf(a.team, a.x)) continue;
            for (const b of s.ps) {
                if (b.team === a.team || b.dead > 0 || !inHalf(a.team, b.x)) continue;
                if (Math.abs(a.x - b.x) < TAG_DIST && Math.abs(a.y - b.y) < TAG_DIST && Math.hypot(a.x - b.x, a.y - b.y) < TAG_DIST) {
                    tag(s, a, b);
                }
            }
        }
        // Flags
        for (let team = 0; team < 2; team++) {
            const f = s.flags[team]!;
            if (f.st === 1) {
                const c = s.ps.find((q) => q.id === f.by);
                if (!c || !c.carry) {
                    resetFlag(s, team);
                    continue;
                }
                f.x = c.x;
                f.y = c.y;
                // Capture?
                const home = HOME[c.team]!;
                if (s.flags[c.team]!.st === 0 && Math.hypot(c.x - home[0], c.y - home[1]) < ZONE_R) {
                    c.carry = false;
                    c.pts += 100;
                    s.caps[c.team]!++;
                    resetFlag(s, team);
                    s.msg = { k: 2, team: c.team, t: s.time };
                    s.fx.push({ s: "capture" });
                }
                continue;
            }
            if (f.st === 2) {
                f.dropT += dt;
                if (f.dropT >= DROP_RETURN_MS) {
                    resetFlag(s, team);
                    s.msg = { k: 3, team, t: s.time };
                    s.fx.push({ s: "ret" });
                    continue;
                }
            }
            for (const p of s.ps) {
                if (p.dead > 0) continue;
                if (Math.abs(p.x - f.x) > FLAG_DIST || Math.abs(p.y - f.y) > FLAG_DIST) continue;
                if (Math.hypot(p.x - f.x, p.y - f.y) >= FLAG_DIST) continue;
                if (p.team === team) {
                    if (f.st === 2) {
                        resetFlag(s, team);
                        p.pts += 30;
                        s.msg = { k: 3, team, t: s.time };
                        s.fx.push({ s: "ret" });
                        break;
                    }
                } else if (!p.carry) {
                    f.st = 1;
                    f.by = p.id;
                    p.carry = true;
                    p.pts += 10;
                    s.msg = { k: 1, team: p.team, t: s.time };
                    s.fx.push({ p: p.id, s: "grab" });
                    for (const q of s.ps) if (q.team === team) s.fx.push({ p: q.id, s: "alarm" });
                    break;
                }
            }
        }
        if (s.msg && s.time - s.msg.t > 2500) s.msg = null;
    },

    fx(s) {
        const f = s.fx;
        s.fx = [];
        return f;
    },

    scores(s) {
        const out: Record<string, number> = {};
        for (const p of s.ps) out[p.id] = p.pts + 50 * s.caps[p.team]!;
        return out;
    },

    alive: () => true,
    over: (s) => !s.demo && (s.caps[0] >= WIN_CAPS || s.caps[1] >= WIN_CAPS),

    view(s) {
        return {
            sc: [s.caps[0], s.caps[1]],
            p: s.ps.map((p) => [
                Math.round(p.x * 10),
                Math.round(p.y * 10),
                (p.carry ? 1 : 0) | (p.sprint > 0 ? 2 : 0) | (p.dead > 0 ? 4 : 0),
                Math.ceil((p.dead > 0 ? p.dead : p.cd) / 100),
            ]),
            f: s.flags.map((f) => [f.st, Math.round(f.x * 10), Math.round(f.y * 10), f.st === 2 ? Math.ceil((DROP_RETURN_MS - f.dropT) / 100) : 0]),
            m: s.msg ? [s.msg.k, s.msg.team, Math.floor((s.time - s.msg.t) / 100)] : 0,
            static: {
                ver: s.ver,
                data: { w: W, h: H, r: s.rects, n: s.ps.map((p) => [p.id, toBadge(p.av), p.team]) } as CtfStatic,
            },
        };
    },

    preview() {
        const s = ctf.init(
            2024,
            (
                [
                    [2, 11, 1],
                    [3, 10, 2],
                    [1, 2, 3],
                    [9, 10, 4],
                    [4, 11, 5],
                    [10, 6, 6],
                    [7, 2, 7],
                    [8, 3, 1],
                ] as Badge[]
            ).map(([bg, fg, pat], i) => ({
                id: `p${i}`,
                name: "",
                color: AVATAR_COLORS[bg]!,
                av: { bg, fg, pat },
                team: i % 2,
            })),
            false,
        );
        const pos: [number, number][] = [
            [30, 20],
            [20, 14],
            [9, 22],
            [40, 30],
            [16, 33],
            [34, 12],
            [6, 18],
            [43, 25],
        ];
        s.ps.forEach((p, i) => {
            p.x = pos[i]![0];
            p.y = pos[i]![1];
            for (let k = 0; k < 20 && blocked(s, p.x, p.y); k++) p.y += 1;
        });
        // Red #0 is carrying the blue flag home; blue #5 sprints after.
        s.ps[0]!.carry = true;
        s.flags[1] = { st: 1, x: s.ps[0]!.x, y: s.ps[0]!.y, by: "p0", dropT: 0 };
        s.ps[5]!.sprint = 300;
        s.caps = [2, 1];
        s.msg = { k: 1, team: 0, t: 0 };
        s.time = 400;
        const v = ctf.view(s);
        const { static: st, ...rest } = v;
        return { ...rest, staticData: st!.data as CtfStatic };
    },

    render(ctx, v, { t, me, tile }) {
        const sd = v.staticData;
        const names = sd?.n ?? [];
        clear(ctx, "#05070d");
        // Halves
        ctx.fillStyle = TEAM_DARK[0]!;
        ctx.fillRect(0, OY, 500, 1000 - OY);
        ctx.fillStyle = TEAM_DARK[1]!;
        ctx.fillRect(500, OY, 500, 1000 - OY);
        if (!tile) {
            ctx.strokeStyle = "rgba(255,255,255,0.045)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = 0; x <= W; x += 2) {
                ctx.moveTo(x * TS, OY);
                ctx.lineTo(x * TS, 1000);
            }
            for (let y = 0; y <= H; y += 2) {
                ctx.moveTo(0, OY + y * TS);
                ctx.lineTo(1000, OY + y * TS);
            }
            ctx.stroke();
        }
        // Centre line
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 4;
        ctx.setLineDash([16, 14]);
        ctx.beginPath();
        ctx.moveTo(500, OY);
        ctx.lineTo(500, 1000);
        ctx.stroke();
        ctx.setLineDash([]);
        // Base zones
        for (let team = 0; team < 2; team++) {
            const [hx, hy] = HOME[team]!;
            const px = hx * TS;
            const py = OY + hy * TS;
            circle(ctx, px, py, ZONE_R * TS, TEAM_COL[team] + "33");
            ctx.strokeStyle = TEAM_COL[team] + "aa";
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(px, py, ZONE_R * TS, 0, Math.PI * 2);
            ctx.stroke();
        }
        // Walls
        const r = sd?.r ?? [];
        ctx.fillStyle = "#4a4f6e";
        for (let i = 0; i + 3 < r.length; i += 4) ctx.fillRect(r[i]! * TS, OY + r[i + 1]! * TS, r[i + 2]! * TS, r[i + 3]! * TS);
        if (!tile) {
            ctx.fillStyle = "#6e74a0";
            for (let i = 0; i + 3 < r.length; i += 4) ctx.fillRect(r[i]! * TS, OY + r[i + 1]! * TS, r[i + 2]! * TS, 4);
            ctx.fillStyle = "#2c2f45";
            for (let i = 0; i + 3 < r.length; i += 4)
                ctx.fillRect(r[i]! * TS, OY + (r[i + 1]! + r[i + 3]!) * TS - 4, r[i + 2]! * TS, 4);
        }

        const meIdx = names.findIndex((n) => n[0] === me);
        const myTeam = meIdx >= 0 ? names[meIdx]![2] : -1;

        const drawFlag = (x: number, y: number, team: number, scale: number) => {
            ctx.fillStyle = "#e8e8f0";
            ctx.fillRect(x - 2 * scale, y - 26 * scale, 4 * scale, 30 * scale);
            ctx.fillStyle = TEAM_COL[team]!;
            const wave = tile ? 0 : Math.sin(t / 120 + x) * 3 * scale;
            ctx.beginPath();
            ctx.moveTo(x + 2 * scale, y - 26 * scale);
            ctx.lineTo(x + 24 * scale, y - 18 * scale + wave);
            ctx.lineTo(x + 2 * scale, y - 10 * scale);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = "#fff";
            ctx.lineWidth = 2;
            ctx.stroke();
        };

        // Flags at home / dropped
        v.f.forEach(([st, fx, fy, ret], team) => {
            if (st === 1) return;
            const x = (fx! / 10) * TS;
            const y = OY + (fy! / 10) * TS;
            if (st === 2) {
                ctx.strokeStyle = TEAM_COL[team]!;
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.arc(x, y - 8, 20, -Math.PI / 2, -Math.PI / 2 + (ret! / 100) * Math.PI * 2);
                ctx.stroke();
            }
            drawFlag(x, y + 6, team, tile ? 1.4 : 1.2);
        });

        // Players
        const PRAD = 0.72 * TS;
        const drawP = (i: number) => {
            const q = v.p[i]!;
            const x = (q[0]! / 10) * TS;
            const y = OY + (q[1]! / 10) * TS;
            const fl = q[2]!;
            const team = names[i]?.[2] ?? 0;
            const badge = names[i]?.[1];
            const isMe = i === meIdx;
            if (fl & 4) {
                ctx.globalAlpha = 0.35;
                circle(ctx, x, y, PRAD, TEAM_COL[team]!);
                ctx.globalAlpha = 1;
                if (isMe || !tile) text(ctx, String(Math.ceil(q[3]! / 10)), x, y, isMe ? 20 : 12, "#fff");
                if (isMe) {
                    ctx.strokeStyle = "#fff";
                    ctx.lineWidth = 3;
                    ctx.beginPath();
                    ctx.arc(x, y, PRAD + 8, 0, Math.PI * 2);
                    ctx.stroke();
                }
                return;
            }
            if (fl & 2 && !tile) {
                circle(ctx, x, y, PRAD + 7, "rgba(255,255,255,0.18)");
            }
            if (fl & 1) {
                const pulse = 6 + Math.sin(t / 90) * 4;
                circle(ctx, x, y, PRAD + pulse + 4, TEAM_COL[1 - team] + "55");
            }
            // Thick team-color ring around the player's badge pattern.
            circle(ctx, x, y, PRAD, TEAM_COL[team]!);
            ctx.fillStyle = tile ? badgeColor(badge) : badgeFill(ctx, badge, PRAD * 0.75, x, y);
            ctx.beginPath();
            ctx.arc(x, y, PRAD * 0.66, 0, Math.PI * 2);
            ctx.fill();
            if (!tile) {
                ctx.strokeStyle = badgeAccent(badge);
                ctx.lineWidth = 1.5;
                ctx.stroke();
                ctx.strokeStyle = "rgba(0,0,0,0.5)";
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(x, y, PRAD, 0, Math.PI * 2);
                ctx.stroke();
            }
            if (isMe) {
                const cd = q[3]!;
                ctx.lineWidth = 5;
                ctx.strokeStyle = cd > 0 ? "rgba(255,255,255,0.45)" : "#9ffcff";
                ctx.beginPath();
                ctx.arc(x, y, PRAD + 6, -Math.PI / 2, -Math.PI / 2 + (1 - Math.min(1, cd / 30)) * Math.PI * 2);
                ctx.stroke();
                const k = tile ? 1.8 : 1;
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = 3 * k;
                ctx.beginPath();
                ctx.arc(x, y, PRAD + 14 * k + Math.sin(t / 130) * 3, 0, Math.PI * 2);
                ctx.stroke();
                ctx.fillStyle = "#fff";
                ctx.beginPath();
                ctx.moveTo(x, y - PRAD - 20 * k);
                ctx.lineTo(x - 11 * k, y - PRAD - 38 * k);
                ctx.lineTo(x + 11 * k, y - PRAD - 38 * k);
                ctx.closePath();
                ctx.fill();
            }
            if (fl & 1) drawFlag(x + PRAD * 0.5, y - PRAD * 0.1, 1 - team, tile ? 1.5 : 1.15);
        };
        for (let i = 0; i < v.p.length; i++) if (i !== meIdx) drawP(i);
        if (meIdx >= 0) drawP(meIdx);

        // Banner
        ctx.fillStyle = "#0a0c16";
        ctx.fillRect(0, 0, 1000, OY);
        ctx.fillStyle = TEAM_COL[0]!;
        ctx.fillRect(0, OY - 6, 500, 6);
        ctx.fillStyle = TEAM_COL[1]!;
        ctx.fillRect(500, OY - 6, 500, 6);
        const fs = tile ? 52 : 44;
        text(ctx, String(v.sc[0]), 420, OY / 2, fs, TEAM_COL[0]!, "center", tile ? 0 : 14);
        text(ctx, String(v.sc[1]), 580, OY / 2, fs, TEAM_COL[1]!, "center", tile ? 0 : 14);
        text(ctx, ":", 500, OY / 2, fs, "#fff");
        if (!tile) {
            text(ctx, "RED", 30, OY / 2, 26, TEAM_COL[0]!, "left");
            text(ctx, "BLUE", 970, OY / 2, 26, TEAM_COL[1]!, "right");
            // flag status pips
            v.f.forEach(([st], team) => {
                const x = team === 0 ? 200 : 760;
                text(ctx, st === 0 ? "SAFE" : st === 1 ? "TAKEN!" : "DROPPED", x + 20, OY / 2, 16, st === 0 ? "#8f8" : "#ffcc44", "center");
            });
        }
        if (myTeam >= 0) {
            ctx.strokeStyle = "#fff";
            ctx.lineWidth = 3;
            ctx.strokeRect(myTeam === 0 ? 380 : 540, 8, 80, OY - 22);
        }
        // Announcements
        if (v.m) {
            const [k, team, age] = v.m as number[];
            const msg =
                k === 1
                    ? `${TEAM_NAME[team!]} HAS THE FLAG!`
                    : k === 2
                      ? `${TEAM_NAME[team!]} SCORES!`
                      : k === 3
                        ? `${TEAM_NAME[team!]} FLAG RETURNED`
                        : `${TEAM_NAME[team!]} FLAG DROPPED`;
            const a = Math.max(0, Math.min(1, (25 - age!) / 6));
            ctx.globalAlpha = a;
            ctx.fillStyle = "rgba(0,0,0,0.6)";
            ctx.fillRect(0, OY + 20, 1000, 80);
            text(ctx, msg, 500, OY + 60, tile ? 54 : k === 2 ? 50 : 38, TEAM_COL[team!]!, "center", tile ? 0 : 16);
            ctx.globalAlpha = 1;
        }
        const solo = names.length > 0 && names.every((n) => n[2] === names[0]![2]);
        if (solo && !tile) text(ctx, "PRACTICE: GRAB THE OTHER FLAG AND BRING IT HOME", 500, 975, 18, "#fff");
        if (!tile) scanlines(ctx, 0.07);
    },
};
