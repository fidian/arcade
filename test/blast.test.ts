import { describe, expect, test } from "bun:test";
import { blast, gridSize, type BlastState, type BlastView } from "../shared/games/blast/index";
import { track } from "../shared/games/blast/music";
import { compileTrack, trackSeconds } from "../shared/music";
import { Rng } from "../shared/rng";
import type { Input } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

function run(s: BlastState, ms: number) {
    for (let t = 0; t < ms; t += 50) blast.step(s, 50);
}
const P = (s: BlastState, id: string) => s.ps.find((p) => p.id === id)!;
const cell = (s: BlastState, x: number, y: number) => s.grid[y * s.w + x]!;

/** Empty the board (keep pillars) so a test can lay out exactly what it needs. */
function blank(s: BlastState) {
    for (let i = 0; i < s.grid.length; i++) {
        if (s.grid[i] !== 1) s.grid[i] = 0;
        s.hide[i] = 0;
    }
    s.gStr = null;
}
function put(s: BlastState, id: string, x: number, y: number) {
    const p = P(s, id);
    p.cx = p.tx = x;
    p.cy = p.ty = y;
    p.prog = 0;
}
const full = (s: BlastState): BlastView => {
    const { static: st, ...rest } = blast.view(s);
    return { ...rest, staticData: st!.data as any };
};

