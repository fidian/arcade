import { describe, expect, test } from "bun:test";
import { memory, type MemoryState } from "../shared/games/memory/index";
import { stubCtx } from "./stubCanvas";

const act = { k: "act" as const };
/** Flip card i using the cursor (keyboard path). */
function flipAt(s: MemoryState, i: number) {
    s.cursor = i;
    memory.input(s, act);
}
function partnerOf(s: MemoryState, i: number) {
    return s.cards.findIndex((c, j) => j !== i && c.sym === s.cards[i]!.sym);
}
function wrongFor(s: MemoryState, i: number) {
    return s.cards.findIndex((c, j) => j !== i && !c.done && c.sym !== s.cards[i]!.sym);
}

describe("memory", () => {
    test("seeded layouts are identical for every player", () => {
        const a = memory.init(77);
        const b = memory.init(77);
        expect(a.cards.map((c) => c.sym)).toEqual(b.cards.map((c) => c.sym));
        expect(a.cards.length).toBe(16);
        const c = memory.init(78);
        expect(c.cards.map((k) => k.sym)).not.toEqual(a.cards.map((k) => k.sym));
    });

    test("each symbol appears exactly twice", () => {
        const s = memory.init(5);
        const counts = new Map<number, number>();
        for (const c of s.cards) counts.set(c.sym, (counts.get(c.sym) ?? 0) + 1);
        expect([...counts.values()].every((n) => n === 2)).toBe(true);
    });

    test("cursor moves with dirs and wraps", () => {
        const s = memory.init(1);
        memory.input(s, { k: "dir", d: "right", src: "key" });
        expect(s.cursor).toBe(1);
        memory.input(s, { k: "dir", d: "down", src: "swipe" });
        expect(s.cursor).toBe(5);
        memory.input(s, { k: "dir", d: "left", src: "key" });
        memory.input(s, { k: "dir", d: "left", src: "key" });
        expect(s.cursor).toBe(7);
    });

    test("tap flips the tapped card (and the following act does not flip another)", () => {
        const s = memory.init(1);
        // Card 0 is at the top-left of the board.
        memory.input(s, { k: "tap", x: 100, y: 150 });
        memory.input(s, act);
        expect(s.cards[0]!.up).toBe(true);
        expect(s.open).toEqual([0]);
    });

    test("a match scores 100 x level and stays up", () => {
        const s = memory.init(3);
        flipAt(s, 0);
        flipAt(s, partnerOf(s, 0));
        expect(s.score).toBe(100);
        expect(s.cards[0]!.done).toBe(true);
    });

    test("first-time guesses are free; known mistakes cost a heart; mismatch flips back", () => {
        const s = memory.init(3);
        const a = 0;
        const w = wrongFor(s, a);
        flipAt(s, a);
        flipAt(s, w);
        expect(s.hearts).toBe(5); // pure guess
        expect(s.cards[a]!.up).toBe(true);
        for (let i = 0; i < 16; i++) memory.step(s, 50);
        expect(s.cards[a]!.up).toBe(false);
        expect(s.cards[w]!.up).toBe(false);
        // Now flip a's... wrong card again: both were seen => costs a heart.
        flipAt(s, w);
        flipAt(s, a);
        expect(s.hearts).toBe(4);
    });

    test("flipping during a shown mismatch hides it immediately", () => {
        const s = memory.init(3);
        const w = wrongFor(s, 0);
        flipAt(s, 0);
        flipAt(s, w);
        const third = s.cards.findIndex((_, j) => j !== 0 && j !== w);
        flipAt(s, third);
        expect(s.cards[0]!.up).toBe(false);
        expect(s.open).toEqual([third]);
    });

    test("clearing a level gives a bonus and moves to a bigger board", () => {
        const s = memory.init(9);
        for (let i = 0; i < s.cards.length; i++) {
            if (s.cards[i]!.done) continue;
            flipAt(s, i);
            flipAt(s, partnerOf(s, i));
        }
        expect(s.clearT).toBeGreaterThanOrEqual(0);
        expect(s.score).toBeGreaterThan(800 + 250);
        expect(memory.fx(s).map((f) => f.s)).toContain("clear");
        memory.render(stubCtx(), memory.view(s), { t: 0, me: null, tile: false });
        for (let i = 0; i < 40; i++) memory.step(s, 50);
        expect(s.level).toBe(2);
        expect(s.cards.length).toBe(20);
        expect(s.cols * s.rows).toBe(20);
    });

    test("losing all hearts ends the game", () => {
        const s = memory.init(4);
        const w = wrongFor(s, 0);
        flipAt(s, 0);
        flipAt(s, w);
        for (let n = 0; n < 5; n++) {
            flipAt(s, 0);
            flipAt(s, w);
        }
        expect(s.hearts).toBe(0);
        expect(memory.over(s)).toBe(false); // let the reveal show first
        for (let i = 0; i < 20; i++) memory.step(s, 50);
        expect(memory.over(s)).toBe(true);
        expect(memory.view(s).o).toBe(true);
    });

    test("view is small and renders (preview, tiles, flips, every level size)", () => {
        const ctx = stubCtx();
        memory.render(ctx, memory.preview(), { t: 0, me: null, tile: false });
        memory.render(ctx, memory.preview(), { t: 0, me: null, tile: true });
        const s = memory.init(11);
        flipAt(s, 0);
        flipAt(s, wrongFor(s, 0));
        for (let lv = 1; lv <= 5; lv++) {
            expect(s.level).toBe(lv);
            flipAt(s, 1);
            for (let i = 0; i < 10; i++) {
                const v = memory.view(s);
                expect(JSON.stringify(v).length).toBeLessThan(600);
                memory.render(ctx, v, { t: i * 40, me: null, tile: false });
                memory.render(ctx, v, { t: i * 40, me: null, tile: true });
                memory.step(s, 40);
            }
            s.clearT = 0; // jump to the next layout
            memory.step(s, 2000);
        }
        expect(s.cols * s.rows).toBe(36);
    });

    test("renders with and without the player's badge", () => {
        const ctx = stubCtx();
        const s = memory.init(6);
        const views = [memory.preview()];
        flipAt(s, 0);
        for (let i = 0; i < 6; i++) {
            memory.step(s, 40);
            views.push(memory.view(s));
        }
        for (const av of [undefined, { bg: 3, fg: 10, pat: 2 }, { bg: 11, fg: 0, pat: 0 }])
            for (const tile of [false, true]) for (const v of views) memory.render(ctx, v, { t: 100, me: null, tile, av });
    });
});
