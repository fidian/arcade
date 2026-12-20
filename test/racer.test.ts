import { describe, expect, test } from "bun:test";
import { racer, racerDiff, racerPatch, LAPS, IT_BOOST, IT_OIL, IT_STAR, IT_SHIELD, type RacerState, type RacerView } from "../shared/games/racer/index";
import { geo, locate, TRACKS } from "../shared/games/racer/tracks";
import { track } from "../shared/games/racer/music";
import { compileTrack, trackSeconds } from "../shared/music";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);
const K = (s: RacerState, id: string) => s.ks.find((k) => k.id === id)!;

function run(s: RacerState, ms: number, each?: () => void) {
    for (let t = 0; t < ms; t += 50) {
        each?.();
        racer.step(s, 50);
    }
}
function toRace(s: RacerState) {
    while (s.ph !== 1) racer.step(s, 50);
}
/** Steer every listed kart with the drag stick toward the centre line a bit ahead. */
function bot(s: RacerState, ids?: string[]) {
    const g = geo(s.tr);
    for (const k of s.ks) {
        if (ids && !ids.includes(k.id)) continue;
        const j = (k.loc.i + 9) % g.n;
        racer.input(s, k.id, { k: "stick", a: Math.atan2(g.y[j]! - k.y, g.x[j]! - k.x), m: 1 });
    }
}
function fullView(s: RacerState) {
    const v = racer.view(s);
    const { static: st, ...rest } = v;
    return { ...rest, staticData: st!.data } as RacerView;
}

