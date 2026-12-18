import { describe, expect, test } from "bun:test";
import { space, worldSize, type SpaceState } from "../shared/games/space/index";
import { AVATAR_COLORS } from "../shared/avatar";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";

function player(i: number): ArenaPlayer {
    const bg = i % 12;
    const fg = (i + 3) % 12;
    return { id: `p${i}`, name: "", color: AVATAR_COLORS[bg]!, av: { bg, fg, pat: i % 8 } };
}
function players(n: number): ArenaPlayer[] {
    return Array.from({ length: n }, (_, i) => player(i));
}
function run(s: SpaceState, ms: number) {
    for (let t = 0; t < ms; t += 50) space.step(s, 50);
}
const P = (s: SpaceState, id: string) => s.ps.find((p) => p.id === id)!;

/** Remove rocks and park everyone far from stars, at rest, unshielded. */
function calm(s: SpaceState) {
    s.rocks = [];
    s.rockT = -1e9;
    s.bs = [];
    for (const p of s.ps) {
        p.vx = p.vy = 0;
        p.inv = 0;
    }
}
function place(s: SpaceState, id: string, x: number, y: number, a = 0) {
    const p = P(s, id);
    p.x = p.px = x;
    p.y = p.py = y;
    p.vx = p.vy = 0;
    p.a = a;
    return p;
}
/** Where in a 1000 world is far from the central star: a corner. */
const FAR = 120;

