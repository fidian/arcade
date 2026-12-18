import { describe, expect, test } from "bun:test";
import { decodeRuns, encodeOwners, gridSize, territory } from "../shared/games/territory/index";
import type { ArenaPlayer, Dir } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);

type S = ReturnType<typeof territory.init>;
/** One cell of movement per call. */
const move = (s: S, n = 1) => {
    for (let i = 0; i < n; i++) territory.step(s, 140);
};
const turn = (s: S, id: string, d: Dir) => territory.input(s, id, { k: "dir", d, src: "key" });
function split(v: ReturnType<typeof territory.view>) {
    const { static: st, ...rest } = v;
    return { rest, st: st!, merged: { ...rest, staticData: st!.data } };
}
/** Wipe the board and give player i a 5x5 home with top-left (x, y), standing at (hx, hy). */
function setHome(s: S, i: number, x: number, y: number, hx: number, hy: number, dir: Dir) {
    const g = s.g;
    for (let c = 0; c < g * g; c++) {
        if (s.owner[c] === i + 1) s.owner[c] = 0;
        if (s.trail[c] === i + 1) s.trail[c] = 0;
    }
    for (let dy = 0; dy < 5; dy++) for (let dx = 0; dx < 5; dx++) s.owner[(y + dy) * g + x + dx] = i + 1;
    const p = s.pl[i]!;
    Object.assign(p, { x: hx, y: hy, dir, queue: [], trail: [], trailCells: [], protect: 0 });
}
const cellsOf = (s: S, i: number) => s.owner.reduce((n, v) => n + (v === i + 1 ? 1 : 0), 0);

