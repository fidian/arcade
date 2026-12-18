import { describe, expect, test } from "bun:test";
import { blob, radius } from "../shared/games/blob/index";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);

function run(s: ReturnType<typeof blob.init>, ticks: number) {
    for (let i = 0; i < ticks; i++) blob.step(s, 50);
}

function split(v: ReturnType<typeof blob.view>) {
    const { static: st, ...rest } = v;
    return { rest, st: st!, merged: { ...rest, staticData: st!.data } };
}

describe("blob arena", () => {
    test("init is deterministic for a seed", () => {
        const a = blob.init(123, players(5), false);
        const b = blob.init(123, players(5), false);
        run(a, 40);
        run(b, 40);
        expect(JSON.stringify(blob.view(a))).toBe(JSON.stringify(blob.view(b)));
        const c = blob.init(124, players(5), false);
        expect(JSON.stringify(blob.view(c).static)).not.toBe(JSON.stringify(blob.view(a).static));
    });

    test("stick steers, dir steers, release keeps heading", () => {
        const s = blob.init(1, players(1), false);
        const b = s.blobs[0]!;
        b.x = b.y = s.w / 2;
        blob.input(s, "p0", { k: "stick", a: 0, m: 1 });
        run(s, 20);
        expect(b.x).toBeGreaterThan(s.w / 2 + 100);
        blob.input(s, "p0", { k: "stick", a: 0, m: 0 });
        const x1 = b.x;
        run(s, 10);
        expect(b.x).toBeGreaterThan(x1 + 50);
        blob.input(s, "p0", { k: "dir", d: "down", src: "key" });
        const y1 = b.y;
        run(s, 20);
        expect(b.y).toBeGreaterThan(y1 + 100);
    });

    test("swipe dirs are ignored while the joystick is held", () => {
        const s = blob.init(1, players(1), false);
        blob.input(s, "p0", { k: "stick", a: Math.PI / 4, m: 1 });
        blob.input(s, "p0", { k: "dir", d: "right", src: "swipe" });
        expect(s.blobs[0]!.heading).toBeCloseTo(Math.PI / 4);
    });

    test("big blobs are slower", () => {
        const s = blob.init(1, players(2), false);
        const [a, b] = s.blobs;
        a!.m = 20;
        b!.m = 600;
        a!.x = b!.x = 500;
        a!.y = 500;
        b!.y = 2000;
        blob.input(s, "p0", { k: "stick", a: 0, m: 1 });
        blob.input(s, "p1", { k: "stick", a: 0, m: 1 });
        run(s, 20);
        expect(a!.x - 500).toBeGreaterThan((b!.x - 500) * 1.5);
    });

    test("eating pellets grows, eaten pellets respawn and the static data updates", () => {
        const s = blob.init(9, players(1), false);
        const b = s.blobs[0]!;
        const ver = blob.view(s).static!.ver;
        b.x = s.px[0]! - 5;
        b.y = s.py[0]!;
        const m = b.m;
        blob.step(s, 50);
        expect(b.m).toBeGreaterThan(m);
        expect(Math.hypot(s.px[0]! - b.x, s.py[0]! - b.y)).toBeGreaterThan(1);
        run(s, 12);
        expect(blob.view(s).static!.ver).toBeGreaterThan(ver);
    });

    test("bigger blob eats a smaller one; scored round eliminates; over() with 2 players", () => {
        const s = blob.init(3, players(2), false);
        const [a, b] = s.blobs;
        a!.protect = b!.protect = 0;
        a!.m = 100;
        b!.m = 40;
        a!.x = b!.x = 1000;
        a!.y = b!.y = 1000;
        b!.x += 10;
        blob.input(s, "p0", { k: "stick", a: 0, m: 0.3 });
        blob.step(s, 50);
        expect(b!.alive).toBe(false);
        expect(blob.alive(s, "p1")).toBe(false);
        expect(blob.alive(s, "p0")).toBe(true);
        expect(a!.kills).toBe(1);
        expect(a!.m).toBeGreaterThan(139);
        expect(blob.over(s)).toBe(true);
        const sc = blob.scores(s);
        expect(sc.p0!).toBeGreaterThan(sc.p1!);
    });

    test("equal-ish blobs (< 1.2x) can't eat each other; spawn protection works", () => {
        const s = blob.init(3, players(2), false);
        const [a, b] = s.blobs;
        a!.protect = 0;
        a!.m = 110;
        b!.m = 100;
        a!.x = b!.x = a!.y = b!.y = 1000;
        b!.protect = 0;
        blob.step(s, 50);
        expect(b!.alive && a!.alive).toBe(true);
        a!.m = 300;
        b!.protect = 1000;
        blob.step(s, 50);
        expect(b!.alive).toBe(true);
    });

    test("urchins pop big blobs", () => {
        const s = blob.init(3, players(1), false);
        const b = s.blobs[0]!;
        b.m = 400;
        b.x = s.urchins[0]!;
        b.y = s.urchins[1]!;
        blob.step(s, 50);
        expect(b.m).toBeLessThan(250);
        expect(b.alive).toBe(true);
    });

    test("1 player: not over until out; 0 alive => over", () => {
        const s = blob.init(3, players(1), false);
        run(s, 100);
        expect(blob.over(s)).toBe(false);
        blob.leave(s, "p0");
        expect(blob.over(s)).toBe(true);
    });

    test("demo: eaten players respawn after ~1.5s and over() stays false", () => {
        const s = blob.init(3, players(2), true);
        const [a, b] = s.blobs;
        a!.protect = b!.protect = 0;
        a!.m = 100;
        b!.m = 20;
        a!.x = b!.x = a!.y = b!.y = 1000;
        blob.step(s, 50);
        expect(b!.alive).toBe(false);
        expect(blob.over(s)).toBe(false);
        expect(blob.alive(s, "p1")).toBe(true);
        run(s, 29);
        expect(b!.alive).toBe(false);
        run(s, 2);
        expect(b!.alive).toBe(true);
        expect(b!.m).toBe(20);
    });

    test("join and leave during practice", () => {
        const s = blob.init(3, players(1), true);
        const ver = blob.view(s).static!.ver;
        const x = testPlayer("x", 5);
        blob.join(s, x);
        expect(s.blobs.length).toBe(2);
        expect(blob.view(s).static!.data.p[1]).toEqual(["x", [x.av.bg, x.av.fg, x.av.pat]]);
        expect(blob.view(s).static!.ver).toBeGreaterThan(ver);
        blob.leave(s, "x");
        expect(blob.view(s).b.length).toBe(5);
    });

    test("view with 30 players is compact; static is moderate; step is fast", () => {
        const s = blob.init(77, players(30), false);
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) {
            if (i % 10 === 0) for (let p = 0; p < 30; p++) blob.input(s, `p${p}`, { k: "stick", a: (i + p * 37) / 40, m: 1 });
            blob.step(s, 50);
            blob.fx(s);
        }
        const ms = performance.now() - t0;
        const { rest, st } = split(blob.view(s));
        const dyn = JSON.stringify(rest).length;
        const sta = JSON.stringify(st).length;
        console.log(`blob: dynamic ${dyn} chars, static ${sta} chars, 2000 ticks ${ms.toFixed(0)}ms`);
        expect(dyn).toBeLessThan(6000);
        expect(sta).toBeLessThan(12000);
        expect(ms).toBeLessThan(1000);
    });

    test("renders preview and stepped views (tile and full, me alive / out / null)", () => {
        const s = blob.init(5, players(30), false);
        for (let i = 0; i < 60; i++) {
            blob.step(s, 50);
            if (i % 20 === 0) {
                const { merged } = split(blob.view(s));
                for (const tile of [false, true]) for (const me of ["p0", null, "nobody"]) blob.render(stubCtx(), merged, { t: i * 50, me, tile });
            }
        }
        s.blobs[0]!.alive = false;
        blob.render(stubCtx(), split(blob.view(s)).merged, { t: 0, me: "p0", tile: false });
        blob.render(stubCtx(), blob.preview(), { t: 0, me: null, tile: false });
        blob.render(stubCtx(), blob.preview(), { t: 0, me: "a", tile: true });
        blob.render(stubCtx(), { b: [], k: [], d: 0 }, { t: 0, me: null, tile: false });
        renderAllWays(blob, blob.preview(), "a");
        renderAllWays(blob, split(blob.view(s)).merged, "p1");
        renderAllWays(blob, split(blob.view(s)).merged, "p0");
        expect(radius(20)).toBeGreaterThan(20);
    });
});
