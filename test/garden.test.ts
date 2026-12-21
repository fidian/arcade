import { describe, expect, test } from "bun:test";
import { gardenArena as garden, DEFS, WAVES, type GardenState, type GardenView } from "../shared/games/garden/index";
import { track } from "../shared/games/garden/music";
import { compileTrack, trackSeconds } from "../shared/music";
import type { Input } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const C = 9;
const P = (s: GardenState, id: string) => s.ps.find((p) => p.id === id)!;
function run(s: GardenState, ms: number) {
    for (let t = 0; t < ms; t += 50) garden.step(s, 50);
}
/** Logical tap point at the center of a cell. */
function cellXY(s: GardenState, cell: number) {
    const r = Math.floor(cell / C);
    const c = cell % C;
    return { x: 90 + (c + 0.5) * 100, y: 76 + ((r + 0.5) * 788) / s.R };
}
function tapCell(s: GardenState, id: string, cell: number) {
    const { x, y } = cellXY(s, cell);
    garden.input(s, id, { k: "tap", x, y });
    garden.input(s, id, { k: "act" });
}
function pickCard(s: GardenState, id: string, k: number) {
    garden.input(s, id, { k: "tap", x: 14 + k * 245 + 100, y: 930 });
    garden.input(s, id, { k: "act" });
}
function fullView(v: ReturnType<typeof garden.view>): GardenView {
    const { static: st, ...rest } = v;
    return { ...rest, staticData: st!.data as any };
}

/** A sensible little bot: glowbuds early, poppers in the busiest uncovered rows, mines and brambles in a pinch. */
function bot(s: GardenState) {
    const pop = Array.from({ length: s.R }, () => 0);
    const danger = Array.from({ length: s.R }, () => 0);
    s.grid.forEach((d, i) => {
        if (d && d.t === 0) pop[Math.floor(i / C)]!++;
    });
    for (const e of s.pests) danger[e.row]! += (e.t === 4 ? 8 : 1) * (e.x < 5 ? 2 : 1);
    const need = [...Array(s.R).keys()].sort((a, b) => danger[b]! - pop[b]! * 1.5 - (danger[a]! - pop[a]! * 1.5));
    for (const p of s.ps) {
        const free = (c0: number, c1: number, row: number) => {
            for (let c = Math.max(0, c0); c <= c1; c++) if (!s.grid[row * C + c]) return row * C + c;
            return -1;
        };
        const glows = s.grid.filter((d) => d && d.owner === p.id && d.t === 1).length;
        const opts: [number, number][] = [];
        if (glows < (s.ps.length <= 8 ? 2 : 1) && s.wave <= 4 && p.en >= 50 && p.cd[1] === 0) {
            for (const r of need.slice().reverse()) {
                const c = free(0, 1, r);
                if (c >= 0) {
                    opts.push([1, c]);
                    break;
                }
            }
        }
        if (p.en >= 100 && p.cd[0] === 0) {
            for (const r of need) {
                const c = free(0, 6, r);
                if (c >= 0) {
                    opts.push([0, c]);
                    break;
                }
            }
        }
        if (p.en >= 25 && p.cd[3] === 0) {
            const e = s.pests.find((e) => e.x < 6 && e.x > 2.5 && !e.under);
            if (e) {
                const c = free(Math.floor(e.x) - 1, Math.floor(e.x) - 1, e.row);
                if (c >= 0) opts.push([3, c]);
            }
        }
        if (p.en >= 50 && p.cd[2] === 0 && danger[need[0]!]! > 3) {
            const c = free(5, 6, need[0]!);
            if (c >= 0) opts.push([2, c]);
        }
        const o = opts[0];
        if (!o) continue;
        if (p.sel !== o[0]) pickCard(s, p.id, o[0]);
        tapCell(s, p.id, o[1]);
        if (o[0] === 0) pop[Math.floor(o[1] / C)]!++;
    }
}

