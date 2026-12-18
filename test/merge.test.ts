import { describe, expect, test } from "bun:test";
import { merge, slide } from "../shared/games/merge/index";
import type { Dir } from "../shared/types";
import { stubCtx } from "./stubCanvas";

const key = (d: Dir) => ({ k: "dir" as const, d, src: "key" as const });
const DIRS: Dir[] = ["left", "up", "right", "down"];

describe("merge", () => {
    test("same seed + same moves => same boards", () => {
        const a = merge.init(42);
        const b = merge.init(42);
        expect(a.grid).toEqual(b.grid);
        for (let i = 0; i < 60; i++) {
            merge.input(a, key(DIRS[i % 4]!));
            merge.input(b, key(DIRS[i % 4]!));
        }
        expect(a.grid).toEqual(b.grid);
        expect(a.score).toBe(b.score);
    });

    test("starts with two tiles", () => {
        const s = merge.init(7);
        expect(s.grid.filter((e) => e > 0).length).toBe(2);
    });

    test("equal tiles merge once per move and score their sum", () => {
        // Row: 2 2 2 2 -> 4 4 . .  (not 8)
        const g = [1, 1, 1, 1, ...new Array(12).fill(0)];
        const r = slide(g, "left");
        expect(r.g.slice(0, 4)).toEqual([2, 2, 0, 0]);
        expect(r.gained).toBe(8);
        // 4 2 2 . -> 4 4 . .
        const r2 = slide([2, 1, 1, 0, ...new Array(12).fill(0)], "left");
        expect(r2.g.slice(0, 4)).toEqual([2, 2, 0, 0]);
        // right: 2 2 4 . -> . . 4 4
        const r3 = slide([1, 1, 2, 0, ...new Array(12).fill(0)], "right");
        expect(r3.g.slice(0, 4)).toEqual([0, 0, 2, 2]);
        // up in a column
        const col = new Array(16).fill(0);
        col[4] = 3;
        col[12] = 3;
        const r4 = slide(col, "up");
        expect(r4.g[0]).toBe(4);
        expect(r4.merged).toEqual([0]);
    });

    test("move spawns a tile only when the board changed", () => {
        const s = merge.init(1);
        s.grid = [1, 0, 0, 0, ...new Array(12).fill(0)];
        merge.input(s, key("left"));
        expect(s.grid.filter((e) => e > 0).length).toBe(1);
        expect(s.moves).toBe(0);
        merge.input(s, key("right"));
        expect(s.grid.filter((e) => e > 0).length).toBe(2);
        expect(s.grid[3]).toBe(1);
        expect(s.moves).toBe(1);
    });

    test("merging adds score and sounds", () => {
        const s = merge.init(1);
        s.grid = [1, 1, 0, 0, ...new Array(12).fill(0)];
        merge.fx(s);
        merge.input(s, key("left"));
        expect(s.score).toBe(4);
        expect(s.grid[0]).toBe(2);
        expect(merge.fx(s).map((f) => f.s)).toContain("m2");
    });

    test("one swipe stroke = one move; a new stroke later counts", () => {
        const s = merge.init(5);
        s.grid = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2];
        merge.input(s, { k: "dir", d: "right", src: "swipe" });
        merge.input(s, { k: "dir", d: "right", src: "swipe" });
        merge.input(s, { k: "dir", d: "down", src: "swipe" });
        expect(s.moves).toBe(1);
        merge.step(s, 50);
        merge.input(s, { k: "dir", d: "down", src: "swipe" });
        expect(s.moves).toBe(1);
        for (let i = 0; i < 6; i++) merge.step(s, 50);
        merge.input(s, { k: "dir", d: "down", src: "swipe" });
        expect(s.moves).toBe(2);
    });

    test("game over when no move is possible (after the last animation)", () => {
        const s = merge.init(1);
        // Checkerboard with one gap that the final move fills with no merges left.
        s.grid = [1, 2, 1, 2, 2, 1, 2, 1, 1, 2, 1, 2, 3, 4, 3, 0];
        s.rng.next = () => 0.95; // force a "4" into the only empty cell
        merge.input(s, key("right"));
        expect(s.stuck).toBe(true);
        expect(merge.over(s)).toBe(false);
        for (let i = 0; i < 20; i++) merge.step(s, 50);
        expect(merge.over(s)).toBe(true);
        expect(merge.view(s).o).toBe(true);
    });

    test("random play eventually ends", () => {
        const s = merge.init(99);
        for (let i = 0; i < 5000 && !s.stuck; i++) merge.input(s, key(DIRS[(i * 7 + (i >> 3)) % 4]!));
        expect(s.stuck).toBe(true);
        expect(merge.score(s)).toBeGreaterThan(0);
    });

    test("view is small and renders in every phase", () => {
        const s = merge.init(3);
        for (let i = 0; i < 20; i++) merge.input(s, key(DIRS[i % 4]!));
        const ctx = stubCtx();
        for (let i = 0; i < 8; i++) {
            const v = merge.view(s);
            expect(JSON.stringify(v).length).toBeLessThan(400);
            merge.render(ctx, v, { t: i * 50, me: null, tile: false });
            merge.render(ctx, v, { t: i * 50, me: null, tile: true });
            merge.step(s, 40);
        }
        merge.render(ctx, merge.preview(), { t: 0, me: null, tile: false });
        merge.render(ctx, merge.preview(), { t: 0, me: null, tile: true });
        merge.render(ctx, { ...merge.view(s), o: true }, { t: 0, me: null, tile: false });
    });

    test("renders with and without the player's badge", () => {
        const ctx = stubCtx();
        const s = merge.init(5);
        const views = [merge.preview(), { ...merge.preview(), o: true }];
        for (let i = 0; i < 6; i++) {
            merge.input(s, key(DIRS[i % 4]!));
            merge.step(s, 60);
            views.push(merge.view(s));
        }
        for (const av of [undefined, { bg: 3, fg: 10, pat: 2 }, { bg: 11, fg: 0, pat: 0 }])
            for (const tile of [false, true]) for (const v of views) merge.render(ctx, v, { t: 100, me: null, tile, av });
    });
});
