import { describe, expect, test } from "bun:test";
import { DIRS } from "../shared/draw";
import { MAZES, maze, type MazeState } from "../shared/games/maze/index";
import type { Dir } from "../shared/types";
import { stubCtx } from "./stubCanvas";

function play(s: MazeState) {
    // skip the READY pause
    while (s.phase === "ready") maze.step(s, 50);
}

function run(s: MazeState, ms: number) {
    for (let t = 0; t < ms && !maze.over(s); t += 16) maze.step(s, 16);
}

/** Keep the drones locked in the pen so a test can move the player freely. */
function caged(s: MazeState) {
    for (const g of s.g) {
        g.mode = "pen";
    }
    s.lifeT = -1e9;
}

describe("maze chase", () => {
    test("maze layouts: every path cell reachable, no dead ends, mirrored", () => {
        expect(MAZES.length).toBeGreaterThanOrEqual(2);
        for (const m of MAZES) {
            const walk = (x: number, y: number) => y >= 0 && y < m.h && m.walk[y * m.w + (((x % m.w) + m.w) % m.w)]!;
            let total = 0;
            let first = -1;
            for (let y = 0; y < m.h; y++)
                for (let x = 0; x < m.w; x++) {
                    if (!walk(x, y)) continue;
                    total++;
                    if (first < 0) first = y * m.w + x;
                    const n = (["up", "down", "left", "right"] as Dir[]).filter((d) => walk(x + DIRS[d][0], y + DIRS[d][1])).length;
                    expect(n).toBeGreaterThanOrEqual(2);
                    expect(m.rows[y]![x]).toBe(m.rows[y]![m.w - 1 - x]!);
                }
            const seen = new Set([first]);
            const q = [first];
            while (q.length) {
                const c = q.pop()!;
                for (const d of ["up", "down", "left", "right"] as Dir[]) {
                    const nx = (((c % m.w) + DIRS[d][0]) % m.w + m.w) % m.w;
                    const ny = Math.floor(c / m.w) + DIRS[d][1];
                    if (!walk(nx, ny) || seen.has(ny * m.w + nx)) continue;
                    seen.add(ny * m.w + nx);
                    q.push(ny * m.w + nx);
                }
            }
            expect(seen.size).toBe(total);
            expect(m.dots.filter((d) => d === 2).length).toBe(4);
            expect(walk(m.start[0], m.start[1])).toBe(true);
            expect(walk(m.doorX, m.exitY)).toBe(true);
            expect(walk(m.bonus[0], m.bonus[1])).toBe(true);
        }
        expect(MAZES[0]!.rows.join()).not.toBe(MAZES[1]!.rows.join());
    });

    test("same seed + same inputs = same game", () => {
        const go = (seed: number) => {
            const s = maze.init(seed);
            const dirs: Dir[] = ["up", "left", "down", "right"];
            const trace: string[] = [];
            for (let f = 0; f < 3000 && !maze.over(s); f++) {
                if (f % 40 === 0) maze.input(s, { k: "dir", d: dirs[(f / 40) % 4]!, src: "swipe" });
                maze.step(s, 16.7);
                if (f % 100 === 0) trace.push(JSON.stringify(maze.view(s)));
            }
            return trace;
        };
        expect(go(77)).toEqual(go(77));
    });

    test("player moves left from the start and eats seeds for 10 each", () => {
        const s = maze.init(1);
        caged(s);
        play(s);
        const x0 = s.p.x;
        run(s, 500);
        expect(s.p.x).toBeLessThan(x0 - 2);
        expect(s.score).toBeGreaterThan(0);
        expect(s.score % 10).toBe(0);
    });

    test("buffered turn applies at the next intersection", () => {
        const s = maze.init(1);
        caged(s);
        play(s);
        const m = MAZES[0]!;
        // Start row (16) is a corridor. Press "up" right away: it cannot turn until an opening.
        maze.input(s, { k: "dir", d: "up", src: "swipe" });
        expect(s.want).toBe("up");
        run(s, 50);
        expect(s.p.dir).toBe("left"); // can't turn yet, keeps going
        // eventually it turns up at the first opening on the left
        let turned = false;
        for (let i = 0; i < 200 && !turned; i++) {
            maze.step(s, 16);
            if (s.p.dir === "up") turned = true;
        }
        expect(turned).toBe(true);
        expect(m.walk[(Math.round(s.p.y) - 1) * m.w + Math.round(s.p.x)] || s.p.y % 1 !== 0).toBe(true);
    });

    test("reversing is immediate", () => {
        const s = maze.init(1);
        caged(s);
        play(s);
        run(s, 120);
        maze.input(s, { k: "dir", d: "right", src: "key" });
        expect(s.p.dir).toBe("right");
        const x = s.p.x;
        run(s, 200);
        expect(s.p.x).toBeGreaterThan(x);
    });

    test("stick input steers too", () => {
        const s = maze.init(1);
        maze.input(s, { k: "stick", a: 0, m: 1 });
        expect(s.want).toBe("right");
        maze.input(s, { k: "stick", a: 0, m: 0 }); // release keeps the buffer
        expect(s.want).toBe("right");
    });

    test("power core frightens drones; eating them chains 200/400/800/1600", () => {
        const s = maze.init(3);
        play(s);
        const m = MAZES[0]!;
        // put the player right next to a power core
        const core = m.dots.findIndex((d) => d === 2);
        const cx = core % m.w;
        const cy = Math.floor(core / m.w);
        s.p = { x: cx, y: cy + 1, dir: null };
        s.want = "up";
        run(s, 200);
        expect(s.ft).toBeGreaterThan(0);
        expect(s.score).toBeGreaterThanOrEqual(50);
        const before = s.score;
        const vals: number[] = [];
        for (let i = 0; i < 4; i++) {
            const g = s.g[i]!;
            g.mode = "out";
            g.fr = true;
            g.x = s.p.x;
            g.y = s.p.y;
            g.dir = "left";
            const sc = s.score;
            maze.step(s, 16);
            vals.push(s.score - sc);
            expect(g.mode as string).toBe("eyes");
            run(s, 700); // eat freeze
        }
        expect(vals).toEqual([200, 400, 800, 1600]);
        expect(s.score - before).toBeGreaterThanOrEqual(3000);
        // eyes return to the pen and come back out
        run(s, 8000);
        expect(s.g.every((g) => g.mode !== "eyes")).toBe(true);
    });

    test("touching a normal drone costs a life; 3 lives then game over", () => {
        const s = maze.init(5);
        for (let life = 0; life < 3; life++) {
            play(s);
            const g = s.g[0]!;
            g.x = s.p.x;
            g.y = s.p.y;
            g.fr = false;
            maze.step(s, 16);
            expect(s.phase).toBe("dying");
            run(s, 2000);
        }
        expect(maze.over(s)).toBe(true);
        expect(maze.fx(s).some((f) => f.s === "over")).toBe(true);
        const v = maze.view(s);
        maze.render(stubCtx(), v, { t: 0, me: null, tile: false });
    });

    test("eating all dots clears the level and switches maze", () => {
        const s = maze.init(9);
        caged(s);
        play(s);
        // leave just one seed, right in front of the player
        s.dots.fill(0);
        const m = MAZES[0]!;
        s.dots[m.start[1] * m.w + m.start[0] - 1] = 1;
        s.left = 1;
        run(s, 300);
        expect(s.phase).toBe("clear");
        run(s, 2500);
        expect(s.level).toBe(2);
        expect(s.maze).toBe(1);
        expect(s.left).toBe(MAZES[1]!.dots.filter((d) => d > 0).length);
    });

    test("bonus item appears after 70 dots and scores when eaten", () => {
        const s = maze.init(9);
        caged(s);
        play(s);
        const m = MAZES[0]!;
        s.eaten = 69;
        s.p = { x: m.bonus[0] - 2, y: m.bonus[1], dir: null };
        s.dots[m.bonus[1] * m.w + m.bonus[0] - 1] = 1;
        s.dots[m.bonus[1] * m.w + m.bonus[0]] = 0;
        s.want = "right";
        run(s, 140);
        expect(s.bonus).toBeGreaterThan(0);
        expect(maze.view(s).b).toBe(0);
        const sc = s.score;
        run(s, 200);
        expect(s.score - sc).toBeGreaterThanOrEqual(100);
        expect(s.bonus).toBe(0);
    });

    test("drones leave the pen one at a time and roam on paths", () => {
        const s = maze.init(11);
        play(s);
        const outAt: number[] = [];
        for (let t = 0; t < 12000 && s.phase === "play"; t += 16) {
            maze.step(s, 16);
            s.g.forEach((g, i) => {
                if (g.mode === "out" && outAt[i] === undefined) outAt[i] = t;
            });
            const m = MAZES[s.maze]!;
            for (const g of s.g) {
                if (g.mode !== "out") continue;
                const x = ((Math.round(g.x) % m.w) + m.w) % m.w;
                expect(m.walk[Math.round(g.y) * m.w + x]).toBe(true);
            }
            // keep the player alive for this test
            if (s.phase !== "play") break;
        }
        expect(outAt[0]).toBe(0);
        const later = outAt.slice(1).filter((x) => x !== undefined);
        expect(later.length).toBeGreaterThan(0);
        for (let i = 1; i < later.length; i++) expect(later[i]!).toBeGreaterThanOrEqual(later[i - 1]!);
    });

    test("view is compact, JSON-safe and renders in all modes", () => {
        const s = maze.init(4);
        const ctx = stubCtx();
        for (let f = 0; f < 600; f++) {
            if (f % 50 === 0) maze.input(s, { k: "dir", d: (["up", "right", "down", "left"] as Dir[])[f % 4]!, src: "key" });
            maze.step(s, 16);
            if (f % 60 === 0) {
                const v = maze.view(s);
                const json = JSON.stringify(v);
                expect(json.length).toBeLessThan(2000);
                expect(JSON.parse(json)).toEqual(v);
                maze.render(ctx, v, { t: f * 16, me: null, tile: false });
                maze.render(ctx, v, { t: f * 16, me: null, tile: true });
            }
        }
        const p = maze.preview();
        expect(JSON.stringify(p).length).toBeLessThan(2000);
        maze.render(ctx, p, { t: 0, me: null, tile: false });
        maze.render(ctx, p, { t: 0, me: null, tile: true });
        // every phase renders
        for (let ph = 0; ph <= 4; ph++) {
            for (const pt of [0, 500, 1200, 1700]) {
                maze.render(ctx, { ...p, ph, pt, m: 1 }, { t: 100, me: null, tile: false });
                maze.render(ctx, { ...p, ph, pt }, { t: 100, me: null, tile: true });
            }
        }
        for (let b = 0; b < 6; b++) maze.render(ctx, { ...p, b, lv: b + 1 }, { t: 0, me: null, tile: false });
    });

    test("renders with and without the player's badge", () => {
        const ctx = stubCtx();
        const s = maze.init(5);
        const p = maze.preview();
        const views = [p, ...[0, 1, 2, 3, 4].flatMap((ph) => [0, 500, 1200].map((pt) => ({ ...p, ph, pt })))];
        for (let f = 0; f < 200; f++) {
            maze.step(s, 16);
            if (f % 40 === 0) views.push(maze.view(s));
        }
        for (const av of [undefined, { bg: 3, fg: 10, pat: 2 }, { bg: 11, fg: 0, pat: 0 }])
            for (const tile of [false, true]) for (const v of views) maze.render(ctx, v, { t: 100, me: null, tile, av });
    });
});
