// Maze chase. Eat every seed in the maze while four drones hunt you; power cores
// let you turn the tables. Original layouts (two, alternating per level), original
// "sprout" muncher and cyclops drone designs, original palette and sounds.
import { AVATAR_COLORS, avatarAccent, avatarFill, type Avatar } from "../../avatar";
import { DIRS, OPPOSITE, angleToDir, circle, clear, roundRect, scanlines, text } from "../../draw";
import { Rng } from "../../rng";
import type { Dir, Input, SoloGame, SoundTable } from "../../types";

// ---------------------------------------------------------------------------
// Mazes. Each is written as its left half (11 columns, the last one is the
// center column) and mirrored. Legend:
//   # wall   . seed   o power core   (space) empty path   S player start
//   - pen door (drones only)   = pen interior
// A path at column 0 is a side tunnel that wraps around.
const HALVES: string[][] = [
    [
        "###########",
        "#....#.....",
        "#o##.#.###.",
        "#.##...###.",
        "#....#.....",
        "#.##.#.#.##",
        "#.##...#...",
        "#.####.###.",
        "#..........",
        "###.##.###-",
        "###.##.#===",
        "   ....#===",
        "###.##.#===",
        "###.##.####",
        "#..........",
        "#.##.####.#",
        "#o.#......S",
        "##.#.#.###.",
        "#....#...#.",
        "#.######.#.",
        "#..........",
        "###########",
    ],
    [
        "###########",
        "#.........#",
        "#.###.###.#",
        "#o#...#....",
        "#.#.#.#.##.",
        "#...#......",
        "###.###.###",
        "   .#......",
        "###.#.###.#",
        "#.....#....",
        "#.###.#.##-",
        "#.#...#.#==",
        "#.#.#.#.#==",
        "#...#.#.###",
        "###.#......",
        "#.....###.#",
        "#o###.....#",
        "#...#.###.S",
        "###.#.#...#",
        "#.....#.###",
        "#.#####.###",
        "#..........",
        "###########",
    ],
];

interface MazeDef {
    w: number;
    h: number;
    rows: string[];
    walk: boolean[]; // walkable for the player / drones in grid mode
    dots: number[]; // initial 0 none, 1 seed, 2 power core
    doorX: number;
    doorY: number;
    exitY: number; // tile above the door where drones enter the maze
    penCY: number; // vertical center of the pen interior
    penHalf: number; // horizontal spacing for drones waiting in the pen
    start: [number, number];
    bonus: [number, number];
    tunnel: boolean; // has wrap-around tunnels
    // render geometry (constant, derived once)
    wallRuns: number[]; // x, y, len triples
    edges: number[]; // x1, y1, x2, y2 in tile units
}

function buildMaze(half: string[]): MazeDef {
    const rows = half.map((r) => {
        const l = r.slice(0, 11).padEnd(11, "#");
        return l + l.slice(0, 10).split("").reverse().join("");
    });
    const w = rows[0]!.length;
    const h = rows.length;
    const walk: boolean[] = [];
    const dots: number[] = [];
    let doorX = 10;
    let doorY = 9;
    let start: [number, number] = [10, h - 6];
    let penMinX = 99;
    let penMaxX = -1;
    let penMinY = 99;
    let penMaxY = -1;
    let tunnel = false;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const c = rows[y]![x]!;
            walk.push(c !== "#" && c !== "-" && c !== "=");
            dots.push(c === "." ? 1 : c === "o" ? 2 : 0);
            if (c === "-") {
                doorX = x;
                doorY = y;
            }
            if (c === "S") start = [x, y];
            if (c === "=") {
                penMinX = Math.min(penMinX, x);
                penMaxX = Math.max(penMaxX, x);
                penMinY = Math.min(penMinY, y);
                penMaxY = Math.max(penMaxY, y);
            }
            if (x === 0 && c !== "#") tunnel = true;
        }
    }
    const isWall = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && rows[y]![x] === "#";
    const wallRuns: number[] = [];
    for (let y = 0; y < h; y++) {
        let x = 0;
        while (x < w) {
            if (!isWall(x, y)) {
                x++;
                continue;
            }
            const sx = x;
            while (x < w && isWall(x, y)) x++;
            wallRuns.push(sx, y, x - sx);
        }
    }
    const edges: number[] = [];
    const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!isWall(x, y)) continue;
            if (inside(x, y - 1) && !isWall(x, y - 1)) edges.push(x, y, x + 1, y);
            if (inside(x, y + 1) && !isWall(x, y + 1)) edges.push(x, y + 1, x + 1, y + 1);
            if (inside(x - 1, y) && !isWall(x - 1, y)) edges.push(x, y, x, y + 1);
            if (inside(x + 1, y) && !isWall(x + 1, y)) edges.push(x + 1, y, x + 1, y + 1);
        }
    }
    return {
        w,
        h,
        rows,
        walk,
        dots,
        doorX,
        doorY,
        exitY: doorY - 1,
        penCY: (penMinY + penMaxY) / 2,
        penHalf: Math.min(1.5, (penMaxX - penMinX) / 2),
        start,
        bonus: [doorX, penMaxY + 2],
        tunnel,
        wallRuns,
        edges,
    };
}

export const MAZES: MazeDef[] = HALVES.map(buildMaze);

const DIR_LIST: Dir[] = ["up", "left", "down", "right"]; // drone tie-break order
const PHASE = { ready: 0, play: 1, dying: 2, clear: 3, over: 4 } as const;
type Phase = keyof typeof PHASE;

const READY_MS = 1500;
const DIE_MS = 1700;
const CLEAR_MS = 1900;
const EAT_PAUSE_MS = 550;
const BONUS_MS = 9000;
const EXTRA_LIFE_AT = 10000;

// Original bonus items, one per level (then the last one repeats).
const BONUS_PTS = [100, 300, 500, 700, 1000, 2000];

