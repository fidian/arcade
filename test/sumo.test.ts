import { describe, expect, test } from "bun:test";
import { sumo, type SumoState } from "../shared/games/sumo/index";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);
function run(s: SumoState, ms: number) {
    for (let t = 0; t < ms; t += 50) sumo.step(s, 50);
}
function toFight(s: SumoState) {
    while (s.ph !== 1) sumo.step(s, 50);
}
const P = (s: SumoState, id: string) => s.ps.find((p) => p.id === id)!;

describe("sumo", () => {
    test("init is deterministic for a seed and spawns on a ring", () => {
        const a = sumo.init(42, players(8), false);
        const b = sumo.init(42, players(8), false);
        expect(a.ps.map((p) => [p.x, p.y])).toEqual(b.ps.map((p) => [p.x, p.y]));
        const c = sumo.init(43, players(8), false);
        expect(a.ps.map((p) => [p.x, p.y])).not.toEqual(c.ps.map((p) => [p.x, p.y]));
        const d0 = Math.hypot(a.ps[0]!.x - 500, a.ps[0]!.y - 535);
        for (const p of a.ps) expect(Math.abs(Math.hypot(p.x - 500, p.y - 535) - d0)).toBeLessThan(0.01);
        // Same inputs -> same result.
        for (const s of [a, b]) {
            toFight(s);
            sumo.input(s, "p0", { k: "stick", a: 0.3, m: 1 });
            sumo.input(s, "p3", { k: "act" });
            run(s, 4000);
        }
        expect(a.ps.map((p) => [p.x, p.y, p.st])).toEqual(b.ps.map((p) => [p.x, p.y, p.st]));
    });

    test("stick accelerates, swipe nudges, keys do not double up", () => {
        const s = sumo.init(1, players(2), false);
        toFight(s);
        const p = P(s, "p0");
        const x0 = p.x;
        sumo.input(s, "p0", { k: "stick", a: 0, m: 1 });
        run(s, 300);
        expect(p.x).toBeGreaterThan(x0 + 10);
        const vx = p.vx;
        sumo.input(s, "p0", { k: "dir", d: "right", src: "key" });
        expect(p.vx).toBe(vx);
        sumo.input(s, "p0", { k: "dir", d: "down", src: "swipe" });
        expect(p.vy).toBeGreaterThan(50);
    });

    test("act dashes with a cooldown; tap dashes toward the tap point", () => {
        const s = sumo.init(1, players(2), false);
        toFight(s);
        const p = P(s, "p0");
        p.vx = p.vy = 0;
        sumo.input(s, "p0", { k: "stick", a: Math.PI, m: 1 });
        sumo.input(s, "p0", { k: "act" });
        expect(p.vx).toBeLessThan(-400);
        expect(p.cd).toBe(1500);
        const vx = p.vx;
        sumo.input(s, "p0", { k: "act" }); // on cooldown: nothing
        expect(p.vx).toBe(vx);
        run(s, 1600);
        p.vx = p.vy = 0;
        sumo.input(s, "p0", { k: "stick", a: 0, m: 0 });
        sumo.input(s, "p0", { k: "tap", x: p.x, y: p.y + 300 });
        sumo.input(s, "p0", { k: "act" }); // the act that follows a tap is swallowed
        expect(p.vy).toBeGreaterThan(400);
        expect(Math.abs(p.vx)).toBeLessThan(1);
    });

    test("collision shoves the other disc off the island and credits the knocker", () => {
        const s = sumo.init(5, players(3), false);
        toFight(s);
        const a = P(s, "p0");
        const b = P(s, "p1");
        const c = P(s, "p2");
        c.x = 500;
        c.y = 300; // out of the way
        a.x = 700;
        a.y = 535;
        a.vx = a.vy = 0;
        a.face = 0;
        b.x = 700 + s.r * 2 + 4;
        b.y = 535;
        b.vx = b.vy = 0;
        sumo.input(s, "p0", { k: "stick", a: 0, m: 0 });
        sumo.input(s, "p0", { k: "act" }); // dash right into b
        expect(a.vx).toBeGreaterThan(400);
        run(s, 2000);
        expect(b.st).not.toBe(0);
        expect(a.st).toBe(0);
        expect(a.gain).toBeGreaterThanOrEqual(2); // knock-off credit
        expect(s.kos.length).toBe(1);
    });

    test("heat scoring: last standing +3, falls ranked, round never ends early", () => {
        const s = sumo.init(9, players(3), false);
        toFight(s);
        const [a, b, c] = ["p0", "p1", "p2"].map((id) => P(s, id)) as [any, any, any];
        b.x = 2000; // falls first: 0 pts
        sumo.step(s, 50);
        expect(b.st).toBe(1);
        c.x = -2000; // falls second: 1 pt
        sumo.step(s, 50);
        expect(s.ph).toBe(2); // only a left -> heat over
        expect(b.score).toBe(0);
        expect(c.score).toBe(1);
        expect(a.score).toBe(2 + 3);
        expect(sumo.alive(s, "p1")).toBe(true);
        expect(sumo.over(s)).toBe(false);
        // next heat comes back with everyone standing
        run(s, 2700);
        expect(s.heat).toBe(2);
        expect(s.ps.every((p) => p.st === 0)).toBe(true);
        const sc = sumo.scores(s);
        expect(sc.p0).toBe(5);
    });

    test("one player: heat ends when they fall or after 30s", () => {
        const s = sumo.init(2, players(1), false);
        toFight(s);
        run(s, 29000);
        expect(s.ph).toBe(1);
        run(s, 1100);
        expect(s.ph).toBe(2);
        expect(s.ps[0]!.score).toBe(3);
        run(s, 3000);
        toFight(s);
        s.ps[0]!.x = 5000;
        sumo.step(s, 50);
        expect(s.ph).toBe(2);
        expect(sumo.over(s)).toBe(false);
    });

    test("island shrinks during a heat", () => {
        const s = sumo.init(2, players(4), false);
        toFight(s);
        for (const p of s.ps) p.shield = 0;
        const r0 = s.R;
        // keep everyone in the middle so the heat runs to time
        for (let i = 0; i < 400; i++) {
            for (const [k, p] of s.ps.entries()) {
                p.x = 300 + k * 120;
                p.y = 535;
                p.vx = p.vy = 0;
            }
            sumo.step(s, 50);
        }
        expect(s.R).toBeLessThan(r0 - 100);
    });

    test("demo: fallen players return after ~1.5s, never over, join/leave", () => {
        const s = sumo.init(3, players(2), true);
        toFight(s);
        const p = P(s, "p0");
        p.x = 3000;
        sumo.step(s, 50);
        expect(p.st).toBe(1);
        run(s, 1600);
        expect(p.st).toBe(0);
        expect(Math.hypot(p.x - 500, p.y - 535)).toBeLessThan(s.R);
        expect(sumo.over(s)).toBe(false);
        expect(s.ph).toBe(1);
        const ver = sumo.view(s).static!.ver;
        const p9 = testPlayer("p9", 6);
        sumo.join(s, p9);
        expect(s.ps.length).toBe(3);
        expect(sumo.view(s).static!.ver).toBeGreaterThan(ver);
        expect((sumo.view(s).static!.data as any).n[2]).toEqual(["p9", [p9.av.bg, p9.av.fg, p9.av.pat]]);
        sumo.leave(s, "p1");
        expect(s.ps.length).toBe(2);
        const v = sumo.view(s);
        expect(v.static!.data).toBeDefined();
        expect((v.static!.data as any).n.length).toBe(2);
    });

    test("view is compact with 30 players; render works", () => {
        const s = sumo.init(77, players(30), false);
        const views: any[] = [];
        for (let i = 0; i < 400; i++) {
            for (const [k, p] of s.ps.entries()) sumo.input(s, p.id, { k: "stick", a: (k * 0.7 + i * 0.01) % 6.28, m: 1 });
            if (i % 30 === 0) for (const p of s.ps) sumo.input(s, p.id, { k: "act" });
            sumo.step(s, 50);
            if (i % 50 === 0) views.push(sumo.view(s));
        }
        const v = sumo.view(s);
        const { static: st, ...rest } = v;
        const len = JSON.stringify(rest).length;
        const slen = JSON.stringify(st).length;
        console.log(`sumo view ${len} chars, static ${slen} chars`);
        expect(len).toBeLessThan(6000);
        const ctx = stubCtx();
        sumo.render(ctx, sumo.preview(), { t: 0, me: "p1", tile: false });
        sumo.render(ctx, sumo.preview(), { t: 0, me: null, tile: true });
        for (const vv of [...views, v]) {
            const full = { ...vv, staticData: st!.data } as any;
            sumo.render(ctx, full, { t: 1234, me: "p3", tile: false });
            sumo.render(ctx, full, { t: 1234, me: "p4", tile: true });
            sumo.render(ctx, full, { t: 1234, me: null, tile: false });
        }
        // board phase render
        while (s.ph !== 2) sumo.step(s, 50);
        sumo.render(ctx, { ...sumo.view(s), staticData: st!.data } as any, { t: 0, me: "p5", tile: false });
        sumo.render(ctx, { ...sumo.view(s), staticData: st!.data } as any, { t: 0, me: "p5", tile: true });
        renderAllWays(sumo, { ...sumo.view(s), staticData: st!.data }, "p5");
        renderAllWays(sumo, sumo.preview(), "p1");
        for (const vv of views.slice(0, 3)) renderAllWays(sumo, { ...vv, staticData: st!.data }, "p3");
        expect(sumo.fx(s).length).toBeGreaterThanOrEqual(0);
    });

    test("perf: 30 players, 2000 ticks", () => {
        const s = sumo.init(8, players(30), true);
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) {
            if (i % 20 === 0) for (const [k, p] of s.ps.entries()) sumo.input(s, p.id, { k: "stick", a: k + i, m: 1 });
            sumo.step(s, 50);
            sumo.view(s);
            sumo.fx(s);
        }
        const ms = performance.now() - t0;
        console.log(`sumo 2000 ticks: ${ms.toFixed(0)}ms`);
        expect(ms).toBeLessThan(1000);
    });
});