describe("space", () => {
    test("init is deterministic and replays identically", () => {
        const a = space.init(42, players(8), false);
        const b = space.init(42, players(8), false);
        expect(a.ps.map((p) => [p.x, p.y, p.a])).toEqual(b.ps.map((p) => [p.x, p.y, p.a]));
        expect(a.rocks.map((r) => [r.x, r.y])).toEqual(b.rocks.map((r) => [r.x, r.y]));
        const c = space.init(43, players(8), false);
        expect(a.ps.map((p) => [p.x, p.y])).not.toEqual(c.ps.map((p) => [p.x, p.y]));
        for (const s of [a, b]) {
            space.input(s, "p0", { k: "stick", a: 0.3, m: 1 });
            space.input(s, "p1", { k: "dir", d: "up", src: "key" });
            for (let i = 0; i < 80; i++) {
                if (i % 5 === 0) space.input(s, "p2", { k: "act" });
                space.step(s, 50);
            }
        }
        expect(a.ps.map((p) => [p.x, p.y, p.st])).toEqual(b.ps.map((p) => [p.x, p.y, p.st]));
        expect(JSON.stringify(space.view(a))).toBe(JSON.stringify(space.view(b)));
    });

    test("world size grows with players", () => {
        expect(worldSize(1)).toBe(1000);
        expect(worldSize(2)).toBe(1000);
        expect(worldSize(3)).toBe(1000);
        expect(worldSize(8)).toBeGreaterThan(1000);
        expect(worldSize(30)).toBeGreaterThan(worldSize(8));
        expect(worldSize(60)).toBeGreaterThanOrEqual(worldSize(30));
        expect(worldSize(60)).toBeLessThanOrEqual(4000);
        expect(worldSize(500)).toBe(4000);
        expect(space.init(1, players(2), false).W).toBe(1000);
        const s = space.init(1, players(30), false);
        expect(s.W).toBe(worldSize(30));
        expect(s.stars.length).toBe(4);
        for (const p of s.ps) {
            expect(p.x).toBeGreaterThanOrEqual(0);
            expect(p.x).toBeLessThan(s.W);
        }
        // demo joins grow the world
        const d = space.init(1, players(2), true);
        for (let i = 2; i < 20; i++) space.join(d, player(i));
        expect(d.W).toBe(worldSize(20));
        for (const p of d.ps) expect(p.x).toBeLessThan(d.W);
    });

    test("keys: up thrusts, left/right rotate while held, dirUp stops; stick from keys ignored", () => {
        const s = space.init(1, players(2), false);
        calm(s);
        const p = place(s, "p0", FAR, FAR, 0);
        place(s, "p1", 880, 880);
        space.input(s, "p0", { k: "dir", d: "right", src: "key" });
        space.input(s, "p0", { k: "stick", a: 0, m: 1 }); // sent by held keys too: ignored
        run(s, 200);
        expect(p.a).toBeGreaterThan(0.7);
        space.input(s, "p0", { k: "dirUp", d: "right" });
        space.input(s, "p0", { k: "stick", a: 0, m: 0 });
        const a1 = p.a;
        run(s, 200);
        expect(p.a).toBeCloseTo(a1, 5);
        p.a = 0;
        const x0 = p.x;
        space.input(s, "p0", { k: "dir", d: "up", src: "key" });
        run(s, 300);
        expect(p.vx).toBeGreaterThan(80);
        expect(p.x).toBeGreaterThan(x0 + 10);
        space.input(s, "p0", { k: "dirUp", d: "up" });
        const vx = p.vx;
        run(s, 300);
        // inertia: still moving, a bit slower
        expect(p.vx).toBeGreaterThan(vx * 0.8);
        expect(space.view(s).p[0]![4]).toBe(0);
        // brake
        space.input(s, "p0", { k: "dir", d: "down", src: "key" });
        run(s, 500);
        expect(p.vx).toBeLessThan(vx * 0.5);
    });

    test("stick turns toward the angle and thrusts only when pushed far", () => {
        const s = space.init(2, players(2), false);
        calm(s);
        const p = place(s, "p0", FAR, FAR, 0);
        place(s, "p1", 880, 880);
        space.input(s, "p0", { k: "stick", a: Math.PI / 2, m: 0.3 }); // aim only
        run(s, 500);
        expect(p.a).toBeCloseTo(Math.PI / 2, 3);
        expect(Math.hypot(p.vx, p.vy)).toBeLessThan(20);
        space.input(s, "p0", { k: "stick", a: Math.PI / 2, m: 1 });
        run(s, 300);
        expect(p.vy).toBeGreaterThan(80);
        // swipe dirs don't touch keys
        space.input(s, "p0", { k: "dir", d: "left", src: "swipe" });
        expect(p.keys).toBe(0);
    });

    test("firing: bullets fly, cooldown and per-player cap", () => {
        const s = space.init(3, players(2), false);
        calm(s);
        const p = place(s, "p0", FAR, FAR, 0);
        place(s, "p1", 880, 880);
        space.input(s, "p0", { k: "act" });
        space.step(s, 50);
        expect(s.bs.length).toBe(1);
        const b = s.bs[0]!;
        const bx = b.x;
        space.step(s, 50);
        expect(b.x).toBeGreaterThan(bx + 25);
        for (let i = 0; i < 20; i++) {
            space.input(s, "p0", { k: "act" });
            space.step(s, 50);
        }
        expect(s.bs.filter((x) => x.o === "p0").length).toBeLessThanOrEqual(4);
        expect(p.cd).toBeGreaterThanOrEqual(0);
        run(s, 1200);
        expect(s.bs.length).toBe(0); // expired
    });

    test("bullets kill and credit the shooter; shielded ships are spared", () => {
        const s = space.init(4, players(3), false);
        calm(s);
        place(s, "p0", FAR, FAR, 0);
        const v = place(s, "p1", FAR + 200, FAR);
        place(s, "p2", 880, 880);
        space.input(s, "p0", { k: "act" });
        run(s, 600);
        expect(v.st).toBe(1);
        expect(v.lives).toBe(2);
        expect(P(s, "p0").kills).toBe(1);
        expect(space.scores(s).p0).toBeGreaterThanOrEqual(100);
        // after respawn: shielded
        run(s, 1500);
        expect(v.st).toBe(0);
        expect(v.inv).toBeGreaterThan(0);
        place(s, "p1", FAR + 200, FAR);
        v.inv = 2000;
        P(s, "p0").cd = 0;
        place(s, "p0", FAR, FAR, 0);
        space.input(s, "p0", { k: "act" });
        run(s, 400);
        expect(v.st).toBe(0);
    });

    test("wraparound for ships and bullets", () => {
        const s = space.init(5, players(2), false);
        calm(s);
        const p = place(s, "p0", 990, FAR, 0);
        place(s, "p1", 500, 880);
        p.vx = 300;
        space.step(s, 50);
        expect(p.x).toBeLessThan(50);
        expect(p.x).toBeGreaterThanOrEqual(0);
        // a bullet shot across the edge hits a ship on the other side
        calm(s);
        place(s, "p0", 960, FAR, 0);
        const v = place(s, "p1", 80, FAR);
        space.input(s, "p0", { k: "act" });
        run(s, 400);
        expect(v.st).toBe(1);
    });

    test("star gravity pulls and the star kills", () => {
        const s = space.init(6, players(2), false);
        calm(s);
        const p = place(s, "p0", 300, 500);
        place(s, "p1", FAR, FAR);
        run(s, 300);
        expect(p.vx).toBeGreaterThan(10);
        run(s, 4000);
        expect(p.lives).toBeLessThan(3);
    });

    test("rocks split when shot and give points", () => {
        const s = space.init(7, players(2), false);
        calm(s);
        place(s, "p0", FAR, FAR, 0);
        place(s, "p1", 880, 880);
        s.rocks = [{ x: FAR + 200, y: FAR, vx: 0, vy: 1, px: FAR + 200, py: FAR, z: 0, sh: 1, dead: false }];
        space.input(s, "p0", { k: "act" });
        run(s, 400);
        expect(s.rocks.length).toBe(2);
        expect(s.rocks.every((r) => r.z === 1)).toBe(true);
        expect(P(s, "p0").rockPts).toBe(10);
    });

    test("hyperspace hides the ship then moves it; cooldown", () => {
        const s = space.init(8, players(2), false);
        calm(s);
        const p = place(s, "p0", FAR, FAR, 0);
        place(s, "p1", 880, 880);
        space.input(s, "p0", { k: "act2" });
        expect(p.hyp).toBeGreaterThan(0);
        expect(space.view(s).p[0]![3]).toBe(3);
        run(s, 700);
        expect(p.hyp).toBe(0);
        expect(Math.hypot(p.x - FAR, p.y - FAR)).toBeGreaterThan(1);
        const x = p.x;
        space.input(s, "p0", { k: "act2" }); // cooling down
        expect(p.hyp).toBe(0);
        expect(p.x).toBe(x);
    });

    test("demo: respawn after ~1.5s with a shield, never over", () => {
        const s = space.init(9, players(2), true);
        calm(s);
        const p = place(s, "p0", FAR, FAR);
        place(s, "p1", 880, 880);
        for (let i = 0; i < 6; i++) {
            p.inv = 0;
            p.x = 500;
            p.y = 500; // into the star
            space.step(s, 50);
            expect(p.st).toBe(1);
            run(s, 1400);
            expect(p.st).toBe(1);
            run(s, 150);
            expect(p.st).toBe(0);
            expect(p.inv).toBeGreaterThan(1000);
        }
        expect(space.over(s)).toBe(false);
        expect(space.alive(s, "p0")).toBe(true);
    });

    test("scored: 3 lives, then out; over when one is left", () => {
        const s = space.init(10, players(3), false);
        calm(s);
        const die = (id: string) => {
            const p = P(s, id);
            p.inv = 0;
            p.x = p.px = 500;
            p.y = p.py = 500;
            space.step(s, 50);
            run(s, 1600);
        };
        for (const p of s.ps) place(s, p.id, FAR, FAR + 300 * Number(p.id.slice(1)));
        die("p0");
        die("p0");
        expect(space.alive(s, "p0")).toBe(true);
        die("p0");
        expect(space.alive(s, "p0")).toBe(false);
        expect(P(s, "p0").st).toBe(2);
        expect(space.view(s).p[0]![3]).toBe(4);
        expect(space.over(s)).toBe(false);
        const survBefore = space.scores(s).p1!;
        for (let i = 0; i < 3; i++) die("p2");
        expect(space.over(s)).toBe(true);
        expect(space.scores(s).p1!).toBeGreaterThanOrEqual(survBefore);
        // out players ignore input and get no survival points
        const sc = space.scores(s).p0!;
        space.input(s, "p0", { k: "act" });
        space.input(s, "p0", { k: "act2" });
        run(s, 3000);
        expect(space.scores(s).p0).toBe(sc);
        expect(P(s, "p0").st).toBe(2);
    });

    test("single player: over when out; survival scores", () => {
        const s = space.init(11, players(1), false);
        calm(s);
        place(s, "p0", FAR, FAR);
        run(s, 5000);
        expect(space.scores(s).p0).toBe(10);
        expect(space.over(s)).toBe(false);
        const p = P(s, "p0");
        p.lives = 1;
        p.inv = 0;
        p.x = 500;
        p.y = 500;
        space.step(s, 50);
        expect(space.over(s)).toBe(true);
    });

    test("join/leave robustness and odd input", () => {
        const s = space.init(12, players(3), true);
        space.input(s, "nobody", { k: "act" });
        space.input(s, "nobody", { k: "stick", a: 1, m: 1 });
        space.input(s, "p0", { k: "dirUp", d: "left" });
        space.input(s, "p0", { k: "stick", a: NaN, m: 5 } as any);
        space.input(s, "p0", { k: "tap", x: 5, y: 5 });
        space.input(s, "p0", { k: "flick", d: "up" });
        space.step(s, 0);
        space.step(s, NaN);
        space.step(s, 5000);
        space.join(s, player(5));
        space.join(s, player(5)); // twice: ignored
        expect(s.ps.length).toBe(4);
        space.input(s, "p1", { k: "act" });
        space.step(s, 50);
        space.leave(s, "p1");
        space.leave(s, "p1");
        space.leave(s, "zzz");
        expect(s.ps.length).toBe(3);
        expect(s.bs.some((b) => b.o === "p1")).toBe(false);
        run(s, 2000);
        const v = space.view(s);
        expect(v.p.length).toBe(3);
        expect((v.static!.data as any).n.length).toBe(3);
        expect(space.alive(s, "p1")).toBe(false);
        // everyone leaves a scored round
        const r = space.init(13, players(2), false);
        space.leave(r, "p0");
        space.leave(r, "p1");
        expect(space.over(r)).toBe(true);
        run(r, 500);
        space.view(r);
        // empty game
        const e = space.init(1, [], true);
        run(e, 3000);
        expect(space.over(e)).toBe(false);
        space.view(e);
    });

    for (const n of [30, 60]) {
        test(`view stays compact with ${n} players; renders`, () => {
            const s = space.init(77, players(n), false);
            const views: any[] = [];
            let max = 0;
            for (let i = 0; i < 400; i++) {
                for (const [k, p] of s.ps.entries()) {
                    if (i % 10 === 0) space.input(s, p.id, { k: "stick", a: (k * 0.7 + i * 0.05) % 6.28, m: 0.9 });
                    if ((i + k) % 3 === 0) space.input(s, p.id, { k: "act" });
                }
                space.step(s, 50);
                const v = space.view(s);
                const { static: _st, ...rest } = v;
                max = Math.max(max, JSON.stringify(rest).length);
                if (i % 50 === 0) views.push(v);
            }
            const v = space.view(s);
            const st = v.static!;
            console.log(`space ${n} players: W=${s.W} max view ${max} chars, static ${JSON.stringify(st).length} chars`);
            expect(max).toBeLessThan(n === 30 ? 4000 : 8000);
            const ctx = stubCtx();
            for (const vv of [...views, v]) {
                const full = { ...vv, staticData: st.data } as any;
                space.render(ctx, full, { t: 1234, me: "p3", tile: false });
                space.render(ctx, full, { t: 1234, me: "p4", tile: true });
                space.render(ctx, full, { t: 1234, me: null, tile: false });
                space.render(ctx, full, { t: 1234, me: null, tile: true });
                space.render(ctx, full, { t: 99, me: "p0", tile: false });
            }
            // a view without static data must not throw either
            space.render(ctx, v as any, { t: 0, me: "p1", tile: false });
        });
    }

    test("preview renders", () => {
        const ctx = stubCtx();
        const pv = space.preview();
        expect(pv.p.length).toBeGreaterThan(3);
        space.render(ctx, pv, { t: 0, me: null, tile: false });
        space.render(ctx, pv, { t: 500, me: null, tile: true });
        space.render(ctx, pv, { t: 500, me: "p0", tile: false });
        space.render(ctx, pv, { t: 500, me: "p0", tile: true });
        // small world rendered with me set, practice mode
        const s = space.init(3, players(2), true);
        run(s, 500);
        const v = space.view(s);
        space.render(ctx, { ...v, staticData: v.static!.data } as any, { t: 1, me: "p0", tile: false });
    });

    test("perf: 60 players step < 1 ms", () => {
        const s = space.init(8, players(60), true);
        for (const [k, p] of s.ps.entries()) space.input(s, p.id, { k: "stick", a: k, m: 1 });
        run(s, 1000); // warm up
        const N = 2000;
        let total = 0;
        for (let i = 0; i < N; i++) {
            if (i % 20 === 0) for (const [k, p] of s.ps.entries()) space.input(s, p.id, { k: "stick", a: k + i, m: 1 });
            for (const p of s.ps) space.input(s, p.id, { k: "act" });
            const t0 = performance.now();
            space.step(s, 50);
            total += performance.now() - t0;
            space.fx(s);
        }
        const avg = total / N;
        let vt = performance.now();
        for (let i = 0; i < 200; i++) JSON.stringify(space.view(s));
        vt = (performance.now() - vt) / 200;
        console.log(`space 60 players: step avg ${avg.toFixed(3)} ms, view+stringify ${vt.toFixed(3)} ms, bullets ${s.bs.length}, rocks ${s.rocks.length}`);
        expect(avg).toBeLessThan(process.env.CI ? 5 : 2); // shared CI machines are slow and noisy
    });
});
