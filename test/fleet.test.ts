import { describe, expect, test } from "bun:test";
import { fleet, type FleetState, type FleetView } from "../shared/games/fleet/index";
import { track } from "../shared/games/fleet/music";
import { compileTrack, trackSeconds } from "../shared/music";
import type { Input } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const P = (s: FleetState, id: string) => s.ps.find((p) => p.id === id)!;
function run(s: FleetState, ms: number) {
    for (let t = 0; t < ms; t += 50) fleet.step(s, 50);
}
function toPlay(s: FleetState) {
    while (s.ph === 0) fleet.step(s, 50);
}
function full(v: ReturnType<typeof fleet.view>): FleetView {
    const { static: st, ...rest } = v;
    return { ...rest, staticData: st!.data as any };
}
/** Freeze the formation in place (march speed 0) by parking it mid-screen each tick. */
function quiet(s: FleetState) {
    s.bombs = [];
    s.divers = [];
    s.diving = s.diving.map(() => false);
    s.saucer = null;
    s.saucerT = 1e9;
    s.diveT = 1e9;
}
/** A good bot: steer under the nearest column, shield when a bomb is close. */
const lastOx = new WeakMap<FleetState, [number, number]>();
function bot(s: FleetState) {
    const [pox, pt] = lastOx.get(s) ?? [s.ox, s.time - 50];
    const vel = s.time > pt ? ((s.ox - pox) * 1000) / (s.time - pt) : 0;
    lastOx.set(s, [s.ox, s.time]);
    for (const p of s.ps) {
        if (p.dead) continue;
        let tx = p.x;
        let best = 1e9;
        for (let c = 0; c < s.cols; c++)
            for (let r = 0; r < s.rows; r++) {
                const i = r * s.cols + c;
                if (s.hp[i]! > 0 && !s.diving[i]) {
                    const x = s.ox + c * 64 + 32 + (vel * (922 - (s.oy + r * 50 + 25))) / 950;
                    const d = Math.abs(x - p.x);
                    if (d < best) {
                        best = d;
                        tx = x;
                    }
                }
            }
        let danger = false;
        for (let i = 0; i + 1 < s.bombs.length; i += 2) if (Math.abs(s.bombs[i]! - p.x) < 30 && s.bombs[i + 1]! > 780) danger = true;
        if (danger) fleet.input(s, p.id, { k: "act2" });
        fleet.input(s, p.id, { k: "stick", a: tx > p.x ? 0 : Math.PI, m: Math.min(1, Math.abs(tx - p.x) / 40) });
        fleet.input(s, p.id, { k: "act" });
    }
}

