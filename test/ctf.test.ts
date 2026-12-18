import { describe, expect, test } from "bun:test";
import { ctf, type CtfState } from "../shared/games/ctf/index";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

function players(n: number, oneTeam = false): ArenaPlayer[] {
    return testPlayers(n).map((p, i) => ({ ...p, team: oneTeam ? 0 : i % 2 }));
}
function run(s: CtfState, ms: number) {
    for (let t = 0; t < ms; t += 50) ctf.step(s, 50);
}
const P = (s: CtfState, id: string) => s.ps.find((p) => p.id === id)!;

describe("capture the flag", () => {
    test("map is deterministic, symmetric and fully connected", () => {
        const a = ctf.init(11, players(4), false);
        const b = ctf.init(11, players(4), false);
        expect(Array.from(a.grid)).toEqual(Array.from(b.grid));
        expect(a.rects).toEqual(b.rects);
        const W = 48;
        const H = 44;
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) expect(a.grid[y * W + x]).toBe(a.grid[y * W + (W - 1 - x)]!);
        // every player starts on floor at their own base half
        for (const p of a.ps) {
            expect(a.grid[Math.floor(p.y) * W + Math.floor(p.x)]).toBe(0);
            expect(p.team === 0 ? p.x < 24 : p.x >= 24).toBe(true);
        }
        // different seeds -> different maps (usually)
        const c = ctf.init(12, players(4), false);
        expect(Array.from(c.grid)).not.toEqual(Array.from(a.grid));
        // static rects cover exactly the walls
        let area = 0;
        for (let i = 0; i < a.rects.length; i += 4) area += a.rects[i + 2]! * a.rects[i + 3]!;
        expect(area).toBe(a.grid.reduce((n, v) => n + v, 0));
    });

    test("stick moves, keys stop on release, swipes keep running, tap on self stops", () => {
        const s = ctf.init(3, players(2), false);
        const p = P(s, "p0");
        const x0 = p.x;
        ctf.input(s, "p0", { k: "dir", d: "right", src: "key" });
        ctf.input(s, "p0", { k: "stick", a: 0, m: 1 });
        run(s, 500);
        expect(p.x).toBeGreaterThan(x0 + 2);
        ctf.input(s, "p0", { k: "dirUp", d: "right" });
        ctf.input(s, "p0", { k: "stick", a: 0, m: 0 });
        const x1 = p.x;
        run(s, 300);
        expect(p.x).toBe(x1);
        // swipe
        ctf.input(s, "p0", { k: "stick", a: 0, m: 0.6 });
        ctf.input(s, "p0", { k: "dir", d: "right", src: "swipe" });
        ctf.input(s, "p0", { k: "stick", a: 0, m: 0 });
        run(s, 300);
        expect(p.x).toBeGreaterThan(x1 + 0.5);
        // tap on self stops (and the following act does not sprint)
        const cd = p.cd;
        ctf.input(s, "p0", { k: "tap", x: p.x * (1000 / 48), y: 1000 - 44 * (1000 / 48) + p.y * (1000 / 48) });
        ctf.input(s, "p0", { k: "act" });
        expect(p.cd).toBe(cd);
        const x2 = p.x;
        run(s, 300);
        expect(p.x).toBe(x2);
    });

    test("act sprints with a cooldown", () => {
        const s = ctf.init(3, players(2), false);
        const p = P(s, "p0");
        ctf.input(s, "p0", { k: "act" });
        expect(p.sprint).toBeGreaterThan(0);
        expect(p.cd).toBe(3000);
        p.sprint = 0;
        ctf.input(s, "p0", { k: "act" });
        expect(p.sprint).toBe(0);
    });

    test("walls block movement", () => {
        const s = ctf.init(3, players(2), false);
        const p = P(s, "p0");
        ctf.input(s, "p0", { k: "stick", a: Math.PI, m: 1 });
        run(s, 3000);
        expect(p.x).toBeGreaterThan(1);
    });

    test("tag in own half drops flag; capture flow and scoring", () => {
        const s = ctf.init(5, players(2), false);
        const red = P(s, "p0");
        const blue = P(s, "p1");
        // Red teleports onto the blue flag -> picks it up.
        red.x = s.flags[1].x;
        red.y = s.flags[1].y;
        blue.x = 30;
        blue.y = 2.5;
        ctf.step(s, 50);
        expect(red.carry).toBe(true);
        expect(s.flags[1].st).toBe(1);
        expect(red.pts).toBe(10);
        // Blue catches red in blue's half -> tag (+20); blue is standing on the
        // dropped flag, so it is returned home right away (+30).
        blue.x = red.x + 0.5;
        blue.y = red.y;
        ctf.step(s, 50);
        expect(red.carry).toBe(false);
        expect(red.dead).toBeGreaterThan(0);
        expect(blue.pts).toBe(50);
        expect(s.flags[1].st).toBe(0);
        // Red respawns at base after 3s and can't move meanwhile.
        expect(red.x).toBeLessThan(24);
        ctf.input(s, "p0", { k: "stick", a: 0, m: 1 });
        const rx = red.x;
        run(s, 2900);
        expect(red.x).toBe(rx);
        run(s, 200);
        expect(red.dead).toBe(0);
        // Red grabs again and carries it into the red zone -> capture.
        blue.x = 30;
        blue.y = 2.5;
        red.x = s.flags[1].x;
        red.y = s.flags[1].y;
        ctf.step(s, 50);
        expect(red.carry).toBe(true);
        red.x = 4.5;
        red.y = 22;
        ctf.step(s, 50);
        expect(s.caps).toEqual([1, 0]);
        expect(red.carry).toBe(false);
        expect(s.flags[1].st).toBe(0);
        const sc = ctf.scores(s);
        expect(sc.p0).toBe(10 + 10 + 100 + 50);
        expect(sc.p1).toBe(50);
        expect(ctf.alive(s, "p0")).toBe(true);
    });

    test("no capture while own flag is away; enemies can't tag in their own half... of the attacker", () => {
        const s = ctf.init(5, players(2), false);
        const red = P(s, "p0");
        const blue = P(s, "p1");
        // Blue takes red's flag and stays put in red's half far from red.
        blue.x = s.flags[0].x;
        blue.y = s.flags[0].y;
        red.x = 40;
        red.y = 2.5;
        ctf.step(s, 50);
        expect(blue.carry).toBe(true);
        // Red takes blue flag home -> no capture because red flag is away.
        red.x = s.flags[1].x;
        red.y = s.flags[1].y;
        ctf.step(s, 50);
        expect(red.carry).toBe(true);
        red.x = 4.5;
        red.y = 22;
        blue.x = 30;
        blue.y = 2.5; // blue in own half; red at red home
        ctf.step(s, 50);
        expect(s.caps).toEqual([0, 0]);
        // Red standing in red half touches blue who is in blue half: nothing.
        red.x = 23.5;
        red.y = 30;
        blue.x = 24.2;
        blue.y = 30;
        // make sure both positions are open floor for the test
        s.grid.fill(0);
        ctf.step(s, 50);
        expect(red.dead).toBe(0);
        expect(blue.dead).toBe(0);
    });

    test("dropped flag returns after 10s; over at 5 captures (not in demo)", () => {
        const s = ctf.init(5, players(2), false);
        s.flags[0].st = 2;
        s.flags[0].x = 20;
        s.flags[0].y = 5;
        s.grid.fill(0);
        for (const p of s.ps) {
            p.x = 40;
            p.y = 40;
        }
        run(s, 10100);
        expect(s.flags[0].st as number).toBe(0);
        expect(ctf.over(s)).toBe(false);
        s.caps[1] = 5;
        expect(ctf.over(s)).toBe(true);
        const d = ctf.init(5, players(2), true);
        d.caps[0] = 9;
        expect(ctf.over(d)).toBe(false);
    });

    test("demo respawn ~1.5s; one-team practice capture works; join/leave", () => {
        const s = ctf.init(8, players(1, true), true);
        const p = P(s, "p0");
        p.x = s.flags[1].x;
        p.y = s.flags[1].y;
        ctf.step(s, 50);
        expect(p.carry).toBe(true);
        p.x = 4.5;
        p.y = 22;
        ctf.step(s, 50);
        expect(s.caps[0]).toBe(1);
        const ver = ctf.view(s).static!.ver;
        const p5 = testPlayer("p5", 5);
        ctf.join(s, p5);
        const n = P(s, "p5");
        expect(n.team).toBe(1);
        const st = ctf.view(s).static!;
        expect(st.ver).toBeGreaterThan(ver);
        expect((st.data as any).n[1]).toEqual(["p5", [p5.av.bg, p5.av.fg, p5.av.pat], 1]);
        // n tags p in blue half
        p.x = 30;
        p.y = 22;
        n.x = 30.3;
        n.y = 22;
        s.grid.fill(0);
        ctf.step(s, 50);
        expect(p.dead).toBeGreaterThan(0);
        run(s, 1500);
        expect(p.dead).toBe(0);
        // leaving while carrying drops the flag
        n.x = s.flags[0].x;
        n.y = s.flags[0].y;
        ctf.step(s, 50);
        expect(n.carry).toBe(true);
        ctf.leave(s, "p5");
        expect(s.flags[0].st).toBe(2);
        expect(s.ps.length).toBe(1);
    });

    test("deterministic simulation for same inputs", () => {
        const sim = () => {
            const s = ctf.init(99, players(10), false);
            for (let i = 0; i < 300; i++) {
                for (const [k, p] of s.ps.entries()) ctf.input(s, p.id, { k: "stick", a: (p.team ? Math.PI : 0) + Math.sin(i / 20 + k), m: 1 });
                ctf.step(s, 50);
            }
            return JSON.stringify(ctf.view(s));
        };
        expect(sim()).toBe(sim());
    });

    test("view compact with 30 players; render preview and stepped views", () => {
        const s = ctf.init(1234, players(30), false);
        const views: any[] = [];
        for (let i = 0; i < 400; i++) {
            for (const [k, p] of s.ps.entries())
                if (i % 10 === 0) ctf.input(s, p.id, { k: "stick", a: (p.team ? Math.PI : 0) + Math.sin(i / 30 + k), m: 1 });
            if (i % 40 === 0) for (const p of s.ps) ctf.input(s, p.id, { k: "act" });
            ctf.step(s, 50);
            if (i % 50 === 0) views.push(ctf.view(s));
        }
        const v = ctf.view(s);
        const { static: st, ...rest } = v;
        const len = JSON.stringify(rest).length;
        console.log(`ctf view ${len} chars, static ${JSON.stringify(st).length} chars`);
        expect(len).toBeLessThan(6000);
        const ctx = stubCtx();
        ctf.render(ctx, ctf.preview(), { t: 0, me: "p0", tile: false });
        ctf.render(ctx, ctf.preview(), { t: 0, me: null, tile: true });
        for (const vv of [...views, v]) {
            const full = { ...vv, staticData: st!.data } as any;
            ctf.render(ctx, full, { t: 500, me: "p3", tile: false });
            ctf.render(ctx, full, { t: 500, me: "p4", tile: true });
            ctf.render(ctx, full, { t: 500, me: null, tile: false });
        }
        renderAllWays(ctf, ctf.preview(), "p0");
        for (const vv of views.slice(0, 3)) renderAllWays(ctf, { ...vv, staticData: st!.data }, "p3");
        ctf.fx(s);
    });

    test("perf: 30 players, 2000 ticks", () => {
        const s = ctf.init(8, players(30), true);
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) {
            if (i % 20 === 0) for (const [k, p] of s.ps.entries()) ctf.input(s, p.id, { k: "stick", a: k + i, m: 1 });
            ctf.step(s, 50);
            ctf.view(s);
            ctf.fx(s);
        }
        const ms = performance.now() - t0;
        console.log(`ctf 2000 ticks: ${ms.toFixed(0)}ms`);
        expect(ms).toBeLessThan(1000);
    });
});