const GHOST_COLORS = ["#a6ff3a", "#b46bff", "#ffc93a", "#ff7fc8"];
// Scatter corners (tile coords; may lie outside the maze).
function scatterTarget(i: number, m: MazeDef): [number, number] {
    return [
        [m.w - 2, -3],
        [1, -3],
        [m.w - 1, m.h + 1],
        [0, m.h + 1],
    ][i] as [number, number];
}

interface Ent {
    x: number;
    y: number;
    dir: Dir | null;
}

type GMode = "pen" | "leave" | "out" | "eyes" | "enter";

interface Ghost extends Ent {
    i: number;
    mode: GMode;
    fr: boolean; // frightened
    homeX: number;
}

export interface MazeState {
    rng: Rng;
    maze: number;
    level: number;
    dots: number[];
    left: number; // dots left
    eaten: number; // dots eaten this level
    p: Ent;
    face: Dir;
    want: Dir | null;
    g: Ghost[];
    phase: Phase;
    pt: number; // ms in phase
    lifeT: number; // ms of play since the life / level started
    modeIdx: number;
    modeT: number;
    ft: number; // fright ms left
    chain: number;
    pause: number; // eat-a-drone freeze ms
    hideG: number; // drone index hidden during the freeze
    bonus: number; // ms left the bonus item is shown (0 = none)
    bonusShown: number; // how many bonus items appeared this level
    pop: { x: number; y: number; v: number; t: number } | null;
    score: number;
    lives: number;
    extra: boolean;
    chompAlt: boolean;
    sirenT: number;
    fx: string[];
}

export interface MazeView {
    m: number; // maze index
    d: string; // dot grid, one char per cell: 0 none, 1 seed, 2 core
    p: number[]; // x, y, face dir index, moving 0/1
    g: number[][]; // [x, y, dir index, kind (0 normal, 1 frightened, 2 eyes, 3 hidden), color index]
    ft: number; // fright ms left
    s: number;
    lv: number;
    li: number; // spare lives
    ph: number; // phase
    pt: number; // ms in phase
    b: number; // bonus type shown, -1 none
    pop: number[] | null; // x, y, points
}

// ---------------------------------------------------------------------------
// Rules by level.
function playerSpeed(lv: number) {
    return Math.min(9.6, 7.4 + 0.35 * (lv - 1)); // tiles per second
}
function ghostSpeed(lv: number) {
    return Math.min(9.4, 6.8 + 0.45 * (lv - 1));
}
function frightMs(lv: number) {
    return Math.max(1200, 6500 - 1000 * (lv - 1));
}
function schedule(lv: number): number[] {
    // scatter, chase, scatter, chase, ... (ms). The last chase lasts forever.
    return lv === 1 ? [7000, 20000, 7000, 20000, 5000, 20000, 5000] : [5000, 20000, 5000, 20000, 3000, 25000, 1000];
}
function releaseMs(lv: number): number[] {
    if (lv === 1) return [0, 1200, 4500, 8500];
    if (lv <= 3) return [0, 600, 2800, 5500];
    return [0, 300, 1500, 3000];
}

function walkable(m: MazeDef, x: number, y: number) {
    if (y < 0 || y >= m.h) return false;
    x = ((x % m.w) + m.w) % m.w;
    return m.walk[y * m.w + x]!;
}

function canGo(m: MazeDef, x: number, y: number, d: Dir) {
    const [dx, dy] = DIRS[d];
    return walkable(m, x + dx, y + dy);
}

/** Move an entity along the grid, asking `choose` for a direction at every tile center. */
function advance(m: MazeDef, e: Ent, dist: number, choose: (e: Ent, x: number, y: number) => Dir | null) {
    for (let guard = 0; dist > 1e-9 && guard < 10; guard++) {
        if (!e.dir) {
            const d = choose(e, Math.round(e.x), Math.round(e.y));
            if (!d) return;
            e.dir = d;
        }
        const [dx, dy] = DIRS[e.dir];
        const sgn = dx || dy;
        const cur = dx ? e.x : e.y;
        const target = sgn > 0 ? Math.floor(cur + 1e-6) + 1 : Math.ceil(cur - 1e-6) - 1;
        const toC = Math.abs(target - cur);
        if (dist < toC) {
            if (dx) e.x += dx * dist;
            else e.y += dy * dist;
            return;
        }
        if (dx) e.x = target;
        else e.y = target;
        dist -= toC;
        if (e.x < 0) e.x += m.w;
        if (e.x >= m.w) e.x -= m.w;
        e.dir = choose(e, Math.round(e.x), Math.round(e.y));
    }
}

function wrapDist(m: MazeDef, ax: number, ay: number, bx: number, by: number) {
    let dx = Math.abs(ax - bx);
    if (dx > m.w / 2) dx = m.w - dx;
    return Math.hypot(dx, ay - by);
}

// ---------------------------------------------------------------------------
function resetActors(s: MazeState) {
    const m = MAZES[s.maze]!;
    s.p = { x: m.start[0], y: m.start[1], dir: "left" };
    s.face = "left";
    s.want = "left";
    s.g = [0, 1, 2, 3].map((i) => {
        const homeX = i === 0 ? m.doorX : m.doorX + [0, 0, -1, 1][i]! * m.penHalf;
        return {
            i,
            x: i === 0 ? m.doorX : homeX,
            y: i === 0 ? m.exitY : m.penCY,
            dir: i === 0 ? ("left" as Dir) : null,
            mode: (i === 0 ? "out" : "pen") as GMode,
            fr: false,
            homeX: i === 0 ? m.doorX : homeX,
        };
    });
    s.lifeT = 0;
    s.modeIdx = 0;
    s.modeT = 0;
    s.ft = 0;
    s.chain = 0;
    s.pause = 0;
    s.hideG = -1;
    s.bonus = 0;
    s.pop = null;
}

