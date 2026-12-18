import { expect, test } from "bun:test";
import { games } from "../shared/games/index";
import { Rng } from "../shared/rng";
import type { Dir, Input, SoloGame } from "../shared/types";
import { soloViewGames, validSoloView } from "../server/views";

const DIRS: Dir[] = ["up", "down", "left", "right"];
const solos = games.filter((g): g is SoloGame => g.kind === "solo");

test("every solo game has a view schema", () => {
    expect(solos.map((g) => g.id).sort()).toEqual([...soloViewGames].sort());
});

// Honest players must never fail the check: play each game a long time with random input.
for (const g of solos) {
    test(`${g.id}: real views always pass, and stay small`, () => {
        expect(validSoloView(g.id, JSON.parse(JSON.stringify(g.preview())))).toBe(true);
        let biggest = 0;
        for (let run = 0; run < 12; run++) {
            const rng = new Rng(1000 + run);
            let s = g.init(run * 7919);
            for (let i = 0; i < 6000 && !g.over(s); i++) {
                if (i % 3 === 0) {
                    const r = rng.next();
                    const e: Input =
                        r < 0.6
                            ? { k: "dir", d: DIRS[rng.int(4)]!, src: rng.next() < 0.5 ? "key" : "swipe" }
                            : r < 0.75
                              ? { k: "act" }
                              : r < 0.85
                                ? { k: "flick", d: DIRS[rng.int(4)]! }
                                : { k: "tap", x: rng.int(1000), y: rng.int(1000) };
                    g.input(s, e);
                }
                g.step(s, 16 + rng.int(35));
                g.fx(s);
                if (i % 5 === 0) {
                    const v = JSON.parse(JSON.stringify(g.view(s)));
                    biggest = Math.max(biggest, JSON.stringify(v).length);
                    if (!validSoloView(g.id, v)) throw new Error(`${g.id} view failed schema: ${JSON.stringify(v).slice(0, 400)}`);
                }
            }
            expect(validSoloView(g.id, JSON.parse(JSON.stringify(g.view(s))))).toBe(true);
        }
        expect(biggest).toBeLessThan(8000);
    });
}

test("tampered views are rejected", () => {
    const v = JSON.parse(JSON.stringify(solos.find((g) => g.id === "blocks")!.preview()));
    expect(validSoloView("blocks", { ...v, s: "HELLO" })).toBe(false);
    expect(validSoloView("blocks", { ...v, extra: 1 })).toBe(false);
    expect(validSoloView("blocks", { ...v, b: "x".repeat(200) })).toBe(false);
    expect(validSoloView("blocks", { ...v, lv: 1e12 })).toBe(false);
    const m = JSON.parse(JSON.stringify(solos.find((g) => g.id === "memory")!.preview()));
    expect(validSoloView("memory", { ...m, f: { length: 1e15 } })).toBe(false);
    expect(validSoloView("memory", { ...m, w: 1e9 })).toBe(false);
    expect(validSoloView("snake", v)).toBe(false);
});