describe("territory", () => {
    test("deterministic for a seed; 5x5 homes", () => {
        const a = territory.init(11, players(4), false);
        const b = territory.init(11, players(4), false);
        move(a, 10);
        move(b, 10);
        expect(JSON.stringify(territory.view(a))).toBe(JSON.stringify(territory.view(b)));
        const c = territory.init(11, players(4), false);
        for (let i = 0; i < 4; i++) expect(cellsOf(c, i)).toBe(25);
        expect(gridSize(1)).toBeGreaterThanOrEqual(78);
        expect(gridSize(30)).toBeLessThanOrEqual(120);
    });

    test("moves ~7 cells/s and turns without reversal", () => {
        const s = territory.init(1, players(1), false);
        setHome(s, 0, 30, 30, 32, 32, "right");
        for (let i = 0; i < 20; i++) territory.step(s, 50);
        expect(s.pl[0]!.x).toBe(39);
        turn(s, "p0", "left"); // reversal ignored
        turn(s, "p0", "down");
        move(s);
        expect([s.pl[0]!.x, s.pl[0]!.y]).toEqual([39, 33]);
    });

    test("a simple loop claims its trail and the enclosed cells", () => {
        const s = territory.init(1, players(1), false);
        setHome(s, 0, 10, 10, 14, 12, "right");
        const ver = s.sver;
        move(s, 3); // (17,12)
        expect(s.pl[0]!.trailCells.length).toBe(3);
        const { rest } = split(territory.view(s));
        expect(rest.p[0]!.length).toBeGreaterThan(4); // trail corners in view
        turn(s, "p0", "down");
        move(s, 3); // (17,15)
        turn(s, "p0", "left");
        move(s, 3); // (14,15)
        turn(s, "p0", "up");
        move(s, 1); // home -> claim
        expect(s.pl[0]!.trailCells.length).toBe(0);
        expect(cellsOf(s, 0)).toBe(25 + 9 + 4);
        expect(s.owner[13 * s.g + 15]).toBe(1);
        expect(s.owner[14 * s.g + 16]).toBe(1);
        expect(s.trail.every((v) => v === 0)).toBe(true);
        expect(s.sver).toBeGreaterThan(ver);
        expect(s.pl[0]!.maxCells).toBe(38);
    });

    test("claiming steals enclosed cells from others", () => {
        const s = territory.init(1, players(2), false);
        setHome(s, 0, 10, 10, 14, 12, "right");
        setHome(s, 1, 40, 40, 42, 42, "up");
        s.owner[13 * s.g + 15] = 2; // a cell of player 1 inside the loop
        move(s, 3);
        turn(s, "p0", "down");
        move(s, 3);
        turn(s, "p0", "left");
        move(s, 3);
        turn(s, "p0", "up");
        move(s, 1);
        expect(s.owner[13 * s.g + 15]).toBe(1);
    });

    test("crossing someone's trail kills them (kill credited); land goes neutral", () => {
        const s = territory.init(1, players(3), false);
        setHome(s, 0, 10, 10, 14, 12, "right");
        setHome(s, 1, 30, 4, 32, 8, "down");
        setHome(s, 2, 60, 60, 62, 62, "up");
        move(s, 4); // p0 trail (15..18, 12); p1 at (32,12) heading down
        expect(s.pl[0]!.alive).toBe(true);
        // put p1 right above p0's trail
        Object.assign(s.pl[1]!, { x: 16, y: 11, dir: "down" });
        move(s, 1);
        expect(s.pl[0]!.alive).toBe(false);
        expect(s.pl[1]!.kills).toBe(1);
        expect(cellsOf(s, 0)).toBe(0);
        expect(s.trail.some((v) => v === 1)).toBe(false);
        expect(territory.alive(s, "p0")).toBe(false);
        expect(territory.over(s)).toBe(false);
        const sc = territory.scores(s);
        expect(sc.p1!).toBeGreaterThan(sc.p2!);
    });

    test("crossing your own trail kills you; so does the edge", () => {
        const s = territory.init(1, players(2), false);
        setHome(s, 0, 10, 10, 14, 12, "right");
        setHome(s, 1, 40, 40, 40, 42, "left");
        move(s, 3);
        turn(s, "p0", "down");
        move(s, 1);
        turn(s, "p0", "left");
        move(s, 1);
        turn(s, "p0", "up");
        move(s, 1); // onto own trail at (16,12)
        expect(s.pl[0]!.alive).toBe(false);
        expect(territory.over(s)).toBe(true); // 2 started, 1 left
        move(s, 41); // p1 runs into the left edge
        expect(s.pl[1]!.alive).toBe(false);
    });

    test("head-on outside both areas kills both", () => {
        const s = territory.init(1, players(3), false);
        setHome(s, 0, 10, 10, 14, 12, "right");
        setHome(s, 1, 30, 10, 30, 12, "left");
        setHome(s, 2, 60, 60, 62, 62, "up");
        move(s, 8); // they meet in the middle (22,12)
        expect(s.pl[0]!.alive).toBe(false);
        expect(s.pl[1]!.alive).toBe(false);
        expect(s.pl[0]!.kills + s.pl[1]!.kills).toBe(0);
        // Odd gap: they swap cells on the same step - also a head-on.
        const t = territory.init(1, players(3), false);
        setHome(t, 0, 10, 10, 14, 12, "right");
        setHome(t, 1, 29, 10, 29, 12, "left");
        move(t, 8);
        expect(t.pl[0]!.alive || t.pl[1]!.alive).toBe(false);
    });

    test("1 player: over only when they die", () => {
        const s = territory.init(1, players(1), false);
        setHome(s, 0, 10, 10, 12, 12, "left");
        move(s, 2);
        expect(territory.over(s)).toBe(false);
        move(s, 20);
        expect(s.pl[0]!.alive).toBe(false);
        expect(territory.over(s)).toBe(true);
    });

    test("demo: respawn after ~1.5s with a fresh home; never over", () => {
        const s = territory.init(1, players(1), true);
        setHome(s, 0, 10, 10, 12, 12, "left");
        move(s, 13);
        expect(s.pl[0]!.alive).toBe(false);
        expect(territory.over(s)).toBe(false);
        expect(territory.alive(s, "p0")).toBe(true);
        for (let i = 0; i < 31; i++) territory.step(s, 50);
        expect(s.pl[0]!.alive).toBe(true);
        expect(cellsOf(s, 0)).toBe(25);
        const ver = territory.view(s).static!.ver;
        const n = testPlayer("n", 3);
        territory.join(s, n);
        expect(s.pl[1]!.alive).toBe(true);
        const st = territory.view(s).static!;
        expect(st.ver).toBeGreaterThan(ver);
        expect(st.data.p[1]).toEqual(["n", [n.av.bg, n.av.fg, n.av.pat]]);
    });

    test("RLE round-trips", () => {
        const o = new Uint8Array(100);
        o[5] = 1;
        o.fill(2, 10, 35);
        const r = decodeRuns(encodeOwners(o), 10);
        expect(r.count[1]).toBe(1);
        expect(r.count[2]).toBe(25);
        expect(r.count[0]).toBe(74);
    });

    test("view with 30 players is compact; step is fast", () => {
        const s = territory.init(9, players(30), false);
        const dirs: Dir[] = ["up", "right", "down", "left"];
        let maxDyn = 0;
        let maxSta = 0;
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) {
            if (i % 6 === 0) for (let p = 0; p < 30; p++) turn(s, `p${p}`, dirs[(Math.floor(i / 6) + p) % 4]!);
            territory.step(s, 50);
            territory.fx(s);
            const { rest, st } = split(territory.view(s));
            maxDyn = Math.max(maxDyn, JSON.stringify(rest).length);
            maxSta = Math.max(maxSta, JSON.stringify(st).length);
        }
        const ms = performance.now() - t0;
        console.log(`territory: max dynamic ${maxDyn} chars, max static ${maxSta} chars, 2000 ticks (+views) ${ms.toFixed(0)}ms`);
        expect(maxDyn).toBeLessThan(6000);
        expect(ms).toBeLessThan(1000);
    });

    test("renders preview and stepped views (tile and zoomed)", () => {
        const s = territory.init(5, players(30), true);
        for (let i = 0; i < 200; i++) {
            if (i % 9 === 0) for (let p = 0; p < 30; p++) turn(s, `p${p}`, (["up", "right", "down", "left"] as Dir[])[(i + p) % 4]!);
            territory.step(s, 50);
            if (i % 40 === 0) {
                const { merged } = split(territory.view(s));
                for (const tile of [false, true]) for (const me of ["p0", null]) territory.render(stubCtx(), merged, { t: i * 50, me, tile });
            }
        }
        territory.render(stubCtx(), territory.preview(), { t: 0, me: null, tile: false });
        territory.render(stubCtx(), territory.preview(), { t: 0, me: "a", tile: false });
        territory.render(stubCtx(), territory.preview(), { t: 0, me: "a", tile: true });
        renderAllWays(territory, territory.preview(), "a");
        const { merged } = split(territory.view(s));
        renderAllWays(territory, merged, "p3");
        s.pl[3]!.alive = false;
        renderAllWays(territory, split(territory.view(s)).merged, "p3");
    });
});
