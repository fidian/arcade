import { describe, expect, test } from "bun:test";
import { runner, type RunnerState } from "../shared/games/runner/index";
import { stubCtx } from "./stubCanvas";

const LOW = 1;
const HIGH = 2;
const POD = 3;
const RAMP_POD = 4;

function run(s: RunnerState, ms: number) {
    for (let t = 0; t < ms && !runner.over(s); t += 16) runner.step(s, 16);
}

/** Clear the road and put a single obstacle ahead of the player. */
function only(s: RunnerState, t: number, lane: number, ahead: number, len = 0.5) {
    s.obs = [{ t, l: lane, z0: s.dist + ahead, z1: s.dist + ahead + len }];
    s.coins = [];
    s.pows = [];
    s.genZ = s.dist + 1e6; // stop generating
}

describe("lane runner", () => {
    test("same seed gives the same course", () => {
        const a = runner.init(42);
        const b = runner.init(42);
        run(a, 5000);
        run(b, 5000);
        expect(runner.view(a)).toEqual(runner.view(b));
        const c = runner.init(43);
        expect(JSON.stringify(c.obs)).not.toBe(JSON.stringify(runner.init(42).obs));
    });

    test("every generated row leaves a way through", () => {
        for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
            const s = runner.init(seed);
            const all = new Map<string, RunnerState["obs"][number]>();
            while (s.genZ < 6000) {
                s.dist = s.genZ - 100; // teleport ahead: generation catches up
                s.y = 50; // stay clear of everything
                s.onGround = false;
                s.vy = 0;
                s.crash = -1;
                runner.step(s, 16);
                for (const o of s.obs) all.set(JSON.stringify(o), o);
            }
            const obs = [...all.values()];
            expect(obs.length).toBeGreaterThan(100);
            for (const o of obs) {
                // lanes hard-blocked (pods without ramps) at this obstacle's z
                const blocked = new Set(obs.filter((p) => p.t === POD && p.z0 <= o.z0 + 0.5 && p.z1 >= o.z0).map((p) => p.l));
                expect(blocked.size).toBeLessThan(3);
                // bars never overlap pods in the same lane
                if (o.t === LOW || o.t === HIGH) {
                    const clash = obs.some((p) => p.l === o.l && (p.t === POD || p.t === RAMP_POD) && p.z0 - 7 <= o.z1 && p.z1 >= o.z0);
                    expect(clash).toBe(false);
                }
            }
            expect(obs.some((o) => o.t === RAMP_POD)).toBe(true);
            expect(obs.some((o) => o.t === HIGH)).toBe(true);
        }
    });

    test("swipes / keys change lanes smoothly; one swipe stroke = one lane", () => {
        const s = runner.init(1);
        only(s, LOW, 0, 500);
        runner.input(s, { k: "dir", d: "left", src: "key" });
        expect(s.lane).toBe(0);
        runner.step(s, 30);
        expect(s.lx).toBeGreaterThan(0);
        expect(s.lx).toBeLessThan(1);
        run(s, 300);
        expect(s.lx).toBe(0);
        // a long drag sends several dir events in a row: only one lane
        runner.input(s, { k: "dir", d: "right", src: "swipe" });
        runner.step(s, 30);
        runner.input(s, { k: "dir", d: "right", src: "swipe" });
        runner.step(s, 30);
        runner.input(s, { k: "dir", d: "right", src: "swipe" });
        expect(s.lane).toBe(1);
        // a separate swipe later moves again
        run(s, 400);
        runner.input(s, { k: "dir", d: "right", src: "swipe" });
        expect(s.lane).toBe(2);
        // can't leave the road
        runner.input(s, { k: "dir", d: "right", src: "key" });
        expect(s.lane).toBe(2);
    });

    test("tap / up jumps over a hurdle; standing still crashes", () => {
        const s = runner.init(2);
        only(s, LOW, 1, 4);
        runner.input(s, { k: "tap", x: 500, y: 500 });
        runner.input(s, { k: "act" });
        expect(s.vy).toBeGreaterThan(0);
        run(s, 1500);
        expect(s.crash).toBe(-1);

        const t = runner.init(2);
        only(t, LOW, 1, 6);
        run(t, 1000);
        expect(t.crash).toBeGreaterThanOrEqual(0);
        run(t, 2000);
        expect(runner.over(t)).toBe(true);
    });

    test("down rolls under a high gate; jumping into it crashes", () => {
        const s = runner.init(3);
        only(s, HIGH, 1, 4);
        runner.input(s, { k: "dir", d: "down", src: "swipe" });
        expect(s.roll).toBeGreaterThan(0);
        run(s, 1000);
        expect(s.crash).toBe(-1);

        const t = runner.init(3);
        only(t, HIGH, 1, 4);
        runner.input(t, { k: "dir", d: "up", src: "key" });
        run(t, 1000);
        expect(t.crash).toBeGreaterThanOrEqual(0);
    });

    test("rolling also passes a hurdle; down mid-air drops fast", () => {
        const s = runner.init(4);
        only(s, LOW, 1, 3);
        runner.input(s, { k: "dir", d: "down", src: "key" });
        run(s, 800);
        expect(s.crash).toBe(-1);

        const t = runner.init(4);
        only(t, LOW, 1, 500);
        runner.input(t, { k: "act" });
        run(t, 100);
        expect(t.y).toBeGreaterThan(0.5);
        runner.input(t, { k: "dir", d: "down", src: "key" });
        expect(t.vy).toBeLessThan(-20);
        run(t, 150);
        expect(t.y).toBe(0);
        expect(t.roll).toBeGreaterThan(0);
    });

    test("running into a pod crashes; changing lanes avoids it; ramps carry you over", () => {
        const s = runner.init(5);
        only(s, POD, 1, 10, 15);
        run(s, 1500);
        expect(s.crash).toBeGreaterThanOrEqual(0);

        const t = runner.init(5);
        only(t, POD, 1, 10, 15);
        runner.input(t, { k: "dir", d: "right", src: "key" });
        run(t, 2500);
        expect(t.crash).toBe(-1);

        const u = runner.init(5);
        only(u, RAMP_POD, 1, 15, 15);
        let maxY = 0;
        for (let i = 0; i < 150; i++) {
            runner.step(u, 16);
            maxY = Math.max(maxY, u.y);
        }
        expect(u.crash).toBe(-1);
        expect(maxY).toBeGreaterThan(2);
        run(u, 1500);
        expect(u.y).toBe(0); // back down after the pod ends
    });

    test("steering into a pod beside you bounces back instead of entering it", () => {
        const s = runner.init(6);
        s.obs = [{ t: POD, l: 2, z0: s.dist - 5, z1: s.dist + 40 }];
        s.genZ = 1e9;
        runner.input(s, { k: "dir", d: "right", src: "key" });
        expect(s.lane).toBe(1);
        expect(runner.fx(s).some((f) => f.s === "bump")).toBe(true);
        run(s, 300);
        expect(s.crash).toBe(-1);
    });

    test("coins add 10 each, power-ups work, score = distance + coins x 10", () => {
        const s = runner.init(7);
        only(s, LOW, 0, 500);
        s.coins = [1, 2, 3].map((i) => ({ l: 1, z: s.dist + i * 3, y: 0.6, pull: false }));
        const d0 = s.dist;
        run(s, 1000);
        expect(s.coinCount).toBe(3);
        expect(runner.score(s)).toBe(Math.floor(s.dist - d0 + 30));

        // magnet pulls coins from other lanes
        s.coins = [{ l: 0, z: s.dist + 8, y: 0.6, pull: false }];
        s.pows = [{ t: 1, l: 1, z: s.dist + 2 }];
        run(s, 600);
        expect(s.magnet).toBeGreaterThan(0);
        expect(s.coinCount).toBe(4);

        // 2x doubles everything
        s.pows = [{ t: 2, l: 1, z: s.dist + 2 }];
        run(s, 300);
        expect(s.double).toBeGreaterThan(0);
        const p0 = s.pts;
        const dd = s.dist;
        s.coins = [{ l: 1, z: s.dist + 3, y: 0.6, pull: false }];
        run(s, 500);
        expect(Math.round(s.pts - p0 - (s.dist - dd) * 2)).toBe(20);
    });

    test("speed ramps up with distance", () => {
        const s = runner.init(8);
        const v0 = s.speed;
        s.dist = 1500;
        s.genZ = 1e9;
        s.obs = [];
        runner.step(s, 16);
        expect(s.speed).toBeGreaterThan(v0 + 5);
    });

    test("view is compact, JSON-safe, and renders preview + stepped views in both modes", () => {
        const s = runner.init(9);
        const ctx = stubCtx();
        const dirs = ["left", "right", "up", "down"] as const;
        for (let f = 0; f < 1200 && !runner.over(s); f++) {
            if (f % 25 === 0) runner.input(s, { k: "dir", d: dirs[(f / 25) % 4]!, src: "swipe" });
            runner.step(s, 16);
            if (f % 50 === 0) {
                const v = runner.view(s);
                const json = JSON.stringify(v);
                expect(json.length).toBeLessThan(2000);
                expect(JSON.parse(json)).toEqual(v);
                runner.render(ctx, v, { t: f * 16, me: null, tile: false });
                runner.render(ctx, v, { t: f * 16, me: null, tile: true });
            }
        }
        const p = runner.preview();
        runner.render(ctx, p, { t: 0, me: null, tile: false });
        runner.render(ctx, p, { t: 0, me: null, tile: true });
        for (const cr of [0, 200, 900]) runner.render(ctx, { ...p, cr, r: 300 }, { t: 5, me: null, tile: false });
        runner.render(ctx, { ...p, cr: 1300, ov: true, mg: 500 }, { t: 5, me: null, tile: false });
    });

    test("renders with and without the player's badge", () => {
        const ctx = stubCtx();
        const s = runner.init(5);
        const p = runner.preview();
        const views = [p, { ...p, r: 300 }, { ...p, cr: 200 }, { ...p, cr: 1300, ov: true }];
        for (let f = 0; f < 200; f++) {
            if (f === 50) runner.input(s, { k: "dir", d: "up", src: "key" });
            runner.step(s, 16);
            if (f % 40 === 0) views.push(runner.view(s));
        }
        for (const av of [undefined, { bg: 3, fg: 10, pat: 2 }, { bg: 11, fg: 0, pat: 0 }])
            for (const tile of [false, true]) for (const v of views) runner.render(ctx, v, { t: 100, me: null, tile, av });
    });
});