describe("racer", () => {
    test("tracks are valid closed loops with separated corridors", () => {
        for (let t = 0; t < TRACKS.length; t++) {
            const g = geo(t);
            expect(g.n).toBeGreaterThan(100);
            expect(g.boxes.length).toBeLessThanOrEqual(31);
            // Every point inside the barrier maps back to a nearby stretch of the track.
            const loc = { i: 0, f: 0, lat: 0 };
            for (let i = 0; i < g.n; i += 3) {
                for (const lat of [-g.wall + 1, g.wall - 1, 0]) {
                    const x = g.x[i]! - g.ty[i]! * lat;
                    const y = g.y[i]! + g.tx[i]! * lat;
                    locate(g, x, y, (i + g.n / 2) | 0, loc); // bad hint forces a full search
                    const d = Math.min(Math.abs(loc.i - i), g.n - Math.abs(loc.i - i));
                    expect(d).toBeLessThan(40);
                }
            }
        }
    });

    test("same seed gives the same race; seeds pick different tracks", () => {
        const a = racer.init(42, players(8), false);
        const b = racer.init(42, players(8), false);
        for (const s of [a, b]) {
            toRace(s);
            run(s, 8000, () => {
                bot(s);
                racer.input(s, "p2", { k: "act" });
            });
        }
        expect(a.ks.map((k) => [k.x, k.y, k.lap, k.place])).toEqual(b.ks.map((k) => [k.x, k.y, k.lap, k.place]));
        const trs = new Set<number>();
        for (let seed = 1; seed < 40; seed++) trs.add(racer.init(seed, players(2), false).tr);
        expect(trs.size).toBe(TRACKS.length);
    });

    test("countdown holds karts, then they accelerate on their own", () => {
        const s = racer.init(3, players(2), false);
        const k = K(s, "p0");
        const x0 = k.x;
        const y0 = k.y;
        run(s, 2000);
        expect(s.ph).toBe(0);
        expect([k.x, k.y]).toEqual([x0, y0]);
        toRace(s);
        run(s, 1500);
        expect(Math.hypot(k.vx, k.vy)).toBeGreaterThan(250);
        expect(Math.hypot(k.x - x0, k.y - y0)).toBeGreaterThan(200);
    });

    test("left/right keys turn, down brakes and reverses, key sticks are ignored", () => {
        const s = racer.init(5, players(1), true);
        toRace(s);
        run(s, 600);
        const k = K(s, "p0");
        const h0 = k.h;
        racer.input(s, "p0", { k: "dir", d: "left", src: "key" });
        racer.input(s, "p0", { k: "stick", a: Math.PI, m: 1 });
        expect(k.sm).toBe(0); // the key's stick event doesn't become drag steering
        run(s, 300);
        const turned = Math.atan2(Math.sin(k.h - h0), Math.cos(k.h - h0));
        expect(turned).toBeLessThan(-0.3);
        racer.input(s, "p0", { k: "dirUp", d: "left" });
        racer.input(s, "p0", { k: "dir", d: "down", src: "key" });
        run(s, 1200);
        const vf = k.vx * Math.cos(k.h) + k.vy * Math.sin(k.h);
        expect(vf).toBeLessThan(-50);
        racer.input(s, "p0", { k: "dirUp", d: "down" });
        racer.input(s, "p0", { k: "stick", a: 0, m: 0 });
        run(s, 500);
        expect(k.vx * Math.cos(k.h) + k.vy * Math.sin(k.h)).toBeGreaterThan(50);
    });

    test("drag stick points the kart where you drag", () => {
        const s = racer.init(5, players(1), true);
        toRace(s);
        run(s, 500);
        const k = K(s, "p0");
        const target = k.h + 1.2;
        racer.input(s, "p0", { k: "stick", a: target, m: 1 });
        run(s, 800);
        expect(Math.abs(Math.atan2(Math.sin(k.h - target), Math.cos(k.h - target)))).toBeLessThan(0.2);
    });

    test("barriers keep karts in; grass slows them", () => {
        const s = racer.init(7, players(1), true);
        toRace(s);
        const g = geo(s.tr);
        const k = K(s, "p0");
        // Point straight sideways at full stick for a long time.
        run(s, 6000, () => racer.input(s, "p0", { k: "stick", a: k.h + Math.PI / 2, m: 1 }));
        expect(Math.abs(k.loc.lat)).toBeLessThanOrEqual(g.wall);
        // Grass: drive along the grass strip.
        const i = k.loc.i;
        const lat = g.hw + 30;
        k.x = g.x[i]! - g.ty[i]! * lat;
        k.y = g.y[i]! + g.tx[i]! * lat;
        k.h = Math.atan2(g.ty[i]!, g.tx[i]!);
        k.vx = Math.cos(k.h) * 440;
        k.vy = Math.sin(k.h) * 440;
        k.keys = 4; // hold up: straight ahead
        run(s, 1000);
        expect(k.grass || Math.hypot(k.vx, k.vy) < 300).toBe(true);
        expect(Math.hypot(k.vx, k.vy)).toBeLessThan(330);
    });

    test("cutting across the loop doesn't count; real laps do", () => {
        const s = racer.init(11, players(1), false);
        toRace(s);
        const g = geo(s.tr);
        const k = K(s, "p0");
        // Teleport to just before the start line: the checkpoints were never passed.
        const j = g.n - 5;
        k.x = g.x[j]!;
        k.y = g.y[j]!;
        k.loc.i = j;
        run(s, 1500, () => bot(s));
        expect(k.lap).toBe(0);
        // Drive properly: laps count.
        run(s, 60000, () => bot(s));
        expect(k.lap).toBeGreaterThanOrEqual(2);
    });

    test("items: boost, oil, star and shield behave", () => {
        const s = racer.init(13, players(3), true);
        toRace(s);
        run(s, 1000, () => bot(s));
        const [a, b, c] = ["p0", "p1", "p2"].map((id) => K(s, id));
        // Boost
        a!.item = IT_BOOST;
        racer.input(s, "p0", { k: "act" });
        expect(a!.item).toBe(0);
        expect(a!.boost).toBeGreaterThan(1000);
        // Oil: dropped behind; b runs into it and spins.
        a!.item = IT_OIL;
        racer.input(s, "p0", { k: "act" });
        expect(s.slicks.length).toBe(1);
        const sl = s.slicks[0]!;
        c!.x = a!.x + 400; // keep c clear of the slick
        c!.y = a!.y;
        b!.x = sl.x;
        b!.y = sl.y;
        b!.shield = 0;
        racer.step(s, 50);
        expect(b!.spin).toBeGreaterThan(0);
        expect(s.slicks.length).toBe(0);
        // Star: fired forward, hits c placed ahead.
        run(s, 1500, () => bot(s));
        c!.shield = 0;
        c!.spin = 0;
        c!.x = a!.x + Math.cos(a!.h) * 120;
        c!.y = a!.y + Math.sin(a!.h) * 120;
        c!.loc.i = a!.loc.i;
        a!.item = IT_STAR;
        racer.input(s, "p0", { k: "act" });
        expect(s.shots.length).toBe(1);
        run(s, 300);
        expect(c!.spin).toBeGreaterThan(0);
        expect(s.shots.length).toBe(0);
        // Shield blocks a hit.
        run(s, 1500, () => bot(s));
        b!.item = IT_SHIELD;
        racer.input(s, "p1", { k: "act" });
        expect(b!.shield).toBeGreaterThan(0);
        a!.item = IT_OIL;
        racer.input(s, "p0", { k: "act" });
        const sl2 = s.slicks[s.slicks.length - 1]!;
        b!.spin = 0;
        b!.x = sl2.x;
        b!.y = sl2.y;
        racer.step(s, 50);
        expect(b!.spin).toBe(0);
    });

    test("item boxes: pick up, roll, then hold an item; boxes come back", () => {
        const s = racer.init(17, players(2), true);
        toRace(s);
        const g = geo(s.tr);
        const k = s.ks[0]!;
        k.x = g.boxes[0]!.x;
        k.y = g.boxes[0]!.y;
        k.vx = k.vy = 0;
        locate(g, k.x, k.y, 0, k.loc);
        racer.step(s, 50);
        expect(s.boxes[0]!).toBeGreaterThan(0);
        expect(racer.view(s).b & 1).toBe(0);
        expect(k.roll).toBeGreaterThan(0);
        expect(k.item).toBe(0);
        racer.input(s, "p0", { k: "act" }); // nothing to use yet
        run(s, 1000);
        expect(k.item).toBeGreaterThan(0);
        run(s, 2000);
        expect(s.boxes[0]!).toBe(0);
    });

    test("rubber band odds favour the back of the pack", () => {
        // Directly compare the weights through many rolls at fixed places.
        const s = racer.init(19, players(10), true);
        toRace(s);
        const g = geo(s.tr);
        const tally = (pick: number) => {
            const c = [0, 0, 0, 0, 0];
            for (let i = 0; i < 3000; i++) {
                // Make kart 0 the place we want by moving everyone else ahead or behind.
                const k = s.ks[0]!;
                for (const o of s.ks) if (o !== k) o.lap = pick === 1 ? -5 : 5;
                k.lap = 0;
                k.item = 0;
                k.roll = 0;
                s.boxes.fill(0);
                k.x = g.boxes[0]!.x;
                k.y = g.boxes[0]!.y;
                k.vx = k.vy = 0;
                locate(g, k.x, k.y, 0, k.loc);
                racer.step(s, 1);
                if (k.roll > 0) c[k.rollItem]!++;
            }
            return c;
        };
        const front = tally(1);
        const back = tally(10);
        expect(back[IT_BOOST]! + back[IT_STAR]!).toBeGreaterThan(front[IT_BOOST]! + front[IT_STAR]! + 300);
        expect(front[IT_OIL]! + front[IT_SHIELD]!).toBeGreaterThan(back[IT_OIL]! + back[IT_SHIELD]! + 300);
    });

    test("kart bumping pushes karts apart", () => {
        const s = racer.init(23, players(2), true);
        toRace(s);
        const [a, b] = [K(s, "p0"), K(s, "p1")];
        b.x = a.x + 10;
        b.y = a.y;
        b.loc.i = a.loc.i;
        racer.step(s, 50);
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(30);
    });

    test("scoring by finishing order; ends when all finish", () => {
        const s = racer.init(29, players(3), false);
        toRace(s);
        // Let them race with the bot until someone finishes.
        let guard = 0;
        while (!racer.over(s) && guard++ < 4000) {
            bot(s);
            racer.step(s, 50);
        }
        expect(racer.over(s)).toBe(true);
        expect(s.ks.every((k) => k.fin >= 0 || s.raceT - s.firstFin >= 25000)).toBe(true);
        const sc = racer.scores(s);
        const byFin = s.ks.filter((k) => k.fin >= 0).sort((a, b) => a.fin - b.fin);
        for (let i = 1; i < byFin.length; i++) expect(sc[byFin[i - 1]!.id]!).toBeGreaterThan(sc[byFin[i]!.id]!);
        expect(byFin[0]!.lap).toBe(LAPS);
        for (const k of s.ks) expect(racer.alive(s, k.id)).toBe(true);
    });

    test("round ends 25 s after the first finisher; unfinished ranked by progress", () => {
        const s = racer.init(31, players(3), false);
        toRace(s);
        const [a, b, c] = [K(s, "p0"), K(s, "p1"), K(s, "p2")];
        // Only a drives; b and c are parked with b further along.
        let guard = 0;
        b.lap = 1;
        while (a.fin < 0 && guard++ < 6000) {
            bot(s, ["p0"]);
            racer.input(s, "p1", { k: "dir", d: "down", src: "key" });
            racer.input(s, "p2", { k: "dir", d: "down", src: "key" });
            racer.step(s, 50);
            b.lap = 1;
            b.vx = b.vy = c.vx = c.vy = 0;
        }
        expect(a.fin).toBe(0);
        expect(racer.over(s)).toBe(false);
        run(s, 24000, () => {
            b.vx = b.vy = c.vx = c.vy = 0;
        });
        expect(racer.over(s)).toBe(false);
        run(s, 1100);
        expect(racer.over(s)).toBe(true);
        const sc = racer.scores(s);
        expect(sc.p0!).toBeGreaterThan(sc.p1!);
        expect(sc.p1!).toBeGreaterThan(sc.p2!);
    });

    test("practice: laps keep counting, never over, join and leave", () => {
        const s = racer.init(37, players(2), true);
        toRace(s);
        run(s, 150000, () => bot(s));
        expect(Math.max(...s.ks.map((k) => k.lap))).toBeGreaterThan(LAPS);
        expect(racer.over(s)).toBe(false);
        expect(s.ks.every((k) => k.fin < 0)).toBe(true);
        expect(racer.view(s).k[0]![8]).toBeGreaterThan(0); // best lap shown
        const ver = racer.view(s).static!.ver;
        const p9 = testPlayer("p9", 6);
        racer.join(s, p9);
        expect(s.ks.length).toBe(3);
        expect(racer.view(s).static!.ver).toBeGreaterThan(ver);
        expect((racer.view(s).static!.data as any).n[2]).toEqual(["p9", [p9.av.bg, p9.av.fg, p9.av.pat]]);
        const k9 = K(s, "p9");
        expect(Math.abs(k9.loc.lat)).toBeLessThan(geo(s.tr).hw);
        // Rejoin keeps the kart.
        racer.join(s, testPlayer("p9", 3));
        expect(s.ks.length).toBe(3);
        racer.leave(s, "p1");
        expect(s.ks.length).toBe(2);
        expect((racer.view(s).static!.data as any).n.length).toBe(2);
        racer.leave(s, "nobody");
        run(s, 3000, () => bot(s));
    });

    test("ignores junk input", () => {
        const s = racer.init(41, players(2), false);
        for (const ev of [
            { k: "stick", a: NaN, m: 1 },
            { k: "stick", a: 1, m: Infinity },
            { k: "tap", x: 5, y: 5 },
            { k: "dir", d: "sideways", src: "key" },
            { k: "dirUp", d: "nope" },
            { k: "flick", d: "up" },
            { k: "act" },
            { k: "act2" },
            { k: "trace", x: 1, y: 2, s: 0 },
        ] as any[]) {
            racer.input(s, "p0", ev);
            racer.input(s, "ghost", ev);
        }
        run(s, 5000);
        const v = JSON.stringify(racer.view(s));
        expect(v.includes("null")).toBe(false);
    });

    test("diff / patch rebuild the view exactly", () => {
        const s = racer.init(43, players(12), true);
        let prev: RacerView | null = null;
        let full = 0;
        let small = 0;
        for (let i = 0; i < 600; i++) {
            bot(s);
            if (i % 40 === 0) for (const k of s.ks) k.item = 1 + (i % 4);
            if (i % 40 === 1) for (const k of s.ks) racer.input(s, k.id, { k: "act" });
            racer.step(s, 50);
            const { static: _st, ...next } = racer.view(s);
            if (prev) {
                const d = racerDiff(prev, next as RacerView);
                expect(d).not.toBeNull();
                const back = racerPatch(JSON.parse(JSON.stringify(prev)), JSON.parse(JSON.stringify(d)));
                expect(back).toEqual(next as RacerView);
                full += JSON.stringify(next).length;
                small += JSON.stringify(d).length;
            }
            prev = next as RacerView;
        }
        console.log(`racer diff: ${small} vs full ${full} chars`);
        expect(small).toBeLessThan(full);
        // Different kart counts -> whole view.
        const { static: _a, ...v2 } = racer.view(racer.init(1, players(3), true));
        expect(racerDiff(prev!, v2 as RacerView)).toBeNull();
    });

    test("fuzz: 36 players, joins and leaves, random input", () => {
        const s = racer.init(77, players(30), true);
        let r = 12345;
        const rnd = () => ((r = (r * 1103515245 + 12345) >>> 0) / 4294967296);
        const views: RacerView[] = [];
        let maxLen = 0;
        let worst = 0;
        let nextId = 100;
        const t0 = performance.now();
        for (let i = 0; i < 8000; i++) {
            for (const k of s.ks) {
                const x = rnd();
                if (x < 0.05) racer.input(s, k.id, { k: "stick", a: rnd() * 7 - 3.5, m: rnd() });
                else if (x < 0.06) racer.input(s, k.id, { k: "act" });
                else if (x < 0.07) racer.input(s, k.id, { k: "dir", d: (["left", "right", "up", "down"] as const)[Math.floor(rnd() * 4)]!, src: "key" });
                else if (x < 0.08) racer.input(s, k.id, { k: "dirUp", d: (["left", "right", "up", "down"] as const)[Math.floor(rnd() * 4)]! });
                else if (x < 0.1) {
                    const g = geo(s.tr);
                    const j = (k.loc.i + 9) % g.n;
                    racer.input(s, k.id, { k: "stick", a: Math.atan2(g.y[j]! - k.y, g.x[j]! - k.x), m: 1 });
                }
                if (rnd() < 0.002) k.item = 1 + Math.floor(rnd() * 4);
            }
            if (rnd() < 0.004 && s.ks.length < 40) racer.join(s, testPlayer(`j${nextId++}`, nextId));
            if (rnd() < 0.003 && s.ks.length > 1) racer.leave(s, s.ks[Math.floor(rnd() * s.ks.length)]!.id);
            const a = performance.now();
            racer.step(s, 50);
            const v = racer.view(s);
            racer.fx(s);
            worst = Math.max(worst, performance.now() - a);
            const { static: _st, ...rest } = v;
            const js = JSON.stringify(rest);
            maxLen = Math.max(maxLen, js.length);
            if (i % 500 === 0) {
                expect(js.includes("null")).toBe(false);
                views.push(fullView(s));
            }
            if (i % 97 === 0) {
                for (const k of s.ks) {
                    expect(Number.isFinite(k.x) && Number.isFinite(k.y) && Number.isFinite(k.h)).toBe(true);
                    expect(Math.abs(k.loc.lat)).toBeLessThanOrEqual(geo(s.tr).wall + 1);
                }
            }
        }
        const ms = performance.now() - t0;
        console.log(`racer fuzz: ${ms.toFixed(0)}ms, worst tick ${worst.toFixed(2)}ms, max view ${maxLen} chars, karts ${s.ks.length}`);
        expect(maxLen).toBeLessThan(3500);
        expect(ms).toBeLessThan(8000);
        const ctx = stubCtx();
        for (const v of views) {
            racer.render(ctx, v, { t: 500, me: v.staticData!.n[0]![0], tile: false });
            racer.render(ctx, v, { t: 500, me: null, tile: false });
            renderAllWays(racer, v, v.staticData!.n[1]?.[0] ?? null);
            renderAllWays(racer, v, "unknown-id");
        }
    });

    test("perf: 40 karts bunched up", () => {
        const s = racer.init(5, players(40), false);
        toRace(s);
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) {
            bot(s);
            racer.step(s, 50);
            racer.view(s);
            racer.fx(s);
        }
        const ms = performance.now() - t0;
        console.log(`racer 40 karts 2000 ticks: ${ms.toFixed(0)}ms`);
        expect(ms).toBeLessThan(2000);
    });

    test("render: preview, countdown, scored and practice views, every way", () => {
        const pv = racer.preview();
        expect(JSON.stringify(pv).length).toBeLessThan(3000);
        renderAllWays(racer, pv, "p1");
        renderAllWays(racer, pv, "nobody");
        const s = racer.init(9, players(6), false);
        renderAllWays(racer, fullView(s), "p0"); // countdown
        toRace(s);
        run(s, 20000, () => bot(s));
        renderAllWays(racer, fullView(s), "p2");
        // A finished kart.
        s.ks[0]!.fin = 0;
        s.ks[0]!.ft = 61234;
        s.firstFin = s.raceT;
        renderAllWays(racer, fullView(s), "p0");
        const d = racer.init(9, players(25), true);
        toRace(d);
        run(d, 5000, () => bot(d));
        renderAllWays(racer, fullView(d), "p3");
        // Junk views don't throw.
        const ctx = stubCtx();
        for (const junk of [{}, { k: [[1, 2]] }, { k: "x", o: [1], e: [0, 1], staticData: { tr: 99, n: 5 } }, { ...pv, staticData: undefined }])
            for (const me of [null, "p0"]) racer.render(ctx, junk as any, { t: 0, me, tile: false });
    });

    test("music track compiles and loops in 15-40 s", () => {
        const c = compileTrack(track);
        const sec = trackSeconds(c);
        expect(sec).toBeGreaterThanOrEqual(15);
        expect(sec).toBeLessThanOrEqual(40);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
    });
});