export function startLevel(s: MazeState) {
    s.maze = (s.level - 1) % MAZES.length;
    const m = MAZES[s.maze]!;
    s.dots = m.dots.slice();
    s.left = s.dots.filter((d) => d > 0).length;
    s.eaten = 0;
    s.bonusShown = 0;
    resetActors(s);
    s.phase = "ready";
    s.pt = 0;
}

function addScore(s: MazeState, v: number) {
    s.score += v;
    if (!s.extra && s.score >= EXTRA_LIFE_AT) {
        s.extra = true;
        s.lives++;
        s.fx.push("life");
    }
}

function scatterPhase(s: MazeState) {
    return s.modeIdx % 2 === 0 && s.modeIdx < schedule(s.level).length;
}

function ghostTarget(s: MazeState, g: Ghost): [number, number] {
    const m = MAZES[s.maze]!;
    if (g.mode === "eyes") return [m.doorX, m.exitY];
    if (scatterPhase(s)) return scatterTarget(g.i, m);
    const px = Math.round(s.p.x);
    const py = Math.round(s.p.y);
    const [fx, fy] = DIRS[s.face];
    switch (g.i) {
        case 0: // direct chaser
            return [px, py];
        case 1: // ambusher: aims four tiles ahead of the player
            return [px + fx * 4, py + fy * 4];
        case 2: {
            // flanker: mirror of the chaser around a point two tiles ahead of the player
            const ax = px + fx * 2;
            const ay = py + fy * 2;
            const c = s.g[0]!;
            return [ax * 2 - Math.round(c.x), ay * 2 - Math.round(c.y)];
        }
        default: {
            // shy: chases from afar, backs off to its corner when close
            const d = wrapDist(m, g.x, g.y, s.p.x, s.p.y);
            return d > 7 ? [px, py] : scatterTarget(3, m);
        }
    }
}

function ghostChoose(s: MazeState, g: Ghost, x: number, y: number): Dir | null {
    const m = MAZES[s.maze]!;
    if (g.mode === "eyes" && x === m.doorX && y === m.exitY) {
        g.mode = "enter";
        return null;
    }
    const back = g.dir ? OPPOSITE[g.dir] : null;
    let opts = DIR_LIST.filter((d) => d !== back && canGo(m, x, y, d));
    if (!opts.length) opts = back ? [back] : [];
    if (!opts.length) return null;
    if (g.fr && g.mode === "out") return opts[s.rng.int(opts.length)]!;
    const [tx, ty] = ghostTarget(s, g);
    let best = opts[0]!;
    let bd = Infinity;
    for (const d of opts) {
        const [dx, dy] = DIRS[d];
        const dd = (x + dx - tx) ** 2 + (y + dy - ty) ** 2;
        if (dd < bd) {
            bd = dd;
            best = d;
        }
    }
    return best;
}

function ghostSpeedNow(s: MazeState, g: Ghost) {
    const m = MAZES[s.maze]!;
    if (g.mode === "eyes") return 15;
    const base = ghostSpeed(s.level);
    const row = m.rows[Math.round(g.y)];
    if (m.tunnel && row && row[0] !== "#" && (g.x < 2.5 || g.x > m.w - 3.5)) return base * 0.5;
    if (g.fr) return base * 0.6;
    if (g.i === 0 && s.left <= 20) return base * 1.08; // the chaser gets angry near the end
    return base;
}

function moveToward(cur: number, target: number, d: number) {
    if (Math.abs(target - cur) <= d) return target;
    return cur + Math.sign(target - cur) * d;
}

function penMove(s: MazeState, g: Ghost, h: number) {
    const m = MAZES[s.maze]!;
    if (g.mode === "pen") {
        g.y = m.penCY + Math.sin((s.lifeT + g.i * 300) / 180) * 0.28;
        if (s.lifeT >= releaseMs(s.level)[g.i]!) g.mode = "leave";
        return;
    }
    if (g.mode === "leave") {
        let d = (3.5 * h) / 1000;
        if (Math.abs(g.x - m.doorX) > 1e-6) {
            // slide to the door (and settle the bob) first
            const before = g.x;
            g.x = moveToward(g.x, m.doorX, d);
            g.y = moveToward(g.y, m.penCY, d);
            d -= Math.abs(g.x - before);
            if (d <= 0) return;
        }
        g.y = moveToward(g.y, m.exitY, d);
        if (g.y === m.exitY) {
            g.mode = "out";
            g.dir = "left";
        }
        return;
    }
    if (g.mode === "enter") {
        const d = (10 * h) / 1000;
        g.x = moveToward(g.x, m.doorX, d);
        g.y = moveToward(g.y, m.penCY, d);
        if (g.y === m.penCY && g.x === m.doorX) {
            g.mode = "leave";
            g.fr = false;
            g.dir = null;
        }
    }
}

function startFright(s: MazeState) {
    s.ft = frightMs(s.level);
    s.chain = 0;
    s.sirenT = 0;
    for (const g of s.g) {
        if (g.mode === "eyes" || g.mode === "enter") continue;
        g.fr = true;
        if (g.mode === "out" && g.dir) g.dir = OPPOSITE[g.dir];
    }
    s.fx.push("power");
}

function eatAt(s: MazeState) {
    const m = MAZES[s.maze]!;
    const x = ((Math.round(s.p.x) % m.w) + m.w) % m.w;
    const y = Math.round(s.p.y);
    const i = y * m.w + x;
    const d = s.dots[i];
    if (d) {
        s.dots[i] = 0;
        s.left--;
        s.eaten++;
        if (d === 1) {
            addScore(s, 10);
            s.fx.push(s.chompAlt ? "chomp2" : "chomp1");
            s.chompAlt = !s.chompAlt;
        } else {
            addScore(s, 50);
            startFright(s);
        }
        if ((s.eaten === 70 || s.eaten === 170) && s.bonusShown < 2) {
            s.bonusShown++;
            s.bonus = BONUS_MS;
        }
        if (s.left <= 0) {
            s.phase = "clear";
            s.pt = 0;
            s.fx.push("clear");
            return;
        }
    }
    if (s.bonus > 0 && x === m.bonus[0] && y === m.bonus[1] && Math.abs(s.p.x - x) < 0.5) {
        const v = BONUS_PTS[Math.min(s.level - 1, BONUS_PTS.length - 1)]!;
        addScore(s, v);
        s.bonus = 0;
        s.pop = { x, y, v, t: 1500 };
        s.fx.push("bonus");
    }
}