describe("blast", () => {
    test("deterministic for a seed; grid scales with players; spawns are clear", () => {
        const a = blast.init(42, testPlayers(8), false);
        const b = blast.init(42, testPlayers(8), false);
        const c = blast.init(43, testPlayers(8), false);
        expect(Array.from(a.grid)).toEqual(Array.from(b.grid));
        expect(Array.from(a.grid)).not.toEqual(Array.from(c.grid));
        expect(gridSize(2)).toEqual([13, 11]);
        expect(gridSize(6)).toEqual([13, 11]);
        expect(gridSize(40)).toEqual([31, 27]);
        const big = blast.init(1, testPlayers(40), false);
        expect([big.w, big.h]).toEqual([31, 27]);
        // Each spawn: on open floor with free cells around, and spread apart.
        for (const s of [a, big]) {
            for (const p of s.ps) {
                expect(cell(s, p.cx, p.cy)).toBe(0);
                let open = 0;
                for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const x = p.cx + dx!;
                    const y = p.cy + dy!;
                    if (x >= 0 && y >= 0 && x < s.w && y < s.h && cell(s, x, y) === 0) open++;
                }
                expect(open).toBeGreaterThanOrEqual(2);
            }
            const pos = new Set(s.ps.map((p) => `${p.cx},${p.cy}`));
            expect(pos.size).toBe(s.ps.length);
        }
        // Same inputs -> same result.
        const rng = (seed: number) => new Rng(seed);
        for (const s of [a, b]) {
            const r = rng(5);
            for (let i = 0; i < 600; i++) {
                for (const p of s.ps) {
                    if (r.next() < 0.1) blast.input(s, p.id, { k: "dir", d: r.pick(["up", "down", "left", "right"] as const), src: "swipe" });
                    if (r.next() < 0.03) blast.input(s, p.id, { k: "act" });
                }
                blast.step(s, 50);
            }
        }
        expect(JSON.stringify(blast.view(a))).toBe(JSON.stringify(blast.view(b)));
    });

    test("pillars at odd/odd, walking tile to tile, keys hold until dirUp", () => {
        const s = blast.init(3, testPlayers(2), false);
        blank(s);
        expect(cell(s, 1, 1)).toBe(1);
        put(s, "p0", 0, 0);
        put(s, "p1", 12, 10);
        const p = P(s, "p0");
        blast.input(s, "p0", { k: "dir", d: "right", src: "key" });
        blast.step(s, 50);
        expect(p.prog).toBeGreaterThan(0);
        expect(p.prog).toBeLessThan(1); // smooth, part-way
        run(s, 1000);
        expect(p.cx).toBeGreaterThanOrEqual(3);
        blast.input(s, "p0", { k: "dirUp", d: "right" });
        run(s, 600);
        const x = p.cx;
        expect(p.tx).toBe(p.cx);
        run(s, 600);
        expect(p.cx).toBe(x); // stopped on a tile
        // Pillar blocks: at an odd x, down is a pillar at y=1.
        put(s, "p0", 1, 0);
        blast.input(s, "p0", { k: "dir", d: "down", src: "key" });
        run(s, 500);
        expect([p.cx, p.cy]).toEqual([1, 0]);
        blast.input(s, "p0", { k: "dirUp", d: "down" });
        // Out of bounds blocks.
        put(s, "p0", 0, 0);
        blast.input(s, "p0", { k: "dir", d: "up", src: "key" });
        run(s, 500);
        expect([p.cx, p.cy]).toEqual([0, 0]);
    });

    test("swipe keeps moving, turns at the next opening, tap stops", () => {
        const s = blast.init(3, testPlayers(2), false);
        blank(s);
        put(s, "p0", 0, 0);
        put(s, "p1", 12, 10);
        const p = P(s, "p0");
        blast.input(s, "p0", { k: "dir", d: "right", src: "swipe" });
        run(s, 150);
        // Swipe down while in the corridor next to pillars: keeps going right until x is even.
        blast.input(s, "p0", { k: "dir", d: "down", src: "swipe" });
        run(s, 1500);
        expect(p.cx % 2).toBe(0);
        expect(p.cy).toBeGreaterThan(1);
        blast.input(s, "p0", { k: "tap", x: 500, y: 500 });
        run(s, 400);
        const at = [p.cx, p.cy];
        run(s, 800);
        expect([p.cx, p.cy]).toEqual(at);
        expect(p.tx === p.cx && p.ty === p.cy).toBe(true);
    });

    test("bombs: fuse, cross stopped by pillars, crates break, chains, knockouts credited", () => {
        const s = blast.init(9, testPlayers(3), false);
        blank(s);
        put(s, "p0", 4, 4);
        put(s, "p1", 4, 6); // two below: in range 2
        put(s, "p2", 12, 10);
        // crate to the right at distance 1; another bomb to the left (chain)
        s.grid[4 * s.w + 5] = 2;
        s.hide[4 * s.w + 5] = 11; // range power-up
        s.gStr = null;
        const p0 = P(s, "p0");
        blast.input(s, "p0", { k: "act" });
        expect(s.bombs.length).toBe(1);
        blast.input(s, "p0", { k: "act" }); // limit 1
        expect(s.bombs.length).toBe(1);
        s.bombs.push({ owner: "p2", cx: 2, cy: 4, tx: 2, ty: 4, prog: 0, kd: -1, fuse: 99999 });
        // p0 walks away up then... (4,3) is open (x even); go up two.
        blast.input(s, "p0", { k: "dir", d: "up", src: "key" });
        run(s, 600);
        blast.input(s, "p0", { k: "dirUp", d: "up" });
        // p0 at (4,2)? Move it out of the cross entirely.
        put(s, "p0", 0, 0);
        run(s, 1700);
        expect(s.bombs.length).toBe(0); // exploded and chained
        expect(cell(s, 5, 4)).toBe(3); // burning crate
        expect(p0.crates).toBe(1);
        expect(P(s, "p1").alive).toBe(false);
        expect(P(s, "p1").out).toBe(true);
        expect(p0.kos).toBe(1);
        expect(blast.alive(s, "p1")).toBe(false);
        // Fire at (3,4)? pillar at (3,3) is not on the arm. Pillars stop the arm: (4,4)->up (4,3),(4,2) ok.
        run(s, 600);
        expect(cell(s, 5, 4)).toBe(11); // power-up revealed
        // walk onto it
        put(s, "p0", 5, 4);
        blast.step(s, 50);
        expect(p0.range).toBe(3);
        expect(cell(s, 5, 4)).toBe(0);
        // Pillar blocking: a blast at (3,0) going down hits (3,1) pillar -> no fire at (3,2).
        s.bombs.push({ owner: "p0", cx: 3, cy: 0, tx: 3, ty: 0, prog: 0, kd: -1, fuse: 50 });
        put(s, "p0", 3, 2);
        blast.step(s, 50);
        expect(s.fire[1 * s.w + 3]).toBe(0);
        expect(s.fire[0 * s.w + 4]).toBeGreaterThan(0);
        expect(p0.alive).toBe(true);
    });

    test("own bomb gives no credit; scoring and game over", () => {
        const s = blast.init(4, testPlayers(3), false);
        blank(s);
        put(s, "p0", 0, 0);
        put(s, "p1", 12, 0);
        put(s, "p2", 12, 10);
        blast.input(s, "p1", { k: "act" });
        run(s, 2400);
        const p1 = P(s, "p1");
        expect(p1.alive).toBe(false);
        expect(p1.kos).toBe(0);
        expect(P(s, "p0").kos).toBe(0);
        expect(blast.over(s)).toBe(false);
        let sc = blast.scores(s);
        expect(sc.p1).toBe(0); // first out
        expect(sc.p0).toBe(2); // outlasted one
        // p0 knocks out p2 -> over, p0 gets KO + outlast + last-standing bonus
        s.bombs.push({ owner: "p0", cx: 12, cy: 9, tx: 12, ty: 9, prog: 0, kd: -1, fuse: 50 });
        blast.step(s, 50);
        expect(blast.over(s)).toBe(true);
        sc = blast.scores(s);
        expect(sc.p2).toBe(2);
        expect(sc.p0).toBe(5 + 2 * 2 + 5);
        expect(blast.fx(s).some((f) => f.s === "win" && f.p === "p0")).toBe(true);
    });

    test("one player: round ends only when they are knocked out", () => {
        const s = blast.init(4, testPlayers(1), false);
        run(s, 5000);
        expect(blast.over(s)).toBe(false);
        blast.input(s, "p0", { k: "act" });
        run(s, 2500);
        expect(blast.over(s)).toBe(true);
    });

    test("power-ups: bombs, speed, kick pushes a bomb", () => {
        const s = blast.init(4, testPlayers(2), false);
        blank(s);
        put(s, "p1", 12, 10);
        const p = P(s, "p0");
        for (const [x, code] of [[1, 10], [2, 12], [3, 13]] as const) s.grid[x] = code;
        put(s, "p0", 0, 0);
        blast.input(s, "p0", { k: "dir", d: "right", src: "key" });
        run(s, 1200);
        blast.input(s, "p0", { k: "dirUp", d: "right" });
        expect(p.bombs).toBe(2);
        expect(p.speed).toBe(1);
        expect(p.kick).toBe(true);
        // Kick: bomb at (6,0), p0 at (5,0) pushes right.
        put(s, "p0", 5, 0);
        s.bombs.push({ owner: "p1", cx: 6, cy: 0, tx: 6, ty: 0, prog: 0, kd: -1, fuse: 99999 });
        blast.input(s, "p0", { k: "dir", d: "right", src: "key" });
        run(s, 1000);
        const b = s.bombs[0]!;
        expect(b.cx).toBe(12); // slid to the wall
        expect(b.kd).toBe(-1);
        // Bombs block players without kick.
        blast.input(s, "p0", { k: "dirUp", d: "right" });
        p.kick = false;
        put(s, "p0", 10, 0);
        s.bombs[0]!.cx = s.bombs[0]!.tx = 11;
        blast.input(s, "p0", { k: "dir", d: "right", src: "key" });
        run(s, 800);
        expect(p.cx).toBe(10);
    });

    test("sudden death: blocks fall from the edge in the last 30 s and knock out", () => {
        const s = blast.init(4, testPlayers(2), false);
        blank(s);
        put(s, "p0", 0, 0); // corner: first in the spiral
        put(s, "p1", 6, 5); // centre: safe
        run(s, 119000);
        expect(blast.view(s).sd).toBe(0);
        expect(P(s, "p0").alive).toBe(true);
        run(s, 1100);
        expect(blast.view(s).sd).toBe(1);
        expect(blast.view(s).wn.length).toBeGreaterThan(0);
        run(s, 1000);
        expect(cell(s, 0, 0)).toBe(4);
        expect(P(s, "p0").alive).toBe(false);
        expect(blast.over(s)).toBe(true);
        expect(blast.view(s).tl).toBeLessThanOrEqual(30);
    });

    test("demo: respawn after 2 s, nothing ends, crates regrow, join and leave", () => {
        const s = blast.init(3, testPlayers(2), true);
        const p = P(s, "p0");
        blast.input(s, "p0", { k: "act" });
        run(s, 2300);
        expect(p.alive).toBe(false);
        expect(blast.alive(s, "p0")).toBe(true);
        expect(blast.over(s)).toBe(false);
        run(s, 2000);
        expect(p.alive).toBe(true);
        expect(p.shield).toBeGreaterThan(0);
        expect(s.grid[p.cy * s.w + p.cx]).toBe(0);
        // Clear all crates: they come back slowly.
        for (let i = 0; i < s.grid.length; i++) if (s.grid[i] === 2) s.grid[i] = 0;
        s.gStr = null;
        run(s, 5000);
        expect(Array.from(s.grid).filter((c) => c === 2).length).toBeGreaterThan(0);
        expect(blast.view(s).tl).toBe(-1);
        // Join / rejoin / leave
        const ver = blast.view(s).static!.ver;
        const p9 = testPlayer("p9", 6);
        blast.join(s, p9);
        expect(s.ps.length).toBe(3);
        expect(P(s, "p9").alive).toBe(true);
        expect(blast.view(s).static!.ver).toBeGreaterThan(ver);
        expect((blast.view(s).static!.data as any).n[2]).toEqual(["p9", [p9.av.bg, p9.av.fg, p9.av.pat]]);
        blast.join(s, testPlayer("p9", 7));
        expect(s.ps.length).toBe(3);
        expect((blast.view(s).static!.data as any).n[2][1]).toEqual([7 % 12, (7 + 1 + 2) % 12, 7]);
        blast.leave(s, "p1");
        expect(s.ps.length).toBe(2);
        expect((blast.view(s).static!.data as any).n.length).toBe(2);
        blast.leave(s, "nobody");
        blast.input(s, "nobody", { k: "act" });
    });

    test("diff/patch rebuilds the view exactly", () => {
        const s = blast.init(11, testPlayers(12), false);
        const r = new Rng(3);
        let prev = blast.view(s);
        delete (prev as any).static;
        let patched = prev;
        let nulls = 0;
        for (let i = 0; i < 800; i++) {
            for (const p of s.ps) {
                if (r.next() < 0.1) blast.input(s, p.id, { k: "dir", d: r.pick(["up", "down", "left", "right"] as const), src: "swipe" });
                if (r.next() < 0.04) blast.input(s, p.id, { k: "act" });
            }
            blast.step(s, 50);
            const next = blast.view(s);
            delete (next as any).static;
            const d = blast.diff!(prev, next);
            if (d === null) {
                nulls++;
                patched = next;
            } else {
                const wire = JSON.parse(JSON.stringify(d));
                patched = blast.patch!(JSON.parse(JSON.stringify(patched)), wire);
                expect(JSON.parse(JSON.stringify(patched))).toEqual(JSON.parse(JSON.stringify(next)));
            }
            prev = next;
        }
        expect(nulls).toBe(0);
    });

    test("fuzz: 36 players, thousands of ticks, joins and leaves, garbage inputs", () => {
        const r = new Rng(99);
        const s = blast.init(5, testPlayers(36), true);
        const dirs = ["up", "down", "left", "right"] as const;
        const ctx = stubCtx();
        let maxLen = 0;
        let maxStep = 0;
        const views: BlastView[] = [];
        let nextId = 100;
        const t0 = performance.now();
        for (let i = 0; i < 6000; i++) {
            for (const p of s.ps) {
                const x = r.next();
                let ev: Input | null = null;
                if (x < 0.05) ev = { k: "dir", d: r.pick(dirs), src: r.next() < 0.5 ? "key" : "swipe" };
                else if (x < 0.08) ev = { k: "dirUp", d: r.pick(dirs) };
                else if (x < 0.1) ev = { k: "act" };
                else if (x < 0.105) ev = { k: "tap", x: r.next() * 1000, y: r.next() * 1000 };
                else if (x < 0.11) ev = { k: "stick", a: r.next() * 7, m: r.next() };
                else if (x < 0.112) ev = { k: "flick", d: r.pick(dirs) };
                else if (x < 0.114) ev = { k: "act2" };
                if (ev) blast.input(s, p.id, ev);
            }
            if (i % 500 === 250) blast.leave(s, s.ps[r.int(s.ps.length)]!.id);
            if (i % 500 === 0) blast.join(s, testPlayer(`j${nextId++}`, nextId));
            const a = performance.now();
            blast.step(s, 50);
            const v = blast.view(s);
            blast.fx(s);
            maxStep = Math.max(maxStep, performance.now() - a);
            const { static: st, ...rest } = v;
            const js = JSON.stringify(rest);
            expect(js.includes("null")).toBe(false);
            maxLen = Math.max(maxLen, js.length);
            if (i % 997 === 0) views.push({ ...rest, staticData: st!.data as any });
            if (i % 100 === 0) {
                for (const row of v.p) for (const n of row) expect(Number.isFinite(n)).toBe(true);
                for (const n of [...v.b, ...v.e, ...v.wn, ...v.k]) expect(Number.isFinite(n)).toBe(true);
            }
        }
        const ms = performance.now() - t0;
        console.log(`blast fuzz 6000 ticks: ${ms.toFixed(0)}ms, max step ${maxStep.toFixed(1)}ms, max view ${maxLen} chars`);
        expect(maxLen).toBeLessThan(5000);
        expect(ms).toBeLessThan(6000);
        for (const v of views) {
            renderAllWays(blast, v, "p3");
            renderAllWays(blast, v, "nobody");
            blast.render(ctx, v, { t: 50, me: v.staticData!.n[0]![0], tile: false });
        }
    });

    test("fuzz: scored rounds of 30 run to the end; view stays bounded", () => {
        for (const seed of [1, 2, 3]) {
            const r = new Rng(seed);
            const s = blast.init(seed, testPlayers(30), false);
            let maxLen = 0;
            for (let i = 0; i < 3000 && !blast.over(s); i++) {
                for (const p of s.ps) {
                    if (r.next() < 0.08) blast.input(s, p.id, { k: "dir", d: r.pick(["up", "down", "left", "right"] as const), src: "swipe" });
                    if (r.next() < 0.02) blast.input(s, p.id, { k: "act" });
                }
                blast.step(s, 50);
                const { static: _st, ...rest } = blast.view(s);
                maxLen = Math.max(maxLen, JSON.stringify(rest).length);
                if (i % 400 === 0) renderAllWays(blast, full(s), "p1");
            }
            expect(maxLen).toBeLessThan(5000);
            for (const v of Object.values(blast.scores(s))) expect(Number.isFinite(v)).toBe(true);
            renderAllWays(blast, full(s), "p1");
            expect(blast.over(s) || s.time >= 149000).toBe(true);
        }
    });

    test("preview and junk views render; static is small", () => {
        const pv = blast.preview();
        expect(pv.p.length).toBe(8);
        expect(pv.tl).toBe(97);
        renderAllWays(blast, pv, "p1");
        renderAllWays(blast, pv, null);
        renderAllWays(blast, pv, "zz");
        const ctx = stubCtx();
        for (const junk of [{}, { p: [[NaN, 1e9, -5]], g: 5, b: [1, 2], e: [9e9], wn: [-1, 2], k: [99, 99, 99] }, { staticData: { w: 1e6, h: -3, n: [] } }]) {
            blast.render(ctx, junk as any, { t: 0, me: "p0", tile: false });
            blast.render(ctx, junk as any, { t: 0, me: null, tile: true });
        }
        const big = blast.init(1, testPlayers(40), false);
        const st = JSON.stringify(blast.view(big).static);
        expect(st.length).toBeLessThan(1500);
        // Camera mode on a big map (fit < 52): render as a player.
        renderAllWays(blast, full(big), "p7");
    });

    test("track compiles, 15-40 s, volumes in range", () => {
        const c = compileTrack(track);
        const sec = trackSeconds(c);
        expect(sec).toBeGreaterThanOrEqual(15);
        expect(sec).toBeLessThanOrEqual(40);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0.18).toBeLessThanOrEqual(0.2);
    });
});