describe("fleet", () => {
    test("same seed gives the same game", () => {
        const go = (seed: number) => {
            const s = fleet.init(seed, testPlayers(6), false);
            for (let i = 0; i < 20 * 40; i++) {
                if (i % 7 === 0) bot(s);
                fleet.step(s, 50);
            }
            return JSON.stringify(fleet.view(s));
        };
        expect(go(11)).toBe(go(11));
        expect(go(11)).not.toBe(go(12));
    });

    test("formation and bomb rate scale with players", () => {
        const a = fleet.init(1, testPlayers(2), false);
        const b = fleet.init(1, testPlayers(30), false);
        expect(a.total).toBeLessThan(b.total);
        expect(Math.max(...b.max)).toBeGreaterThan(Math.max(...a.max));
        expect(a.shields.length).toBe(4);
        expect(b.shields.length).toBe(5);
        // spread along the line
        const xs = b.ps.map((p) => p.x);
        expect(Math.min(...xs)).toBeLessThan(100);
        expect(Math.max(...xs)).toBeGreaterThan(900);
    });

    test("movement by stick x component; auto-fire and act extra shot with cooldown", () => {
        const s = fleet.init(3, testPlayers(1), false);
        toPlay(s);
        quiet(s);
        const p = P(s, "p0");
        const x0 = p.x;
        fleet.input(s, "p0", { k: "stick", a: 0, m: 1 });
        run(s, 500);
        expect(p.x).toBeGreaterThan(x0 + 150);
        fleet.input(s, "p0", { k: "stick", a: Math.PI / 2, m: 1 }); // straight down: no x
        const x1 = p.x;
        run(s, 300);
        expect(p.x).toBeCloseTo(x1);
        fleet.input(s, "p0", { k: "stick", a: Math.PI, m: 1 });
        run(s, 5000);
        expect(p.x).toBe(28); // clamped
        fleet.input(s, "p0", { k: "stick", a: 0, m: 0 });
        // auto-fire: about one shot per 0.6 s
        s.shots = [];
        let fired = 0;
        for (let i = 0; i < 24; i++) {
            const n = s.shots.length;
            fleet.step(s, 50);
            if (s.shots.length > n) fired++;
        }
        expect(fired).toBe(2);
        s.shots = [];
        fleet.input(s, "p0", { k: "act" });
        expect(s.shots.length).toBe(1);
        fleet.input(s, "p0", { k: "act" });
        expect(s.shots.length).toBe(1);
        // garbage input never throws
        for (const ev of [{ k: "stick", a: NaN, m: Infinity }, { k: "tap", x: 1, y: 2 }, { k: "dir", d: "left", src: "swipe" }, { k: "zzz" }, null] as any[])
            fleet.input(s, "p0", ev as Input);
        fleet.input(s, "nobody", { k: "act" });
        expect(Number.isFinite(p.x)).toBe(true);
    });

    test("shots kill aliens and score; armored aliens take two hits", () => {
        const s = fleet.init(5, testPlayers(1), false);
        toPlay(s);
        quiet(s);
        const p = P(s, "p0");
        // Pick the bottom alien of column 2 and park the cannon under it.
        const c = 2;
        const r = s.rows - 1;
        const i = r * s.cols + c;
        expect(s.hp[i]).toBe(1);
        const before = p.pts;
        s.shots = [{ x: s.ox + c * 64 + 32, y: s.oy + r * 50 + 25 + 30, o: "p0" }];
        fleet.step(s, 50);
        expect(s.hp[i]).toBe(0);
        expect(p.pts - before).toBe(10);
        expect(p.kills).toBe(1);
        // Clear wave 1 at once: wave 2 has a row of armored aliens on top.
        const fresh = fleet.init(5, testPlayers(1), false);
        fresh.hp = fresh.hp.map(() => 0);
        toPlay(fresh);
        fleet.step(fresh, 50);
        expect(fresh.wave).toBe(2);
        expect(fresh.rt[0]).toBe(2);
        expect(P(fresh, "p0").pts).toBe(100); // wave-clear bonus
        toPlay(fresh);
        quiet(fresh);
        const j = 3; // row 0
        expect(fresh.hp[j]).toBe(2);
        const hitAt = () => (fresh.shots = [{ x: fresh.ox + j * 64 + 32, y: fresh.oy + 25 + 30, o: "p0" }]);
        hitAt();
        fleet.step(fresh, 50);
        expect(fresh.hp[j]).toBe(1);
        expect(fleet.view(fresh).d[0]! & (1 << j)).toBeTruthy();
        hitAt();
        fleet.step(fresh, 50);
        expect(fresh.hp[j]).toBe(0);
        expect(fleet.view(fresh).a[0]! & (1 << j)).toBe(0);
    });

    test("formation marches, steps down at edges and speeds up as it thins", () => {
        const s = fleet.init(7, testPlayers(2), false);
        toPlay(s);
        quiet(s);
        const oy = s.oy;
        const ox = s.ox;
        fleet.step(s, 50);
        expect(s.ox).not.toBe(ox);
        let guard = 0;
        while (s.oy === oy && guard++ < 2000) {
            quiet(s);
            s.ps.forEach((p) => (p.fireT = 1e9));
            fleet.step(s, 50);
        }
        expect(s.oy).toBe(oy + 20);
        // speed rises as aliens die
        const d0 = Math.abs(s.ox - (fleet.step(s, 50), s.ox));
        s.ps.forEach((p) => (p.fireT = 1e9));
        for (let i = 1; i < s.hp.length; i++) s.hp[i] = 0;
        const a = s.ox;
        fleet.step(s, 50);
        expect(Math.abs(s.ox - a)).toBeGreaterThan(d0 * 3);
    });

    test("a bomb knocks a cannon out for 3 s, costs points and a life; 0 lives = out; all out ends the round", () => {
        const s = fleet.init(9, testPlayers(2), false);
        toPlay(s);
        quiet(s);
        const p = P(s, "p0");
        p.pts = 500;
        const bombAt = () => {
            s.shots = [];
            p.fireT = 1e9;
            s.bombs = [p.x, 900];
            fleet.step(s, 50);
        };
        bombAt();
        expect(p.out).toBeGreaterThan(2900);
        expect(p.lives).toBe(2);
        expect(p.pts).toBe(440);
        expect(fleet.view(s).P[0]![1]).toBe(1);
        // knocked out: no moving, no shots, not hit again
        const x = p.x;
        fleet.input(s, "p0", { k: "stick", a: 0, m: 1 });
        s.shots = [];
        s.bombs = [p.x, 900];
        run(s, 1000);
        expect(p.x).toBe(x);
        expect(s.shots.filter((q) => q.o === "p0").length).toBe(0);
        expect(p.lives).toBe(2);
        run(s, 2100);
        expect(p.out).toBe(0);
        expect(p.inv).toBeGreaterThan(0);
        run(s, 1300);
        bombAt();
        run(s, 3100 + 1300);
        bombAt();
        expect(p.lives).toBe(0);
        expect(p.dead).toBe(true);
        expect(fleet.alive(s, "p0")).toBe(false);
        expect(fleet.alive(s, "p1")).toBe(true);
        expect(fleet.alive(s, "nobody")).toBe(false);
        expect(fleet.over(s)).toBe(false);
        const q = P(s, "p1");
        for (let k = 0; k < 3; k++) {
            q.inv = 0;
            q.out = 0;
            s.bombs = [q.x, 900];
            fleet.step(s, 50);
        }
        expect(q.dead).toBe(true);
        expect(fleet.over(s)).toBe(true);
        expect(fleet.view(s).end).toBe(2);
        expect(fleet.scores(s).p0).toBeGreaterThanOrEqual(0);
    });

    test("shield bubble blocks bombs and has a long cooldown; flick up works too", () => {
        const s = fleet.init(9, testPlayers(2), false);
        toPlay(s);
        quiet(s);
        const p = P(s, "p0");
        fleet.input(s, "p0", { k: "act2" });
        expect(p.bub).toBeGreaterThan(0);
        s.bombs = [p.x, 880];
        fleet.step(s, 50);
        expect(s.bombs.length).toBe(0);
        expect(p.out).toBe(0);
        const calm = (ms: number) => {
            for (let t = 0; t < ms; t += 50) {
                quiet(s);
                fleet.step(s, 50);
            }
        };
        calm(2500);
        fleet.input(s, "p0", { k: "act2" });
        expect(p.bub).toBe(0); // cooling down
        calm(10000);
        fleet.input(s, "p0", { k: "flick", d: "up" });
        expect(p.bub).toBeGreaterThan(0);
        const q = P(s, "p1");
        fleet.input(s, "p1", { k: "flick", d: "down" });
        expect(q.bub).toBe(0);
    });

    test("shields erode under bombs", () => {
        const s = fleet.init(9, testPlayers(1), false);
        toPlay(s);
        quiet(s);
        P(s, "p0").x = 950;
        const sx = Math.round((0.5 * 1000) / 4 - 56);
        const m0 = s.shields[0]!;
        s.bombs = [sx + 30, 770];
        run(s, 200);
        expect(s.shields[0]).not.toBe(m0);
        expect(s.bombs.length).toBe(0);
    });

    test("divers leave the formation and dive at the cannons", () => {
        const s = fleet.init(9, testPlayers(4), false);
        s.hp = s.hp.map(() => 0);
        let waves = 0;
        while (s.wave < 3 && waves++ < 5) {
            toPlay(s);
            s.hp = s.hp.map(() => 0);
            fleet.step(s, 50);
        }
        expect(s.wave).toBe(3);
        expect(s.rt[0]).toBe(3);
        toPlay(s);
        let saw = false;
        for (let i = 0; i < 20 * 20 && !saw; i++) {
            fleet.step(s, 50);
            if (s.divers.length) saw = true;
        }
        expect(saw).toBe(true);
        const d = s.divers[0]!;
        expect(s.diving[d.slot]).toBe(true);
        expect(fleet.view(s).v.length).toBeGreaterThanOrEqual(3);
    });

    test("wave clear bonus goes to everyone alive", () => {
        const s = fleet.init(2, testPlayers(3), false);
        toPlay(s);
        P(s, "p2").dead = true;
        s.hp = s.hp.map(() => 0);
        fleet.step(s, 50);
        expect(s.wave).toBe(2);
        expect(s.cleared).toBe(1);
        expect(P(s, "p0").pts).toBe(100);
        expect(P(s, "p1").pts).toBe(100);
        expect(P(s, "p2").pts).toBe(0);
        expect(s.oy).toBeGreaterThan(fleet.init(2, testPlayers(3), false).oy);
    });

    test("aliens reaching the bottom end the round; in practice the wave restarts", () => {
        const s = fleet.init(4, testPlayers(2), false);
        toPlay(s);
        s.oy = 900 - s.rows * 50;
        fleet.step(s, 50);
        expect(fleet.over(s)).toBe(true);
        expect(fleet.view(s).end).toBe(1);
        const d = fleet.init(4, testPlayers(2), true);
        toPlay(d);
        const oy0 = fleet.init(4, testPlayers(2), true).oy;
        d.oy = 900 - d.rows * 50;
        fleet.step(d, 50);
        expect(fleet.over(d)).toBe(false);
        expect(d.oy).toBe(oy0);
        expect(d.ph).toBe(0);
    });

    test("practice: hits respawn, no lives lost, never over; join and leave", () => {
        const s = fleet.init(4, testPlayers(2), true);
        toPlay(s);
        for (let k = 0; k < 6; k++) {
            const p = P(s, "p0");
            p.inv = 0;
            p.out = 0;
            p.bub = 0;
            s.bombs = [p.x, 900];
            fleet.step(s, 50);
            expect(p.out).toBeGreaterThan(0);
        }
        expect(P(s, "p0").lives).toBe(3);
        expect(P(s, "p0").dead).toBe(false);
        run(s, 3100);
        expect(P(s, "p0").out).toBe(0);
        // idle for a long time: never over
        for (let i = 0; i < 20 * 200; i++) {
            fleet.step(s, 50);
            expect(fleet.over(s)).toBe(false);
        }
        const ver = fleet.view(s).static!.ver;
        fleet.join(s, testPlayer("j1", 7));
        expect(fleet.view(s).static!.ver).toBeGreaterThan(ver);
        expect(s.ps.length).toBe(3);
        const j = P(s, "j1");
        expect(j.x).toBeGreaterThan(28);
        expect(j.x).toBeLessThan(972);
        // rejoin keeps state
        j.pts = 77;
        fleet.join(s, testPlayer("j1", 8));
        expect(s.ps.length).toBe(3);
        expect(P(s, "j1").pts).toBe(77);
        expect((fleet.view(s).static!.data as any).n.find((e: any) => e[0] === "j1")[1][0]).toBe(testPlayer("j1", 8).av.bg);
        fleet.leave(s, "j1");
        fleet.leave(s, "nobody");
        expect(s.ps.some((p) => p.id === "j1")).toBe(false);
        run(s, 1000);
    });

    test("bots survive and clear waves in a scored round", () => {
        for (const n of [2, 30]) {
            const s = fleet.init(77, testPlayers(n), false);
            let i = 0;
            while (!fleet.over(s) && i < 150 * 20) {
                if (i % 3 === 0) bot(s);
                fleet.step(s, 50);
                i++;
            }
            console.log(`fleet ${n} bots: wave ${s.wave}, cleared ${s.cleared}, alive ${s.ps.filter((p) => !p.dead).length}, over ${fleet.over(s)}`);
            expect(s.cleared).toBeGreaterThanOrEqual(3);
            const sc = fleet.scores(s);
            for (const p of s.ps) expect(sc[p.id]).toBe(Math.max(0, Math.round(p.pts)));
        }
    });

    test("patch(prev, diff(prev, next)) rebuilds next exactly", () => {
        const s = fleet.init(13, testPlayers(12), true);
        let prev: FleetView | null = null;
        for (let i = 0; i < 20 * 60; i++) {
            if (i % 4 === 0) bot(s);
            if (i === 300) fleet.join(s, testPlayer("x1", 3));
            if (i === 600) fleet.leave(s, "p4");
            fleet.step(s, 50);
            const { static: _st, ...next } = fleet.view(s);
            if (prev) {
                const d = fleet.diff!(prev, next as FleetView);
                if (d !== null) {
                    expect(fleet.patch!(JSON.parse(JSON.stringify(prev)), JSON.parse(JSON.stringify(d)))).toEqual(next as FleetView);
                }
            }
            prev = JSON.parse(JSON.stringify(next));
        }
    });

    test("fuzz: 30+ players, joins and leaves, random input; bounded, finite, fast; renders", () => {
        const rng = (() => {
            let x = 12345;
            return () => ((x = (x * 1103515245 + 12345) >>> 0) / 4294967296);
        })();
        const ctx = stubCtx();
        for (const demo of [true, false]) {
            const s = fleet.init(99, testPlayers(32), demo);
            let next = 100;
            let maxLen = 0;
            let maxDiff = 0;
            let prev: any = null;
            const views: FleetView[] = [];
            const t0 = performance.now();
            for (let i = 0; i < 6000; i++) {
                for (let k = 0; k < 4; k++) {
                    const p = s.ps[Math.floor(rng() * s.ps.length)];
                    if (!p) break;
                    const r = rng();
                    const ev: Input =
                        r < 0.4
                            ? { k: "stick", a: rng() * 7 - 3.5, m: rng() }
                            : r < 0.6
                              ? { k: "act" }
                              : r < 0.7
                                ? { k: "act2" }
                                : r < 0.8
                                  ? { k: "flick", d: (["up", "down", "left", "right"] as const)[Math.floor(rng() * 4)]! }
                                  : r < 0.9
                                    ? { k: "tap", x: rng() * 1000, y: rng() * 1000 }
                                    : { k: "dir", d: "up", src: "key" };
                    fleet.input(s, p.id, ev);
                }
                if (demo && i % 300 === 0) fleet.join(s, testPlayer(`n${next++}`, next));
                if (demo && i % 450 === 0 && s.ps.length > 1) fleet.leave(s, s.ps[Math.floor(rng() * s.ps.length)]!.id);
                fleet.step(s, 50);
                fleet.fx(s);
                const v = fleet.view(s);
                const { static: _st, ...rest } = v;
                const js = JSON.stringify(rest);
                expect(js.includes("null")).toBe(false);
                maxLen = Math.max(maxLen, js.length);
                if (prev) maxDiff = Math.max(maxDiff, JSON.stringify(fleet.diff!(prev, rest as FleetView)).length);
                prev = rest;
                for (const p of s.ps) expect(Number.isFinite(p.x) && Number.isFinite(p.pts)).toBe(true);
                expect(Number.isFinite(s.ox) && Number.isFinite(s.oy)).toBe(true);
                if (i % 500 === 0) views.push(full(v));
            }
            const ms = performance.now() - t0;
            console.log(`fleet fuzz demo=${demo}: 6000 ticks ${ms.toFixed(0)}ms, view max ${maxLen} B, diff max ${maxDiff} B, wave ${s.wave}`);
            expect(maxLen).toBeLessThan(5000);
            expect(ms).toBeLessThan(3000);
            for (const v of views) {
                fleet.render(ctx, v, { t: 500, me: "p3", tile: false });
                renderAllWays(fleet, v, "p3");
                renderAllWays(fleet, v, "unknown-id");
            }
        }
    });

    test("render preview and odd views without throwing", () => {
        const pv = fleet.preview();
        expect(JSON.stringify(pv).length).toBeLessThan(3000);
        renderAllWays(fleet, pv, "p0");
        renderAllWays(fleet, pv, "p5");
        renderAllWays(fleet, pv, "zzz");
        const s = fleet.init(1, testPlayers(30), false);
        renderAllWays(fleet, full(fleet.view(s)), "p2");
        const ctx = stubCtx();
        fleet.render(ctx, {} as any, { t: 0, me: null, tile: false });
        fleet.render(ctx, { ...pv, a: [1e9], R: [99], P: [[NaN, 7]], staticData: undefined } as any, { t: NaN, me: "p0", tile: true });
    });

    test("track compiles, 15-40 s, channel limits", () => {
        const c = compileTrack(track);
        const sec = trackSeconds(c);
        expect(sec).toBeGreaterThanOrEqual(15);
        expect(sec).toBeLessThanOrEqual(40);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
    });
});