function collide(s: MazeState) {
    const m = MAZES[s.maze]!;
    for (const g of s.g) {
        if (g.mode !== "out" && g.mode !== "leave") continue;
        if (wrapDist(m, g.x, g.y, s.p.x, s.p.y) > 0.6) continue;
        if (g.fr) {
            const v = 200 * 2 ** Math.min(s.chain, 3);
            s.chain++;
            addScore(s, v);
            g.fr = false;
            if (g.mode === "leave" || g.dir === null) {
                // caught at the pen door: start the trip home from the exit tile
                g.x = m.doorX;
                g.y = m.exitY;
                g.dir = null;
            }
            g.mode = "eyes";
            s.pause = EAT_PAUSE_MS;
            s.hideG = g.i;
            s.pop = { x: g.x, y: g.y, v, t: EAT_PAUSE_MS + 400 };
            s.fx.push("eat");
            return;
        }
        s.phase = "dying";
        s.pt = 0;
        s.fx.push("die");
        return;
    }
}

function playerChoose(s: MazeState, x: number, y: number): Dir | null {
    const m = MAZES[s.maze]!;
    if (s.want && canGo(m, x, y, s.want)) return s.want;
    if (s.p.dir && canGo(m, x, y, s.p.dir)) return s.p.dir;
    return null;
}

function tick(s: MazeState, h: number) {
    const m = MAZES[s.maze]!;
    s.lifeT += h;

    if (s.ft > 0) {
        s.ft -= h;
        s.sirenT -= h;
        if (s.sirenT <= 0) {
            s.sirenT = 430;
            s.fx.push("siren");
        }
        if (s.ft <= 0) {
            s.ft = 0;
            for (const g of s.g) g.fr = false;
        }
    } else {
        const sch = schedule(s.level);
        if (s.modeIdx < sch.length) {
            s.modeT += h;
            if (s.modeT >= sch[s.modeIdx]!) {
                s.modeT = 0;
                s.modeIdx++;
                for (const g of s.g) if (g.mode === "out" && g.dir) g.dir = OPPOSITE[g.dir];
            }
        }
    }
    if (s.bonus > 0) s.bonus = Math.max(0, s.bonus - h);

    // Player. Forgive a turn pressed just after passing an intersection.
    const p = s.p;
    if (p.dir && s.want && s.want !== p.dir && s.want !== OPPOSITE[p.dir]) {
        const cx = Math.round(p.x);
        const cy = Math.round(p.y);
        const [dx, dy] = DIRS[p.dir];
        const past = dx ? (p.x - cx) * dx : (p.y - cy) * dy;
        if (past > 0 && past < 0.34 && canGo(m, cx, cy, s.want)) {
            p.x = cx;
            p.y = cy;
            p.dir = s.want;
        }
    }
    advance(m, p, (playerSpeed(s.level) * h) / 1000, (_e, x, y) => playerChoose(s, x, y));
    if (p.dir) s.face = p.dir;
    eatAt(s);
    if (s.phase !== "play") return;

    for (const g of s.g) {
        if (g.mode === "pen" || g.mode === "leave" || g.mode === "enter") penMove(s, g, h);
        else advance(m, g, (ghostSpeedNow(s, g) * h) / 1000, (_e, x, y) => ghostChoose(s, g, x, y));
    }
    collide(s);
}

