import { describe, expect, test } from "bun:test";
import {
    ALIVE,
    CELL,
    COLS,
    GOAL,
    HOME,
    LOG,
    MEDIAN,
    OUT,
    POCKETS,
    RIV0,
    ROAD,
    SHELL,
    SPLASHED,
    SQUASHED,
    START,
    buildLanes,
    hopper,
    objLeft,
    phase,
    type HopperState,
} from "../shared/games/hopper/index";
import { Rng } from "../shared/rng";
import type { ArenaPlayer, Dir } from "../shared/types";
import { stubCtx } from "./stubCanvas";

const COLORS = ["#ff4d4d", "#ff9f1a", "#ffd93d", "#6bdc4b", "#1dd3b0", "#27c4ff"];
function players(n: number): ArenaPlayer[] {
    return Array.from({ length: n }, (_, i) => ({
        id: `p${i}`,
        name: "",
        color: COLORS[i % COLORS.length]!,
        av: { bg: i % 12, fg: (i + 3) % 12, pat: i % 8 },
    }));
}
function run(s: HopperState, ms: number) {
    for (let t = 0; t < ms; t += 50) hopper.step(s, 50);
}
const F = (s: HopperState, id: string) => s.fs.find((f) => f.id === id)!;
const key = (s: HopperState, id: string, d: Dir) => hopper.input(s, id, { k: "dir", d, src: "key" });
const laneAt = (s: HopperState, row: number) => s.lanes.findIndex((l) => l.y === row);

/** Make a road lane harmless (objects parked far away) so frogs can cross it in tests. */
function clearRoad(s: HopperState) {
    for (const l of s.lanes) {
        if (l.k !== ROAD) continue;
        l.v = 0;
        l.o = l.o.map(() => l.w - 0.01); // left edge = w - n - 0.01 > COLS: parked off-board
    }
}

