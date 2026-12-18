import { describe, expect, test } from "bun:test";
import { decodePts, moveInterval, trails } from "../shared/games/trails/index";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);

type S = ReturnType<typeof trails.init>;
const run = (s: S, ticks: number) => {
    for (let i = 0; i < ticks; i++) trails.step(s, 50);
};
const toRace = (s: S) => {
    while (s.phase !== 1) trails.step(s, 50);
};
function split(v: ReturnType<typeof trails.view>) {
    const { static: st, ...rest } = v;
    return { rest, st: st!, merged: { ...rest, staticData: st!.data } };
}
/** Put a rider somewhere specific with a clean trail. */
function place(s: S, i: number, x: number, y: number, dir: "up" | "down" | "left" | "right") {
    const r = s.riders[i]!;
    s.occ[r.y * s.g + r.x] = 0;
    r.x = x;
    r.y = y;
    r.dir = dir;
    r.pts = [x, y];
    r.cut = 0;
    s.occ[y * s.g + x] = r.idx + 1;
}

describe("light trails", () => {
    test("deterministic for a seed", () => {
        const a = trails.init(42, players(6), false);
        const b = trails.init(42, players(6), false);
        run(a, 80);
        run(b, 80);
        expect(JSON.stringify(trails.view(a))).toBe(JSON.stringify(trails.view(b)));
    });

    test("ready freeze, then riders advance ~10 cells/s", () => {
        const s = trails.init(1, players(1), false);
        const r = s.riders[0]!;
        const x0 = r.x;
        const y0 = r.y;
        run(s, 29);
        expect([r.x, r.y]).toEqual([x0, y0]);
        toRace(s);
        run(s, 20);
        expect(Math.abs(r.x - x0) + Math.abs(r.y - y0)).toBe(10);
        expect(moveInterval(0)).toBe(100);
        expect(moveInterval(30000)).toBeLessThan(70);
    });

    test("turns apply, reversals are ignored, one extra turn is buffered", () => {
        const s = trails.init(1, players(1), false);
        toRace(s);
        place(s, 0, 30, 30, "right");
        trails.input(s, "p0", { k: "dir", d: "left", src: "key" }); // reversal: ignored
        trails.input(s, "p0", { k: "dir", d: "down", src: "key" });
        trails.input(s, "p0", { k: "dir", d: "left", src: "key" }); // buffered
        run(s, 2);
        const r = s.riders[0]!;
        expect([r.x, r.y, r.dir]).toEqual([30, 31, "down"]);
        run(s, 2);
        expect([r.x, r.y, r.dir]).toEqual([29, 31, "left"]);
        // polyline has the corners
        const { merged } = split(trails.view(s));
        const pts = decodePts(merged.staticData.t[0]! + merged.t[0]!);
        expect(pts).toEqual([30, 30, 30, 30, 30, 31, 29, 31]);
    });

    test("stick turns phones but is ignored after keyboard input", () => {
        const s = trails.init(1, players(1), false);
        toRace(s);
        place(s, 0, 30, 30, "right");
        trails.input(s, "p0", { k: "stick", a: Math.PI / 2, m: 1 });
        expect(s.riders[0]!.queue).toEqual(["down"]);
        s.riders[0]!.queue = [];
        trails.input(s, "p0", { k: "dir", d: "right", src: "key" });
        trails.input(s, "p0", { k: "stick", a: Math.PI / 2, m: 1 });
        expect(s.riders[0]!.queue).toEqual([]);
    });

    test("hitting the edge or a trail crashes; heat scoring and heat cycling", () => {
        const s = trails.init(1, players(3), false);
        toRace(s);
        place(s, 0, 1, 10, "left"); // edge in 2 moves
        place(s, 1, 20, 20, "down");
        place(s, 2, 40, 40, "up");
        s.occ[23 * s.g + 20] = 3; // a wall in front of rider 1 (3rd move)
        run(s, 4);
        expect(s.riders[0]!.alive).toBe(false);
        expect(s.riders[0]!.score).toBe(0);
        run(s, 2);
        expect(s.riders[1]!.alive).toBe(false);
        expect(s.riders[1]!.score).toBe(1);
        // rider 2 is last: heat ends, +2 survival +3 win
        expect(s.phase).toBe(2);
        expect(s.riders[2]!.score).toBe(5);
        expect(trails.view(s).gn).toEqual([0, 1, 5]);
        expect(trails.alive(s, "p0")).toBe(true);
        expect(trails.over(s)).toBe(false);
        const heat = s.heat;
        run(s, 41);
        expect(s.heat).toBe(heat + 1);
        expect(s.phase).toBe(0);
        expect(s.riders.every((r) => r.alive)).toBe(true);
    });

    test("head-on: both crash with the same points", () => {
        const s = trails.init(1, players(3), false);
        toRace(s);
        place(s, 0, 10, 10, "right");
        place(s, 1, 12, 10, "left");
        place(s, 2, 40, 40, "up");
        run(s, 2);
        expect(s.riders[0]!.alive || s.riders[1]!.alive).toBe(false);
        expect(s.riders[0]!.score).toBe(s.riders[1]!.score);
    });

    test("single player heat ends when they crash; never over()", () => {
        const s = trails.init(1, players(1), false);
        toRace(s);
        place(s, 0, 0, 5, "left");
        run(s, 2);
        expect(s.phase).toBe(2);
        expect(trails.over(s)).toBe(false);
        expect(trails.alive(s, "p0")).toBe(true);
    });

    test("heat ends on time limit with several survivors", () => {
        const s = trails.init(1, players(2), true);
        toRace(s);
        place(s, 0, 2, 2, "right");
        place(s, 1, 2, 50, "right");
        // keep them turning in small squares
        const seq = ["down", "left", "up", "right"] as const;
        for (let i = 0; i < 800 && s.phase === 1; i++) {
            if (i % 2 === 0) {
                trails.input(s, "p0", { k: "dir", d: seq[(i / 2) % 4]!, src: "swipe" });
                trails.input(s, "p1", { k: "dir", d: seq[(i / 2) % 4]!, src: "swipe" });
            }
            trails.step(s, 50);
        }
        expect(s.phase).toBe(2);
    });

    test("demo runs heats continuously and late joiners enter next heat", () => {
        const s = trails.init(3, players(2), true);
        const ver = trails.view(s).static!.ver;
        const late = testPlayer("late", 4);
        trails.join(s, late);
        expect(s.riders[2]!.inHeat).toBe(false);
        const st = trails.view(s).static!;
        expect(st.ver).toBeGreaterThan(ver);
        expect(st.data.p[2]).toEqual(["late", [late.av.bg, late.av.fg, late.av.pat]]);
        let heats = s.heat;
        for (let i = 0; i < 20 * 120; i++) trails.step(s, 50);
        expect(s.heat).toBeGreaterThan(heats + 1);
        expect(trails.over(s)).toBe(false);
        trails.leave(s, "late");
        expect(trails.alive(s, "late")).toBe(false);
    });

    test("view with 30 riders is compact; step is fast", () => {
        const s = trails.init(5, players(30), false);
        const dirs = ["up", "left", "down", "right"] as const;
        let maxDyn = 0;
        let maxSta = 0;
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) {
            if (i % 3 === 0) for (let p = 0; p < 30; p++) trails.input(s, `p${p}`, { k: "dir", d: dirs[(i + p) % 4]!, src: "swipe" });
            trails.step(s, 50);
            trails.fx(s);
            const { rest, st } = split(trails.view(s));
            maxDyn = Math.max(maxDyn, JSON.stringify(rest).length);
            maxSta = Math.max(maxSta, JSON.stringify(st).length);
        }
        const ms = performance.now() - t0;
        console.log(`trails: max dynamic ${maxDyn} chars, max static ${maxSta} chars, 2000 ticks (+views) ${ms.toFixed(0)}ms`);
        expect(maxDyn).toBeLessThan(6000);
        expect(ms).toBeLessThan(1000);
    });

    test("renders preview and every phase (tile and full)", () => {
        const s = trails.init(5, players(30), false);
        for (let i = 0; i < 20 * 45; i++) {
            trails.step(s, 50);
            if (i % 25 === 0) {
                const { merged } = split(trails.view(s));
                for (const tile of [false, true]) for (const me of ["p0", null]) trails.render(stubCtx(), merged, { t: i * 50, me, tile });
            }
        }
        trails.render(stubCtx(), trails.preview(), { t: 0, me: null, tile: false });
        trails.render(stubCtx(), trails.preview(), { t: 0, me: "b", tile: true });
        renderAllWays(trails, trails.preview(), "b");
    });

    test("renders badges in every phase, me set / null, flat and patterned", () => {
        const s = trails.init(6, players(8), false);
        const seen = new Set<number>();
        for (let i = 0; i < 20 * 60; i++) {
            trails.step(s, 50);
            if (i % 40 === 0 || !seen.has(s.phase)) {
                seen.add(s.phase);
                renderAllWays(trails, split(trails.view(s)).merged, "p2", i * 50);
            }
        }
        expect(seen.size).toBe(3);
    });
});