// ---------------------------------------------------------------------------
const sounds: SoundTable = {
    chomp1: [{ f: 290, to: 470, d: 0.07, w: "triangle", v: 0.22 }],
    chomp2: [{ f: 470, to: 290, d: 0.07, w: "triangle", v: 0.22 }],
    power: [
        { f: 180, to: 720, d: 0.12, w: "square", v: 0.12 },
        { f: 240, to: 900, d: 0.12, w: "square", v: 0.12, at: 0.12 },
        { f: 300, to: 1100, d: 0.16, w: "square", v: 0.12, at: 0.24 },
    ],
    siren: [
        { f: 330, to: 560, d: 0.2, w: "triangle", v: 0.08 },
        { f: 560, to: 330, d: 0.2, w: "triangle", v: 0.08, at: 0.2 },
    ],
    eat: [
        { f: 160, to: 1500, d: 0.18, w: "square", v: 0.16 },
        { f: 1500, to: 2200, d: 0.1, w: "triangle", v: 0.12, at: 0.18 },
    ],
    bonus: [
        { f: 880, d: 0.07, w: "triangle", v: 0.2 },
        { f: 1320, d: 0.07, w: "triangle", v: 0.2, at: 0.07 },
        { f: 1760, d: 0.14, w: "triangle", v: 0.2, at: 0.14 },
    ],
    life: [
        { f: 660, d: 0.08 },
        { f: 990, d: 0.08, at: 0.1 },
        { f: 660, d: 0.08, at: 0.2 },
        { f: 990, d: 0.2, at: 0.3 },
    ],
    die: [
        { f: 760, to: 520, d: 0.16, w: "sawtooth", v: 0.16, at: 0.4 },
        { f: 640, to: 420, d: 0.16, w: "sawtooth", v: 0.16, at: 0.56 },
        { f: 540, to: 320, d: 0.16, w: "sawtooth", v: 0.16, at: 0.72 },
        { f: 440, to: 90, d: 0.4, w: "sawtooth", v: 0.18, at: 0.88 },
        { f: 2000, to: 400, d: 0.25, noise: true, v: 0.25, at: 1.3 },
    ],
    clear: [
        { f: 523, d: 0.09, w: "triangle" },
        { f: 784, d: 0.09, w: "triangle", at: 0.1 },
        { f: 659, d: 0.09, w: "triangle", at: 0.2 },
        { f: 1047, d: 0.09, w: "triangle", at: 0.3 },
        { f: 1319, d: 0.3, w: "triangle", at: 0.4 },
    ],
    start: [
        { f: 392, d: 0.1, w: "square", v: 0.12 },
        { f: 587, d: 0.1, w: "square", v: 0.12, at: 0.12 },
        { f: 494, d: 0.1, w: "square", v: 0.12, at: 0.24 },
        { f: 784, d: 0.1, w: "square", v: 0.12, at: 0.36 },
        { f: 740, d: 0.1, w: "square", v: 0.12, at: 0.48 },
        { f: 988, d: 0.3, w: "square", v: 0.12, at: 0.6 },
    ],
    over: [{ f: 420, to: 55, d: 1.1, w: "sawtooth", v: 0.22 }],
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export const maze: SoloGame<MazeState, MazeView> = {
    id: "maze",
    label: "Maze chase",
    kind: "solo",
    timeLimitSec: 180,
    help: "Swipe / arrows to steer (turns are remembered until the next corner) · eat every seed · power cores let you eat the drones",
    sounds,

    init(seed) {
        const s: MazeState = {
            rng: new Rng(seed),
            maze: 0,
            level: 1,
            dots: [],
            left: 0,
            eaten: 0,
            p: { x: 0, y: 0, dir: null },
            face: "left",
            want: null,
            g: [],
            phase: "ready",
            pt: 0,
            lifeT: 0,
            modeIdx: 0,
            modeT: 0,
            ft: 0,
            chain: 0,
            pause: 0,
            hideG: -1,
            bonus: 0,
            bonusShown: 0,
            pop: null,
            score: 0,
            lives: 3,
            extra: false,
            chompAlt: false,
            sirenT: 0,
            fx: ["start"],
        };
        startLevel(s);
        return s;
    },

    input(s, ev: Input) {
        if (s.phase === "over") return;
        let d: Dir | null = null;
        if (ev.k === "dir" || ev.k === "flick") d = ev.d;
        else if (ev.k === "stick" && ev.m > 0.35) d = angleToDir(ev.a);
        if (!d) return;
        s.want = d;
        // Reversing is always allowed immediately, even between tiles.
        if (s.phase === "play" && s.p.dir && d === OPPOSITE[s.p.dir]) {
            s.p.dir = d;
            s.face = d;
        }
    },

    step(s, dt) {
        if (s.phase === "over") return;
        s.pt += dt;
        if (s.pop) {
            s.pop.t -= dt;
            if (s.pop.t <= 0) s.pop = null;
        }
        switch (s.phase) {
            case "ready":
                if (s.pt >= READY_MS) {
                    s.phase = "play";
                    s.pt = 0;
                }
                return;
            case "dying":
                if (s.pt >= DIE_MS) {
                    s.lives--;
                    if (s.lives <= 0) {
                        s.lives = 0;
                        s.phase = "over";
                        s.pt = 0;
                        s.fx.push("over");
                    } else {
                        resetActors(s);
                        s.phase = "ready";
                        s.pt = 300; // a slightly shorter ready after a death
                    }
                }
                return;
            case "clear":
                if (s.pt >= CLEAR_MS) {
                    s.level++;
                    startLevel(s);
                    s.fx.push("start");
                }
                return;
        }
        // play
        if (s.pause > 0) {
            s.pause -= dt;
            if (s.pause <= 0) {
                s.pause = 0;
                s.hideG = -1;
            }
            return;
        }
        const n = Math.max(1, Math.ceil(dt / 16));
        for (let i = 0; i < n && s.phase === "play" && s.pause <= 0; i++) tick(s, dt / n);
    },

    fx(s) {
        const f = s.fx.map((x) => ({ s: x }));
        s.fx = [];
        return f;
    },

    score: (s) => s.score,
    over: (s) => s.phase === "over",

    view(s) {
        return {
            m: s.maze,
            d: s.dots.join(""),
            p: [r2(s.p.x), r2(s.p.y), DIR_LIST.indexOf(s.face), s.p.dir ? 1 : 0],
            g: s.g.map((g) => [
                r2(g.x),
                r2(g.y),
                g.dir ? DIR_LIST.indexOf(g.dir) : 2,
                g.i === s.hideG ? 3 : g.mode === "eyes" || g.mode === "enter" ? 2 : g.fr ? 1 : 0,
                g.i,
            ]),
            ft: Math.round(s.ft),
            s: s.score,
            lv: s.level,
            li: Math.max(0, s.lives - 1),
            ph: PHASE[s.phase],
            pt: Math.round(s.pt),
            b: s.bonus > 0 ? Math.min(s.level - 1, BONUS_PTS.length - 1) : -1,
            pop: s.pop ? [r2(s.pop.x), r2(s.pop.y), s.pop.v] : null,
        };
    },

    preview() {
        const m = MAZES[0]!;
        const d = m.dots
            .map((v, i) => {
                const x = i % m.w;
                const y = Math.floor(i / m.w);
                if (v === 2 && x < 10 && y < 10) return 0;
                if (v === 1 && ((y <= 8 && x <= 9) || (y === 14 && x >= 6) || (x === 4 && y >= 14))) return 0;
                return v;
            })
            .join("");
        return {
            m: 0,
            d,
            p: [7.4, 14, 3, 1],
            g: [
                [12.6, 14, 1, 1, 0],
                [16, 11.5, 2, 1, 1],
                [4, 6.3, 0, 2, 2],
                [11.5, 11.2, 0, 0, 3],
            ],
            ft: 4200,
            s: 2870,
            lv: 1,
            li: 2,
            ph: PHASE.play,
            pt: 0,
            b: 0,
            pop: [4, 6, 400],
        };
    },

    render(ctx, v, { t, tile, av }) {
        const m = MAZES[v.m] ?? MAZES[0]!;
        const CS = 40;
        const ox = (1000 - m.w * CS) / 2;
        const oy = 80 + (920 - m.h * CS) / 2;
        const pal = PALETTES[v.m % PALETTES.length]!;
        clear(ctx, "#06021a");

        // Walls
        const clearFlash = v.ph === PHASE.clear && v.pt > 400 && Math.floor(v.pt / 200) % 2 === 0;
        ctx.fillStyle = clearFlash ? "#ffffff" : tile ? pal.edge : pal.fill;
        if (tile) ctx.globalAlpha = 0.55;
        const R = m.wallRuns;
        for (let i = 0; i < R.length; i += 3) ctx.fillRect(ox + R[i]! * CS, oy + R[i + 1]! * CS, R[i + 2]! * CS, CS);
        ctx.globalAlpha = 1;
        if (!tile) {
            ctx.strokeStyle = clearFlash ? "#ffffff" : pal.edge;
            ctx.lineWidth = 4;
            ctx.lineCap = "round";
            ctx.shadowColor = pal.edge;
            ctx.shadowBlur = 14;
            ctx.beginPath();
            const E = m.edges;
            for (let i = 0; i < E.length; i += 4) {
                ctx.moveTo(ox + E[i]! * CS, oy + E[i + 1]! * CS);
                ctx.lineTo(ox + E[i + 2]! * CS, oy + E[i + 3]! * CS);
            }
            ctx.stroke();
            ctx.shadowBlur = 0;
        }
        // Pen door
        ctx.fillStyle = pal.door;
        ctx.fillRect(ox + m.doorX * CS - 4, oy + m.doorY * CS + CS / 2 - 4, CS + 8, 8);

        // Seeds and cores
        const dd = v.d;
        ctx.fillStyle = pal.dot;
        if (tile) {
            for (let i = 0; i < dd.length; i++) {
                const c = dd.charCodeAt(i);
                if (c === 48) continue;
                const x = ox + (i % m.w) * CS + CS / 2;
                const y = oy + Math.floor(i / m.w) * CS + CS / 2;
                const r = c === 50 ? 13 : 5;
                ctx.fillRect(x - r, y - r, r * 2, r * 2);
            }
        } else {
            ctx.beginPath();
            for (let i = 0; i < dd.length; i++) {
                if (dd.charCodeAt(i) !== 49) continue;
                const x = ox + (i % m.w) * CS + CS / 2;
                const y = oy + Math.floor(i / m.w) * CS + CS / 2;
                ctx.moveTo(x + 4.5, y);
                ctx.arc(x, y, 4.5, 0, Math.PI * 2);
            }
            ctx.fill();
            const pulse = 0.75 + 0.25 * Math.sin(t / 130);
            for (let i = 0; i < dd.length; i++) {
                if (dd.charCodeAt(i) !== 50) continue;
                const x = ox + (i % m.w) * CS + CS / 2;
                const y = oy + Math.floor(i / m.w) * CS + CS / 2;
                drawCore(ctx, x, y, 14 * pulse, t, pal);
            }
        }

        // Bonus item
        if (v.b >= 0) drawBonus(ctx, v.b, ox + m.bonus[0] * CS + CS / 2, oy + m.bonus[1] * CS + CS / 2, 17, tile);

        ctx.save();
        ctx.beginPath();
        ctx.rect(ox, oy, m.w * CS, m.h * CS);
        ctx.clip();

        // Drones
        const dying = v.ph === PHASE.dying || v.ph === PHASE.over;
        if (!dying && v.ph !== PHASE.clear) {
            for (const g of v.g) {
                const [gx, gy, gd, kind, ci] = g as [number, number, number, number, number];
                if (kind === 3) continue;
                drawDrone(ctx, ox + gx * CS + CS / 2, oy + gy * CS + CS / 2, CS * 0.47, DIR_LIST[gd]!, kind, ci, v.ft, t, tile);
            }
        }

        // Player
        const [px, py, pf, mv] = v.p as [number, number, number, number];
        const pcx = ox + px * CS + CS / 2;
        const pcy = oy + py * CS + CS / 2;
        if (v.ph === PHASE.dying || (v.ph === PHASE.over && v.pt < 200)) {
            drawPlayerDeath(ctx, pcx, pcy, CS * 0.48, v.ph === PHASE.dying ? v.pt : DIE_MS, tile, av);
        } else if (v.ph !== PHASE.over) {
            const mouth = mv ? Math.abs(Math.sin((px + py) * Math.PI)) : 0.35;
            drawPlayer(ctx, pcx, pcy, CS * 0.48, DIR_LIST[pf]!, mouth, tile, av);
            // wrap-around copy while inside a tunnel
            if (px < 0.5) drawPlayer(ctx, pcx + m.w * CS, pcy, CS * 0.48, DIR_LIST[pf]!, mouth, tile, av);
            if (px > m.w - 1.5) drawPlayer(ctx, pcx - m.w * CS, pcy, CS * 0.48, DIR_LIST[pf]!, mouth, tile, av);
        }
        ctx.restore();

        if (v.pop) text(ctx, String(v.pop[2]), ox + v.pop[0]! * CS + CS / 2, oy + v.pop[1]! * CS + CS / 2, 22, "#7ff9ff", "center", tile ? 0 : 10);

        // HUD
        text(ctx, "SCORE", 30, 24, 18, "#a99bff", "left");
        text(ctx, String(v.s).padStart(6, "0"), 30, 54, 30, "#ffffff", "left", tile ? 0 : 8);
        text(ctx, `LEVEL ${v.lv}`, 500, 42, 28, pal.edge, "center", tile ? 0 : 10);
        for (let i = 0; i < Math.min(v.li, 5); i++) drawPlayer(ctx, 950 - i * 44, 42, 16, "left", 0.35, true, av);
        drawBonus(ctx, Math.min(v.lv - 1, BONUS_PTS.length - 1), 720, 42, 14, true);

        if (v.ph === PHASE.ready) {
            const by = oy + m.bonus[1] * CS + CS / 2;
            text(ctx, v.lv > 1 && v.pt < 200 ? `LEVEL ${v.lv}` : "READY!", ox + (m.w * CS) / 2, by, 34, "#ffe14d", "center", tile ? 0 : 14);
        } else if (v.ph === PHASE.clear && v.pt > 300) {
            text(ctx, "CLEAR!", ox + (m.w * CS) / 2, oy + m.bonus[1] * CS + CS / 2, 38, "#7ff9ff", "center", tile ? 0 : 16);
        } else if (v.ph === PHASE.over) {
            ctx.fillStyle = "rgba(0,0,0,0.7)";
            ctx.fillRect(0, 420, 1000, 160);
            text(ctx, "GAME OVER", 500, 500, 64, "#ff5c8a", "center", tile ? 0 : 20);
        }
        if (!tile) scanlines(ctx, 0.1);
    },
};

// ---------------------------------------------------------------------------
// Art
interface Palette {
    fill: string;
    edge: string;
    door: string;
    dot: string;
    core: string;
}
const PALETTES: Palette[] = [
    { fill: "#1c0838", edge: "#ff4fd8", door: "#ffd0f4", dot: "#ffe2b8", core: "#7ff9ff" },
    { fill: "#2a1300", edge: "#ffae2e", door: "#fff0c8", dot: "#d9fff1", core: "#ff6fd2" },
];

function drawCore(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, t: number, pal: Palette) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(t / 600);
    ctx.shadowColor = pal.core;
    ctx.shadowBlur = 16;
    ctx.fillStyle = pal.core;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const rr = i % 2 ? r * 0.5 : r;
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    circle(ctx, 0, 0, r * 0.3, "#ffffff");
    ctx.restore();
}