describe("hopper", () => {
    test("lanes are deterministic from the seed", () => {
        expect(buildLanes(new Rng(7))).toEqual(buildLanes(new Rng(7)));
        expect(buildLanes(new Rng(7))).not.toEqual(buildLanes(new Rng(8)));
        const a = hopper.init(99, players(3), false);
        const b = hopper.init(99, players(3), false);
        expect(a.lanes).toEqual(b.lanes);
        for (const l of a.lanes) {
            expect(l.w).toBeGreaterThanOrEqual(COLS + l.n);
            if (l.k === ROAD) expect(l.y).toBeGreaterThan(MEDIAN);
            else expect(l.y).toBeLessThan(MEDIAN);
        }
        // Object positions derive from the static description + elapsed time.
        run(a, 3000);
        const P = phase(a.time / 1000, a.ramp, a.max);
        a.lanes.forEach((l, li) => l.o.forEach((_, i) => expect(a.xs[li]![i]).toBeCloseTo(objLeft(l, i, P), 9)));
        // Static round-trips through JSON with identical numbers.
        const v = JSON.parse(JSON.stringify(hopper.view(a)));
        expect(v.static.data.L).toEqual(a.lanes);
    });

    test("speed ramps up over time in a scored round but not in practice", () => {
        expect(phase(10, 0, 1)).toBe(10);
        const r = 0.006;
        expect(phase(100, r, 2)).toBeCloseTo(100 + (r * 100 * 100) / 2, 6);
        // capped: slope becomes m
        expect(phase(400, r, 2) - phase(399, r, 2)).toBeCloseTo(2, 6);
        expect(hopper.init(1, players(1), true).ramp).toBe(0);
        expect(hopper.init(1, players(1), false).ramp).toBeGreaterThan(0);
    });

    test("hopping moves one cell, scores forward rows once, blocked at the bottom", () => {
        const s = hopper.init(3, players(1), false);
        clearRoad(s);
        const f = F(s, "p0");
        const x0 = f.x;
        key(s, "p0", "down");
        expect(f.y).toBe(START);
        key(s, "p0", "left");
        expect(f.x).toBe(x0 - 1);
        run(s, 200);
        key(s, "p0", "up");
        expect(f.y).toBe(START - 1);
        expect(f.score).toBe(10);
        expect(f.face).toBe(0);
        // A second key before the hop finishes is buffered, not lost or doubled.
        key(s, "p0", "down");
        key(s, "p0", "down");
        expect(f.y).toBe(START - 1);
        run(s, 150);
        expect(f.y).toBe(START);
        run(s, 150);
        key(s, "p0", "up");
        expect(f.y).toBe(START - 1);
        expect(f.score).toBe(10); // row already reached this life
        expect(hopper.fx(s).filter((x) => x.s === "hop" && x.p === "p0").length).toBeGreaterThanOrEqual(3);
    });

    test("one swipe = one hop (rapid duplicate swipe dirs ignored)", () => {
        const s = hopper.init(3, players(1), false);
        clearRoad(s);
        const f = F(s, "p0");
        const sw = (d: Dir) => hopper.input(s, "p0", { k: "dir", d, src: "swipe" });
        sw("up");
        sw("up");
        hopper.step(s, 50);
        sw("up");
        run(s, 300);
        expect(f.y).toBe(START - 1);
        run(s, 200);
        sw("up"); // a new swipe later
        run(s, 200);
        expect(f.y).toBe(START - 2);
        sw("left");
        expect(f.x).toBe(f.col + 0.5 - 1);
    });

    test("frogs ride logs and drown in the water", () => {
        const s = hopper.init(11, players(2), true);
        const li = s.lanes.findIndex((l) => l.k === LOG);
        const l = s.lanes[li]!;
        hopper.step(s, 50);
        // Find a log whose center is well inside the board.
        let i = 0;
        for (; i < l.o.length; i++) {
            const c = s.xs[li]![i]! + l.n / 2;
            if (c > 4 && c < COLS - 4) break;
        }
        if (i === l.o.length) {
            // shift the first log into view
            l.o[0] = l.o[0]! - (s.xs[li]![0]! - 5);
            hopper.step(s, 50);
            i = 0;
        }
        const f = F(s, "p0");
        f.y = l.y;
        f.x = s.xs[li]![i]! + l.n / 2;
        const x0 = f.x;
        run(s, 1000);
        expect(f.st).toBe(ALIVE);
        expect(f.x - x0).toBeCloseTo(l.v * 1.0, 1);
        // Drowning: a frog placed in open water splashes.
        const g = F(s, "p1");
        g.y = l.y;
        const xs = s.xs[li]!;
        let water = -1;
        for (let x = 0.5; x < COLS; x += 0.25) {
            if (xs.every((xl) => x < xl - 0.5 || x > xl + l.n + 0.5)) {
                water = x;
                break;
            }
        }
        expect(water).toBeGreaterThan(0);
        g.x = water;
        hopper.step(s, 50);
        expect(g.st).toBe(SPLASHED);
        expect(hopper.fx(s)).toContainEqual({ p: "p1", s: "splash" });
    });

    test("carried off the edge of the board splashes", () => {
        const s = hopper.init(11, players(1), true);
        const li = s.lanes.findIndex((l) => l.k === LOG);
        const l = s.lanes[li]!;
        // Make one long log cover the whole row and move fast.
        l.n = COLS + 4;
        l.w = COLS * 3;
        l.o = l.o.map((_, i) => (i === 0 ? COLS + 2 : COLS * 2.5));
        l.v = l.v > 0 ? 6 : -6;
        hopper.step(s, 50);
        const f = F(s, "p0");
        f.y = l.y;
        f.x = l.v > 0 ? COLS - 0.5 : 0.5;
        hopper.step(s, 50);
        expect(f.st).toBe(ALIVE);
        run(s, 300);
        expect(f.st).toBe(SPLASHED);
    });

    test("vehicles squash; frogs never collide with each other", () => {
        const s = hopper.init(5, players(3), false);
        hopper.step(s, 50);
        const li = s.lanes.findIndex((l) => l.k === ROAD);
        const l = s.lanes[li]!;
        const xs = s.xs[li]!;
        const vi = xs.findIndex((xl) => xl > 0 && xl + l.n < COLS);
        const f = F(s, "p0");
        f.y = l.y;
        f.x = vi >= 0 ? xs[vi]! + l.n / 2 : 7.5;
        if (vi < 0) l.o[0] = l.o[0]! - (xs[0]! - 7);
        hopper.step(s, 50);
        expect(f.st).toBe(SQUASHED);
        expect(f.lives).toBe(2);
        // Two frogs in the same safe cell both survive and both can hop.
        const a = F(s, "p1");
        const b = F(s, "p2");
        a.x = b.x = 4.5;
        a.y = b.y = MEDIAN;
        run(s, 500);
        expect(a.st).toBe(ALIVE);
        expect(b.st).toBe(ALIVE);
        expect(a.x).toBe(b.x);
        key(s, "p1", "left");
        key(s, "p2", "left");
        expect(a.x).toBe(3.5);
        expect(b.x).toBe(3.5);
    });

    test("pockets fill, score, and a full set levels up", () => {
        const s = hopper.init(2, players(1), false);
        const f = F(s, "p0");
        const fill = (k: number) => {
            f.y = RIV0;
            f.x = POCKETS[k]! + 0.5;
            f.st = ALIVE;
            f.hopCd = 0;
            f.trip = 20000;
            const sc = f.score;
            key(s, "p0", "up");
            expect(f.st).toBe(HOME);
            expect(f.y).toBe(GOAL);
            expect(f.score).toBe(sc + 50 + 200);
            run(s, 800);
            expect(f.y).toBe(START);
            expect(f.st).toBe(ALIVE);
        };
        fill(0);
        expect(f.mask).toBe(1);
        expect(hopper.fx(s)).toContainEqual({ p: "p0", s: "home" });
        // A filled pocket or the hedge blocks the hop.
        f.y = RIV0;
        f.x = POCKETS[0]! + 0.5;
        f.hopCd = 0;
        key(s, "p0", "up");
        expect(f.y).toBe(RIV0);
        f.x = POCKETS[0]! + 2;
        key(s, "p0", "up");
        expect(f.y).toBe(RIV0);
        fill(1);
        fill(2);
        fill(3);
        const lives = f.lives;
        f.y = RIV0;
        f.x = POCKETS[4]! + 0.5;
        f.hopCd = 0;
        f.trip = 20000;
        key(s, "p0", "up");
        expect(f.lvl).toBe(2);
        expect(f.mask).toBe(0);
        expect(f.lives).toBe(lives + 1);
        const fx = hopper.fx(s).map((x) => x.s);
        expect(fx).toContain("level");
        expect(fx).toContain("extra");
        expect(hopper.scores(s).p0).toBe(f.score);
    });

    test("lives run out: alive() false, over() when everyone is out", () => {
        const s = hopper.init(4, players(2), false);
        const kill = (id: string) => {
            const f = F(s, id);
            f.y = RIV0 + 1;
            f.x = -5; // off-board in the river
            run(s, 100);
            expect(f.st).toBe(SPLASHED);
            run(s, 1300);
        };
        kill("p0");
        kill("p0");
        expect(hopper.alive(s, "p0")).toBe(true);
        expect(F(s, "p0").st).toBe(ALIVE);
        kill("p0");
        expect(F(s, "p0").st).toBe(OUT);
        expect(hopper.alive(s, "p0")).toBe(false);
        expect(hopper.over(s)).toBe(false);
        // Out frogs ignore input.
        key(s, "p0", "up");
        expect(F(s, "p0").st).toBe(OUT);
        kill("p1");
        kill("p1");
        kill("p1");
        expect(hopper.over(s)).toBe(true);
        expect(hopper.alive(s, "nobody")).toBe(false);
    });

    test("trip timer runs out", () => {
        const s = hopper.init(4, players(1), false);
        clearRoad(s);
        run(s, 30100);
        expect(F(s, "p0").lives).toBe(2);
    });

    test("demo: quick respawn, no lives lost, never over", () => {
        const s = hopper.init(4, players(1), true);
        const f = F(s, "p0");
        for (let k = 0; k < 5; k++) {
            f.y = RIV0 + 1;
            f.x = -5;
            run(s, 100);
            expect(f.st).toBe(SPLASHED);
            run(s, 800);
            expect(f.st).toBe(ALIVE);
            expect(f.y).toBe(START);
        }
        expect(f.lives).toBe(3);
        expect(hopper.over(s)).toBe(false);
        expect(hopper.alive(s, "p0")).toBe(true);
    });

    test("join / leave / odd input robustness", () => {
        const s = hopper.init(4, players(2), true);
        const v1 = hopper.view(s).static!.ver;
        hopper.join(s, players(3)[2]!);
        hopper.join(s, players(3)[2]!); // duplicate ignored
        expect(s.fs.length).toBe(3);
        const v2 = hopper.view(s);
        expect(v2.static!.ver).toBeGreaterThan(v1);
        expect((v2.static!.data as { p: unknown[] }).p.length).toBe(3);
        hopper.leave(s, "p0");
        hopper.leave(s, "p0");
        hopper.leave(s, "ghost");
        expect(s.fs.length).toBe(2);
        expect(hopper.view(s).p.length).toBe(2);
        for (const ev of [
            { k: "act" },
            { k: "act2" },
            { k: "tap", x: 5, y: 5 },
            { k: "stick", a: 1, m: 1 },
            { k: "flick", d: "up" },
            { k: "dirUp", d: "up" },
            { k: "dir", d: "up", src: "key" },
        ] as const) {
            hopper.input(s, "ghost", ev);
            hopper.input(s, "p1", ev);
        }
        run(s, 1000);
        // Empty game.
        const e = hopper.init(1, [], false);
        run(e, 200);
        expect(hopper.over(e)).toBe(false);
        expect(JSON.stringify(hopper.view(e)).length).toBeGreaterThan(0);
    });

    test("view sizes stay small", () => {
        for (const [n, max] of [
            [30, 3000],
            [60, 6000],
        ] as const) {
            const s = hopper.init(9, players(n), false);
            run(s, 2000);
            for (let i = 0; i < n; i++) key(s, `p${i}`, i % 2 ? "up" : "left");
            run(s, 70000);
            // worst-ish case: big scores and timers
            for (const f of s.fs) f.score = 123456;
            const { static: st, ...dyn } = hopper.view(s);
            const len = JSON.stringify(dyn).length;
            console.log(`hopper view ${n} frogs: ${len} B per tick, static ${JSON.stringify(st).length} B`);
            expect(len).toBeLessThan(max);
        }
    });

    test("render preview and stepped views without throwing", () => {
        const ctx = stubCtx();
        const pv = hopper.preview();
        expect(pv.p.length).toBeGreaterThanOrEqual(6);
        for (const tile of [false, true]) {
            hopper.render(ctx, pv, { t: 1000, me: null, tile });
            hopper.render(ctx, pv, { t: 1000, me: "p2", tile });
        }
        const s = hopper.init(6, players(8), false);
        for (let k = 0; k < 40; k++) {
            for (let i = 0; i < 8; i++) key(s, `p${i}`, (["up", "left", "right", "up"] as Dir[])[(i + k) % 4]!);
            run(s, 250);
            const { static: st, ...rest } = hopper.view(s);
            const v = JSON.parse(JSON.stringify({ ...rest, staticData: st!.data }));
            for (const tile of [false, true]) {
                hopper.render(ctx, v, { t: k * 250, me: null, tile });
                hopper.render(ctx, v, { t: k * 250, me: "p1", tile });
                hopper.render(ctx, v, { t: k * 250, me: "stranger", tile });
            }
        }
        // Missing static data must not throw either.
        hopper.render(ctx, { t: 0, p: [[100, START, 0, 0, 3, 0, 0, 1, 30]] }, { t: 0, me: "p0", tile: false });
    });

    test("step with 60 frogs is fast", () => {
        const s = hopper.init(12, players(60), false);
        for (let k = 0; k < 20; k++) hopper.step(s, 50);
        const N = 2000;
        const t0 = performance.now();
        for (let k = 0; k < N; k++) {
            if (k % 4 === 0) for (let i = 0; i < 60; i++) key(s, `p${i}`, (["up", "left", "up", "right"] as Dir[])[(i + k) % 4]!);
            hopper.step(s, 50);
            if (k % 10 === 0) hopper.fx(s);
        }
        const avg = (performance.now() - t0) / N;
        console.log(`hopper step 60 frogs: ${avg.toFixed(4)} ms avg`);
        expect(avg).toBeLessThan(process.env.CI ? 3 : 1); // shared CI machines are slow and noisy
        expect(CELL).toBeCloseTo(1000 / 15, 5);
        expect(SHELL).not.toBe(LOG);
    });
});