function playRound(seed: number, n: number, useBot: boolean) {
    const s = garden.init(seed, testPlayers(n), false);
    let i = 0;
    while (!garden.over(s) && i < 180 * 20) {
        if (useBot && i % 10 === 0) bot(s);
        garden.step(s, 50);
        garden.fx(s);
        i++;
    }
    return { s, secs: i / 20 };
}

describe("garden", () => {
    test("same seed, same game", () => {
        const a = playRound(77, 6, true);
        const b = playRound(77, 6, true);
        expect(JSON.stringify(garden.view(a.s))).toBe(JSON.stringify(garden.view(b.s)));
        expect(garden.scores(a.s)).toEqual(garden.scores(b.s));
    });

    test("rows grow with players; cap shares the cells", () => {
        expect(garden.init(1, testPlayers(1), false).R).toBe(5);
        expect(garden.init(1, testPlayers(4), false).R).toBe(6);
        expect(garden.init(1, testPlayers(30), false).R).toBe(10);
        expect(garden.init(1, testPlayers(40), false).R).toBe(10);
        expect(garden.view(garden.init(1, testPlayers(1), false)).cap).toBe(30);
        expect(garden.view(garden.init(1, testPlayers(30), false)).cap).toBe(3);
    });

    test("cursor, card select, planting costs energy and has cooldowns", () => {
        const s = garden.init(3, testPlayers(2), false);
        const p = P(s, "p0");
        const start = p.cur;
        garden.input(s, "p0", { k: "dir", d: "right", src: "key" });
        expect(p.cur).toBe(start + 1);
        garden.input(s, "p0", { k: "dir", d: "down", src: "key" });
        expect(p.cur).toBe(start + 1 + C);
        // walls clamp
        for (let i = 0; i < 20; i++) garden.input(s, "p0", { k: "dir", d: "up", src: "key" });
        for (let i = 0; i < 20; i++) garden.input(s, "p0", { k: "dir", d: "left", src: "key" });
        expect(p.cur).toBe(0);
        // act2 cycles the card
        expect(p.sel).toBe(0);
        garden.input(s, "p0", { k: "act2" });
        expect(p.sel).toBe(1);
        // keyboard plant: glowbud at 0
        const en = p.en;
        garden.input(s, "p0", { k: "act" });
        expect(s.grid[0]?.t).toBe(1);
        expect(s.grid[0]?.owner).toBe("p0");
        expect(p.en).toBe(en - DEFS[1]!.cost);
        expect(p.plants).toBe(1);
        // cooldown blocks a second glowbud
        garden.input(s, "p0", { k: "dir", d: "down", src: "key" });
        garden.input(s, "p0", { k: "act" });
        expect(s.grid[C]).toBeNull();
        // touch: pick the popper card, tap a cell
        pickCard(s, "p0", 0);
        expect(p.sel).toBe(0);
        expect(s.grid.filter(Boolean).length).toBe(1); // the card tap's act did not plant
        tapCell(s, "p0", 2 * C + 3);
        expect(s.grid[2 * C + 3]?.t).toBe(0);
        expect(p.cur).toBe(2 * C + 3);
        // not enough energy now (150 - 50 - 100 = 0)
        expect(p.en).toBeLessThan(DEFS[0]!.cost);
        run(s, 5000);
        tapCell(s, "p0", 2 * C + 4);
        expect(s.grid[2 * C + 4]).toBeNull();
        // another player can't take or replace p0's cell
        tapCell(s, "p1", 2 * C + 3);
        expect(s.grid[2 * C + 3]?.owner).toBe("p0");
        // p0 can swap its own cell for another type
        pickCard(s, "p0", 3);
        tapCell(s, "p0", 2 * C + 3);
        expect(s.grid[2 * C + 3]?.t).toBe(3);
        // nonsense inputs are ignored
        garden.input(s, "p0", { k: "tap", x: NaN, y: Infinity });
        garden.input(s, "p0", { k: "stick", a: 1, m: 1 });
        garden.input(s, "nobody", { k: "act" });
        garden.input(s, "p0", { k: "weird" } as unknown as Input);
    });

    test("per-player cell cap", () => {
        const s = garden.init(3, testPlayers(30), false);
        const p = P(s, "p0");
        p.en = 500;
        pickCard(s, "p0", 3);
        for (let c = 0; c < 6; c++) {
            p.cd[3] = 0;
            tapCell(s, "p0", c);
        }
        expect(s.grid.filter((d) => d?.owner === "p0").length).toBe(3);
    });

    test("pests walk left, chew defenders, eat beds", () => {
        const s = garden.init(3, testPlayers(1), false);
        s.nextIn = 1e9;
        s.pests.push({ t: 0, row: 0, x: 8.5, hp: 1e6, max: 1e6, eat: false, under: false });
        run(s, 1000);
        expect(s.pests[0]!.x).toBeCloseTo(8.2, 5);
        // a bramble at column 4 stops it
        s.grid[4] = { t: 2, owner: "p0", hp: 300, max: 300, timer: 0 };
        run(s, 12000);
        expect(s.pests[0]!.x).toBeCloseTo(5.15, 1);
        expect(s.pests[0]!.eat).toBe(true);
        expect(s.grid[4]!.hp).toBeLessThan(300);
        run(s, 4000);
        expect(s.grid[4]).toBeNull(); // eaten (60/s)
        const beds = s.beds;
        run(s, 25000);
        expect(s.beds).toBe(beds - 1);
        expect(s.pests.length).toBe(0);
    });

    test("popper shoots its lane and gets credit; glowbud pays its owner; burrowers dodge peas", () => {
        const s = garden.init(3, testPlayers(2), false);
        s.nextIn = 1e9;
        s.grid[1 * C + 1] = { t: 0, owner: "p0", hp: 300, max: 300, timer: 0 };
        s.pests.push({ t: 0, row: 1, x: 8, hp: 100, max: 100, eat: false, under: false });
        s.pests.push({ t: 0, row: 3, x: 8, hp: 100, max: 100, eat: false, under: false });
        run(s, 12000);
        const p0 = P(s, "p0");
        expect(p0.kills).toBe(1);
        expect(p0.dmg).toBe(100);
        expect(s.pests.length).toBe(1);
        expect(s.pests[0]!.row).toBe(3);
        expect(garden.scores(s).p0).toBe(25 + 25);
        // glowbud
        const p1 = P(s, "p1");
        p1.en = 0;
        s.grid[2 * C] = { t: 1, owner: "p1", hp: 300, max: 300, timer: 100 };
        garden.step(s, 150);
        expect(p1.en).toBeGreaterThanOrEqual(25);
        // burrower: immune to peas until it surfaces
        s.pests = [{ t: 3, row: 1, x: 8, hp: 1000, max: 1000, eat: false, under: true }];
        s.grid[1 * C + 6] = { t: 2, owner: "p1", hp: 2400, max: 2400, timer: 0 }; // it digs under walls too
        run(s, 8000);
        expect(s.pests[0]!.hp).toBe(1000);
        expect(s.pests[0]!.x).toBeLessThan(6);
        run(s, 6000);
        expect(s.pests[0]!.under).toBe(false);
        run(s, 3000);
        expect(s.pests[0]!.hp).toBeLessThan(1000);
    });

    test("puffball arms, then bursts the pests on top of it", () => {
        const s = garden.init(3, testPlayers(1), false);
        s.nextIn = 1e9;
        const p = P(s, "p0");
        p.cur = 2 * C + 4;
        p.sel = 3;
        garden.input(s, "p0", { k: "act" });
        expect(s.grid[2 * C + 4]?.t).toBe(3);
        expect(garden.view(s).g.slice((2 * C + 4) * 2, (2 * C + 4) * 2 + 2)).toBe("M0");
        run(s, 5100);
        expect(garden.view(s).g.slice((2 * C + 4) * 2, (2 * C + 4) * 2 + 2)).toBe("N0");
        s.pests.push({ t: 2, row: 2, x: 6, hp: 300, max: 300, eat: false, under: false });
        s.pests.push({ t: 0, row: 2, x: 6.3, hp: 100, max: 100, eat: false, under: false });
        s.pests.push({ t: 0, row: 3, x: 4.6, hp: 100, max: 100, eat: false, under: false });
        run(s, 6000);
        expect(s.grid[2 * C + 4]).toBeNull();
        expect(p.kills).toBe(2);
        expect(s.pests.length).toBe(1);
    });

    test("waves grow and the last one has the big beetle; bots win; idle loses", () => {
        const won = playRound(1, 3, true);
        expect(garden.over(won.s)).toBe(true);
        expect(won.s.won).toBe(true);
        expect(won.s.wave).toBe(WAVES.length);
        const sc = garden.scores(won.s);
        for (const p of won.s.ps) expect(sc[p.id]).toBe(Math.round(p.dmg / 4) + 25 * p.kills + 5 * p.plants + 300 + 40 * won.s.beds);
        expect(garden.alive(won.s, "p0")).toBe(true);
        console.log(`garden 3 bots won in ${won.secs}s with ${won.s.beds} beds`);
        // Good bots win most rounds at every size (kids will do worse; the last wave is meant to be hard).
        let wins = 0;
        let rounds = 0;
        for (const n of [1, 3, 8, 15, 30]) {
            for (const seed of [1, 2, 3]) {
                const r = playRound(seed, n, true);
                rounds++;
                if (r.s.won) wins++;
                console.log(`garden ${n} bots seed ${seed}: won=${r.s.won} in ${r.secs}s beds ${r.s.beds}`);
            }
        }
        expect(wins).toBeGreaterThanOrEqual(rounds / 2);
        const idle = playRound(11, 4, false);
        expect(garden.over(idle.s)).toBe(true);
        expect(idle.s.won).toBe(false);
        expect(idle.s.beds).toBe(0);
        expect(garden.view(idle.s).bd).toBe(0);
        expect(garden.view(idle.s).ph).toBe(2);
    });

    test("big beetle spawns in the final wave", () => {
        const s = garden.init(9, testPlayers(2), false);
        let sawBig = false;
        for (let i = 0; i < 20 * 200 && !garden.over(s); i++) {
            garden.step(s, 50);
            if (s.pests.some((e) => e.t === 4)) {
                sawBig = true;
                expect(s.wave).toBe(WAVES.length);
                expect(garden.view(s).big).toBe(1);
                break;
            }
            s.beds = 5; // keep it going
        }
        expect(sawBig).toBe(true);
    });

    test("demo: beds reset, waves loop, never over; join/leave/rejoin", () => {
        const s = garden.init(4, testPlayers(2), true);
        let resets = 0;
        let last = s.beds;
        for (let i = 0; i < 20 * 400; i++) {
            garden.step(s, 50);
            if (s.beds > last) resets++;
            last = s.beds;
            expect(garden.over(s)).toBe(false);
        }
        expect(resets).toBeGreaterThan(0);
        expect(s.wave).toBeGreaterThan(WAVES.length);
        expect(garden.view(s).W).toBe(0);
        // join grows rows and bumps the roster version
        const ver = garden.view(s).static!.ver;
        for (let k = 0; k < 20; k++) garden.join(s, testPlayer(`j${k}`, k));
        const v = garden.view(s);
        expect(v.static!.ver).toBeGreaterThan(ver);
        expect(v.R).toBe(10);
        expect(v.g.length).toBe(10 * C * 2);
        expect(v.P.length).toBe(22);
        // the newcomer can plant
        const j = P(s, "j3");
        j.cur = 8 * C + 2;
        j.en = 300;
        garden.input(s, "j3", { k: "act" });
        expect(s.grid[8 * C + 2]?.owner).toBe("j3");
        j.kills = 7;
        // leave: plants stay (owner shown as "~"), rejoin keeps stats
        garden.leave(s, "j3");
        expect(s.ps.some((p) => p.id === "j3")).toBe(false);
        expect(garden.view(s).g.slice((8 * C + 2) * 2 + 1, (8 * C + 2) * 2 + 2)).toBe("~");
        expect(garden.view(s).R).toBe(10); // rows never shrink
        garden.join(s, testPlayer("j3", 3));
        expect(P(s, "j3").kills).toBe(7);
        garden.join(s, testPlayer("j3", 4)); // a badge change only
        expect(s.ps.filter((p) => p.id === "j3").length).toBe(1);
        garden.input(s, "j3", { k: "act2" });
        garden.leave(s, "ghost");
    });

    test("diff/patch rebuilds every view exactly", () => {
        const s = garden.init(21, testPlayers(12), false);
        let prev = (() => {
            const { static: _s, ...r } = garden.view(s);
            return r as GardenView;
        })();
        let full = 0;
        let part = 0;
        for (let i = 0; i < 20 * 60; i++) {
            if (i % 10 === 0) bot(s);
            garden.step(s, 50);
            const { static: _s, ...next } = garden.view(s);
            const d = garden.diff!(prev, next as GardenView);
            if (d) {
                const back = garden.patch!(prev, JSON.parse(JSON.stringify(d)));
                expect(back).toEqual(next as GardenView);
                part += JSON.stringify(d).length;
                full += JSON.stringify(next).length;
            }
            prev = next as GardenView;
        }
        console.log(`garden diff ${part} vs full ${full} chars`);
        expect(part).toBeLessThan(full);
        expect(garden.diff!(prev, { ...prev, P: [...prev.P, [0, 0, 0, 0, 0, 0]] })).toBeTruthy();
    });

    test("fuzz: 34 players, random inputs, joins and leaves", () => {
        const s = garden.init(99, testPlayers(34), true);
        let seed = 12345;
        const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
        const kinds = ["dir", "act", "act2", "tap", "stick", "flick", "dirUp"] as const;
        const dirs = ["up", "down", "left", "right"] as const;
        let maxLen = 0;
        let worst = 0;
        const views: GardenView[] = [];
        const t0 = performance.now();
        for (let i = 0; i < 12000; i++) {
            for (let k = 0; k < 6; k++) {
                const p = s.ps[Math.floor(rnd() * s.ps.length)];
                if (!p) continue;
                const kind = kinds[Math.floor(rnd() * kinds.length)]!;
                const d = dirs[Math.floor(rnd() * 4)]!;
                let ev: Input;
                if (kind === "tap") ev = { k: "tap", x: rnd() * 1100 - 50, y: rnd() * 1100 - 50 };
                else if (kind === "dir") ev = { k: "dir", d, src: rnd() < 0.5 ? "key" : "swipe" };
                else if (kind === "stick") ev = { k: "stick", a: rnd() * 7, m: rnd() };
                else if (kind === "flick" || kind === "dirUp") ev = { k: kind, d };
                else ev = { k: kind };
                garden.input(s, p.id, ev);
            }
            if (i % 500 === 250) garden.leave(s, `p${Math.floor(rnd() * 40)}`);
            if (i % 500 === 0) garden.join(s, testPlayer(`p${Math.floor(rnd() * 40)}`, i % 12));
            const a = performance.now();
            garden.step(s, 50);
            const v = garden.view(s);
            garden.fx(s);
            worst = Math.max(worst, performance.now() - a);
            const { static: _st, ...rest } = v;
            const str = JSON.stringify(rest);
            expect(str.includes("null")).toBe(false);
            for (const arr of [v.e, v.b, v.x]) for (const n of arr) expect(Number.isFinite(n)).toBe(true);
            for (const row of v.P) for (const n of row) expect(Number.isFinite(n)).toBe(true);
            maxLen = Math.max(maxLen, str.length);
            if (i % 1000 === 0) views.push(fullView(v));
        }
        const ms = performance.now() - t0;
        console.log(`garden fuzz: view max ${maxLen} chars, 12000 ticks ${ms.toFixed(0)}ms, worst tick ${worst.toFixed(2)}ms`);
        expect(maxLen).toBeLessThan(6000);
        expect(ms).toBeLessThan(6000);
        for (const v of views) renderAllWays(garden, v, "p3");
    });

    test("perf: 30-player scored round with bots", () => {
        const s = garden.init(8, testPlayers(30), false);
        const t0 = performance.now();
        let maxLen = 0;
        for (let i = 0; i < 3600 && !garden.over(s); i++) {
            if (i % 10 === 0) bot(s);
            garden.step(s, 50);
            const { static: _s, ...rest } = garden.view(s);
            maxLen = Math.max(maxLen, JSON.stringify(rest).length);
            garden.fx(s);
        }
        const ms = performance.now() - t0;
        console.log(`garden 30 bots: ${ms.toFixed(0)}ms, view max ${maxLen} chars`);
        expect(ms).toBeLessThan(3000);
    });

    test("render: preview, fresh and stepped views, every way", () => {
        const pv = garden.preview();
        expect(pv.staticData!.n.length).toBeGreaterThan(0);
        expect(pv.e.length).toBeGreaterThan(0);
        renderAllWays(garden, pv, "p0");
        renderAllWays(garden, pv, "unknown");
        const s = garden.init(5, testPlayers(30), false);
        renderAllWays(garden, fullView(garden.view(s)), "p2");
        for (let i = 0; i < 20 * 90; i++) {
            if (i % 10 === 0) bot(s);
            garden.step(s, 50);
            if (i % 300 === 0) renderAllWays(garden, fullView(garden.view(s)), "p7");
        }
        const ctx = stubCtx();
        // ended view and a damaged/garbage view must not throw
        s.ph = 2;
        garden.render(ctx, fullView(garden.view(s)), { t: 0, me: "p1", tile: false });
        garden.render(ctx, { ...pv, R: 99, g: "Z~".repeat(500), e: [NaN, 1e9, -5, 3], P: [[1e9, -3, NaN, 99999, 1, 1]] } as any, { t: 0, me: "p0", tile: false });
        garden.render(ctx, {} as any, { t: 0, me: null, tile: true });
    });

    test("track compiles, 15-40 s", () => {
        const c = compileTrack(track);
        const sec = trackSeconds(c);
        expect(sec).toBeGreaterThanOrEqual(15);
        expect(sec).toBeLessThanOrEqual(40);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
    });
});

test("solo garden: one player plays a whole game; every view passes the server's check", async () => {
    const { garden: solo } = await import("../shared/games/garden/index");
    const { validSoloView } = await import("../server/views");
    const s = solo.init(777);
    const tapCell = (r: number, c: number) => solo.input(s, { k: "tap", x: 90 + c * 100 + 50, y: 76 + r * (788 / 5) + 40 });
    const card = (i: number) => solo.input(s, { k: "tap", x: 14 + i * 245 + 100, y: 874 + 50 });
    let t = 0;
    let plays = 0;
    while (!solo.over(s) && t < 200_000) {
        if (t % 1000 === 0) {
            // Generators in column 0, poppers in 1..3, row by row.
            const k = (t / 1000) % 10;
            if (k < 5) { card(1); tapCell(k, 0); } else { card(0); tapCell(k - 5, 1 + (plays++ % 3)); }
        }
        solo.step(s, 50);
        t += 50;
        if (t % 250 === 0) expect(validSoloView("garden", JSON.parse(JSON.stringify(solo.view(s))))).toBe(true);
    }
    expect(solo.over(s)).toBe(true);
    expect(solo.score(s)).toBeGreaterThan(0);
    expect(validSoloView("garden", solo.preview())).toBe(true);
});