/**
 * The "sprout" muncher: a round mint critter with a leaf on top and one eye. With the
 * player's badge, its body wears the badge pattern, outlined in the pattern color.
 */
function drawPlayer(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, face: Dir, mouth: number, tile: boolean, av?: Avatar) {
    ctx.save();
    ctx.translate(x, y);
    if (face === "left") ctx.scale(-1, 1);
    else if (face === "up") ctx.rotate(-Math.PI / 2);
    else if (face === "down") ctx.rotate(Math.PI / 2);
    const open = 0.08 + mouth * 0.75;
    ctx.fillStyle = !av ? "#3ff2b5" : tile ? (AVATAR_COLORS[av.bg] ?? "#3ff2b5") : avatarFill(ctx, av, 14);
    ctx.beginPath();
    ctx.moveTo(-r * 0.05, 0);
    ctx.arc(0, 0, r, open, Math.PI * 2 - open);
    ctx.closePath();
    ctx.fill();
    if (av && !tile) {
        ctx.strokeStyle = av.pat ? avatarAccent(av) : "#ffffff";
        ctx.lineWidth = Math.max(1.5, r * 0.1);
        ctx.lineJoin = "round";
        ctx.stroke();
    }
    if (!tile) {
        // belly shade
        ctx.fillStyle = "rgba(0,60,50,0.25)";
        ctx.beginPath();
        ctx.arc(0, 0, r, Math.PI * 0.35, Math.PI * 0.95);
        ctx.lineTo(0, 0);
        ctx.fill();
        // leaf
        ctx.fillStyle = "#c6ff3a";
        ctx.beginPath();
        ctx.moveTo(-r * 0.15, -r * 0.9);
        ctx.quadraticCurveTo(-r * 0.2, -r * 1.55, -r * 0.8, -r * 1.35);
        ctx.quadraticCurveTo(-r * 0.6, -r * 0.95, -r * 0.15, -r * 0.9);
        ctx.fill();
        // eye
        circle(ctx, r * 0.1, -r * 0.48, r * 0.24, "#ffffff");
        circle(ctx, r * 0.17, -r * 0.48, r * 0.12, "#10102a");
    } else {
        circle(ctx, r * 0.1, -r * 0.48, r * 0.2, "#10102a");
    }
    ctx.restore();
}

