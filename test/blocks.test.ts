import { describe, expect, test } from "bun:test";
import { blocks } from "../shared/games/blocks/index";
import { stubCtx } from "./stubCanvas";

describe("falling blocks", () => {
    test("same seed gives the same piece sequence (fair for every player)", () => {
        const a = blocks.init(1234);
        const b = blocks.init(1234);
        const seq = (s: ReturnType<typeof blocks.init>) => {
            const out: number[] = [];
            for (let i = 0; i < 30; i++) {
                out.push(s.cur!.t);
                blocks.input(s, { k: "act" }); // hard drop
                if (s.clearing.length) blocks.step(s, 400);
                if (s.over) break;
            }
            return out;
        };
        expect(seq(a)).toEqual(seq(b));
    });

    test("7-bag: each run of 7 pieces contains all 7 shapes", () => {
        const s = blocks.init(99);
        const seen: number[] = [];
        for (let i = 0; i < 7; i++) {
            seen.push(s.cur!.t);
            s.board.fill(0); // keep room so the game never tops out
            blocks.input(s, { k: "act" });
            if (s.clearing.length) blocks.step(s, 400);
        }
        expect(new Set(seen).size).toBe(7);
    });

    test("hard drop locks the piece and scores", () => {
        const s = blocks.init(5);
        blocks.input(s, { k: "act" });
        expect(s.score).toBeGreaterThan(0);
        expect(s.board.some((c) => c !== 0)).toBe(true);
    });

    test("tap rotates instead of dropping", () => {
        const s = blocks.init(7);
        while (s.cur!.t === 2) blocks.input(s, { k: "act" });
        const r = s.cur!.r;
        blocks.input(s, { k: "tap", x: 500, y: 500 });
        blocks.input(s, { k: "act" });
        expect(s.cur!.r).toBe((r + 1) % 4);
    });

    test("a full row clears and adds lines", () => {
        const s = blocks.init(1);
        const W = 10;
        const H = 22;
        for (let x = 0; x < W; x++) if (x !== 4) s.board[(H - 1) * W + x] = 3;
        s.cur = { t: 1, r: 1, x: 2, y: 10 }; // vertical I in column 4
        blocks.input(s, { k: "act" });
        blocks.step(s, 400);
        expect(s.lines).toBe(1);
    });

    test("game eventually ends when stacking without clearing", () => {
        const s = blocks.init(3);
        for (let i = 0; i < 200 && !s.over; i++) blocks.input(s, { k: "act" });
        expect(blocks.over(s)).toBe(true);
    });

    test("view is small and renders", () => {
        const s = blocks.init(3);
        const v = blocks.view(s);
        expect(JSON.stringify(v).length).toBeLessThan(600);
        blocks.render(stubCtx(), v, { t: 0, me: null, tile: false });
        blocks.render(stubCtx(), blocks.preview(), { t: 0, me: null, tile: true });
    });

    test("renders with and without the player's badge", () => {
        const ctx = stubCtx();
        const s = blocks.init(5);
        const views = [blocks.preview(), { ...blocks.preview(), o: true }];
        for (let i = 0; i < 6; i++) {
            blocks.input(s, { k: "act" });
            blocks.step(s, 50);
            views.push(blocks.view(s));
        }
        for (const av of [undefined, { bg: 3, fg: 10, pat: 2 }, { bg: 11, fg: 0, pat: 0 }])
            for (const tile of [false, true]) for (const v of views) blocks.render(ctx, v, { t: 100, me: null, tile, av });
    });
});