function drawPlayerDeath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, pt: number, tile: boolean, av?: Avatar) {
    if (pt < 400) {
        drawPlayer(ctx, x, y, r, "right", 0.3, tile, av);
        return;
    }
    const k = Math.min(1, (pt - 400) / 1000);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(k * Math.PI * 5);
    if (k < 0.85) {
        ctx.globalAlpha = 1 - k * 0.6;
        drawPlayer(ctx, 0, 0, r * (1 - k), "right", k, tile, av);
    }
    ctx.restore();
    if (k > 0.5) {
        const q = (k - 0.5) * 2;
        for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4;
            circle(ctx, x + Math.cos(a) * r * 1.6 * q, y + Math.sin(a) * r * 1.6 * q, 4 * (1 - q) + 1, av ? (AVATAR_COLORS[av.bg] ?? "#c6ff3a") : "#c6ff3a");
        }
    }
    ctx.globalAlpha = 1;
}

/** Cyclops drone: rounded capsule body, one big eye, antenna, jet flame. */
function drawDrone(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    dir: Dir,
    kind: number,
    ci: number,
    ft: number,
    t: number,
    tile: boolean,
) {
    const [dx, dy] = DIRS[dir];
    if (kind === 2) {
        // eyes only
        circle(ctx, x, y, r * 0.42, "#ffffff");
        circle(ctx, x + dx * r * 0.18, y + dy * r * 0.18, r * 0.2, "#2846ff");
        return;
    }
    const scared = kind === 1;
    const flash = scared && ft < 1800 && Math.floor(t / 180) % 2 === 0;
    const body = scared ? (flash ? "#f2f2ff" : "#2c3cff") : GHOST_COLORS[ci]!;
    const hover = tile ? 0 : Math.sin(t / 140 + ci) * 2;
    const yy = y + hover;
    if (!tile) {
        // jet flame
        const fl = r * (0.35 + 0.15 * Math.sin(t / 40 + ci * 2));
        ctx.fillStyle = scared ? "#9ab0ff" : "#ff8a3a";
        ctx.beginPath();
        ctx.moveTo(x - r * 0.35, yy + r * 0.7);
        ctx.lineTo(x, yy + r * 0.7 + fl);
        ctx.lineTo(x + r * 0.35, yy + r * 0.7);
        ctx.fill();
        // antenna
        ctx.strokeStyle = body;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x, yy - r * 0.8);
        ctx.lineTo(x + r * 0.25, yy - r * 1.15);
        ctx.stroke();
        circle(ctx, x + r * 0.25, yy - r * 1.15, 4, scared ? "#ffffff" : "#fff6a0");
    }
    ctx.fillStyle = body;
    roundRect(ctx, x - r * 0.9, yy - r * 0.85, r * 1.8, r * 1.6, r * 0.6);
    ctx.fill();
    if (!tile) {
        // side fins
        ctx.fillRect(x - r * 1.08, yy - r * 0.1, r * 0.25, r * 0.55);
        ctx.fillRect(x + r * 0.83, yy - r * 0.1, r * 0.25, r * 0.55);
    }
    if (scared) {
        const c = flash ? "#ff3d5a" : "#ffffff";
        circle(ctx, x - r * 0.32, yy - r * 0.25, r * 0.13, c);
        circle(ctx, x + r * 0.32, yy - r * 0.25, r * 0.13, c);
        ctx.strokeStyle = c;
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let i = 0; i <= 6; i++) {
            const px = x - r * 0.5 + (i * r) / 6;
            const py = yy + r * 0.3 + (i % 2 ? -r * 0.12 : r * 0.08);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.stroke();
        return;
    }
    circle(ctx, x, yy - r * 0.08, r * 0.5, "#ffffff");
    circle(ctx, x + dx * r * 0.2, yy - r * 0.08 + dy * r * 0.2, r * 0.24, "#16123a");
    if (!tile) circle(ctx, x + dx * r * 0.2 - r * 0.08, yy - r * 0.16 + dy * r * 0.2, r * 0.07, "#ffffff");
}

function drawBonus(ctx: CanvasRenderingContext2D, type: number, x: number, y: number, r: number, tile: boolean) {
    ctx.save();
    ctx.translate(x, y);
    switch (type) {
        case 0: // swirl lollipop
            ctx.fillStyle = "#f4f0ff";
            ctx.fillRect(-r * 0.08, 0, r * 0.16, r);
            circle(ctx, 0, -r * 0.25, r * 0.7, "#ff5fa8");
            circle(ctx, 0, -r * 0.25, r * 0.45, "#ffe14d");
            circle(ctx, 0, -r * 0.25, r * 0.2, "#ff5fa8");
            break;
        case 1: // gem
            ctx.fillStyle = "#4ff0ff";
            ctx.beginPath();
            ctx.moveTo(0, -r);
            ctx.lineTo(r * 0.9, -r * 0.2);
            ctx.lineTo(0, r);
            ctx.lineTo(-r * 0.9, -r * 0.2);
            ctx.closePath();
            ctx.fill();
            if (!tile) {
                ctx.fillStyle = "rgba(255,255,255,0.6)";
                ctx.fillRect(-r * 0.3, -r * 0.5, r * 0.25, r * 0.4);
            }
            break;
        case 2: // cupcake
            ctx.fillStyle = "#c07a3a";
            ctx.fillRect(-r * 0.6, 0, r * 1.2, r * 0.9);
            circle(ctx, 0, -r * 0.05, r * 0.75, "#ff9ad8");
            circle(ctx, 0, -r * 0.75, r * 0.2, "#ff3d5a");
            break;
        case 3: // rocket
            ctx.fillStyle = "#e8e8ff";
            roundRect(ctx, -r * 0.35, -r, r * 0.7, r * 1.6, r * 0.35);
            ctx.fill();
            ctx.fillStyle = "#ff5a3a";
            ctx.fillRect(-r * 0.7, r * 0.2, r * 0.35, r * 0.5);
            ctx.fillRect(r * 0.35, r * 0.2, r * 0.35, r * 0.5);
            circle(ctx, 0, -r * 0.3, r * 0.18, "#3aa0ff");
            break;
        case 4: // crown
            ctx.fillStyle = "#ffd23a";
            ctx.beginPath();
            ctx.moveTo(-r, r * 0.6);
            ctx.lineTo(-r, -r * 0.5);
            ctx.lineTo(-r * 0.5, 0);
            ctx.lineTo(0, -r * 0.8);
            ctx.lineTo(r * 0.5, 0);
            ctx.lineTo(r, -r * 0.5);
            ctx.lineTo(r, r * 0.6);
            ctx.closePath();
            ctx.fill();
            break;
        default: // trophy
            ctx.fillStyle = "#ffcf3a";
            ctx.beginPath();
            ctx.arc(0, -r * 0.3, r * 0.7, 0, Math.PI);
            ctx.closePath();
            ctx.fill();
            ctx.fillRect(-r * 0.7, -r * 0.6, r * 1.4, r * 0.35);
            ctx.fillRect(-r * 0.12, r * 0.3, r * 0.24, r * 0.4);
            ctx.fillRect(-r * 0.5, r * 0.7, r, r * 0.25);
            break;
    }
    ctx.restore();
}
