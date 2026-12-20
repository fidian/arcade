import { describe, expect, test } from "bun:test";
import {
    COMBO_MIN,
    F,
    FROST_MS,
    GRAV,
    KB_BLADE_MS,
    LIVES,
    MAX_FRUIT,
    NUT_HP,
    addFruit,
    makeWave,
    newState,
    segHit,
    slice,
    waveSpeed,
    type SliceState,
} from "../shared/games/slice/index";
import { track } from "../shared/games/slice/music";
import { compileTrack, trackSeconds } from "../shared/music";
import { Rng } from "../shared/rng";
import type { Dir, Input } from "../shared/types";
import { matches } from "../server/schema";
import { schema } from "../server/schemas/slice";
import { testAv, withFakeDom } from "./badgeStub";
import { stubCtx } from "./stubCanvas";

function checkView(s: SliceState) {
    const v = JSON.parse(JSON.stringify(slice.view(s)));
    if (!matches(schema, v)) throw new Error(`slice view failed schema: ${JSON.stringify(v)}`);
    return v;
}

function run(s: SliceState, ms: number, dt = 16) {
    for (let t = 0; t < ms && !s.over; t += dt) slice.step(s, dt);
}

/** A swipe from (x0,y0) to (x1,y1) in a few trace moves. */
function swipe(s: SliceState, x0: number, y0: number, x1: number, y1: number, steps = 4, release = true) {
    slice.input(s, { k: "trace", x: x0, y: y0, s: 0 });
    for (let i = 1; i <= steps; i++) slice.input(s, { k: "trace", x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, s: 1 });
    if (release) slice.input(s, { k: "trace", x: x1, y: y1, s: 2 });
}

/** A state with no waves pending for a while (the board is ours). */
function quiet(seed = 1): SliceState {
    const s = newState(seed);
    s.gap = -1e9;
    return s;
}

/** Bot: swipe through the lowest non-bomb fruit that is on screen, away from bombs. */
function bot(s: SliceState) {
    const bombs = s.fruit.filter((f) => f.k === F.Bomb);
    const targets = s.fruit.filter((f) => f.k !== F.Bomb && f.y < 950 && f.y > 50 && bombs.every((b) => Math.hypot(b.x - f.x, b.y - f.y) > 140));
    if (!targets.length) return;
    targets.sort((a, b) => b.y - a.y);
    const f = targets[0]!;
    swipe(s, f.x - 70, f.y - 3, f.x + 70, f.y + 3, 2);
}

describe("slice", () => {
    test("segment-circle intersection", () => {
        expect(segHit(0, 0, 100, 0, 50, 10, 12)).toBe(true);
        expect(segHit(0, 0, 100, 0, 50, 20, 12)).toBe(false);
        expect(segHit(0, 0, 100, 0, 130, 0, 20)).toBe(false); // past the end
        expect(segHit(0, 0, 100, 0, 115, 0, 20)).toBe(true); // end inside the circle
        expect(segHit(0, 0, 0, 0, 3, 4, 5)).toBe(true); // degenerate segment
    });

    test("same seed gives the same game; different seeds differ", () => {
        const play = (seed: number) => {
            const s = slice.init(seed);
            const out: string[] = [];
            for (let i = 0; i < 900 && !s.over; i++) {
                if (i % 5 === 0) bot(s);
                slice.step(s, 16);
                if (i % 30 === 0) out.push(JSON.stringify(slice.view(s)));
            }
            return out.join("|");
        };
        expect(play(42)).toBe(play(42));
        expect(play(42)).not.toBe(play(43));
    });

    test("fixed timestep: frame rate does not change the outcome", () => {
        const a = slice.init(9);
        const b = slice.init(9);
        for (let i = 0; i < 300; i++) slice.step(a, 10);
        for (let i = 0; i < 100; i++) slice.step(b, 30);
        expect(a.now).toBeCloseTo(b.now, 6);
        expect(JSON.stringify(slice.view(a))).toBe(JSON.stringify(slice.view(b)));
    });

    test("fruit is thrown up from below in waves and arcs under gravity", () => {
        const s = slice.init(5);
        run(s, 900);
        expect(s.wave).toBe(1);
        expect(s.fruit.length).toBeGreaterThan(0);
        const f = s.fruit[0]!;
        expect(f.vy).toBeLessThan(0);
        let top = f.y;
        for (let i = 0; i < 400 && s.fruit.includes(f); i++) {
            slice.step(s, 10);
            top = Math.min(top, f.y);
        }
        expect(top).toBeGreaterThan(50);
        expect(top).toBeLessThan(500);
        expect(s.fruit.includes(f)).toBe(false); // fell back down
    });

    test("waves get denser and faster", () => {
        const s = newState(77);
        const sizes: number[] = [];
        for (let i = 0; i < 20; i++) {
            makeWave(s);
            sizes.push(s.plan.length);
        }
        expect(sizes[0]).toBe(2);
        expect(sizes[19]).toBeGreaterThan(sizes[0]! * 3);
        expect(waveSpeed(20)).toBeGreaterThan(waveSpeed(1));
        expect(s.speed).toBe(waveSpeed(20));
        // Late waves contain bombs somewhere; wave 1 never does.
        const s2 = newState(3);
        makeWave(s2);
        expect(s2.plan.some((p) => p.k === F.Bomb)).toBe(false);
    });

    test("a swipe through a fruit slices it into two halves and scores", () => {
        const s = quiet();
        addFruit(s, F.Apple, 500, 500, 0, 0, 0);
        swipe(s, 400, 500, 600, 500);
        expect(s.fruit.length).toBe(0);
        expect(s.score).toBe(1);
        expect(s.cuts.length).toBe(1);
        expect(s.cuts[0]!.k).toBe(F.Apple);
        const v = checkView(s);
        expect(v.c.length).toBe(7);
        expect(v.b.length).toBeGreaterThanOrEqual(4);
        // A swipe that misses does nothing.
        addFruit(s, F.Lime, 500, 300, 0, 0, 0);
        swipe(s, 400, 500, 600, 500);
        expect(s.fruit.length).toBe(1);
        // A tap (no movement) doesn't slice.
        slice.input(s, { k: "trace", x: 500, y: 300, s: 0 });
        slice.input(s, { k: "trace", x: 500, y: 300, s: 2 });
        expect(s.fruit.length).toBe(1);
    });

    test("several fruit in one swipe give a combo bonus", () => {
        const s = quiet();
        for (let i = 0; i < 4; i++) addFruit(s, F.Orange, 200 + i * 150, 500, 0, 0, 0);
        swipe(s, 100, 500, 800, 500, 8);
        expect(s.fruit.length).toBe(0);
        expect(s.score).toBe(4 + 4);
        expect(s.pop?.n).toBe(4);
        expect(slice.fx(s).map((f) => f.s)).toContain("combo");
        // Two fruit: no bonus.
        const t = quiet();
        addFruit(t, F.Orange, 300, 500, 0, 0, 0);
        addFruit(t, F.Orange, 500, 500, 0, 0, 0);
        swipe(t, 200, 500, 600, 500);
        expect(t.score).toBe(2);
        expect(COMBO_MIN).toBe(3);
    });

    test("letting a fruit fall costs a life; bombs falling are fine; 0 lives is game over", () => {
        const s = quiet();
        addFruit(s, F.Bomb, 500, 900, 0, 100);
        run(s, 1000);
        expect(s.lives).toBe(LIVES);
        for (let i = 0; i < LIVES; i++) {
            expect(slice.over(s)).toBe(false);
            addFruit(s, F.Plum, 300, 900, 0, 100);
            run(s, 1000);
            expect(s.lives).toBe(LIVES - 1 - i);
        }
        expect(slice.over(s)).toBe(true);
        expect(checkView(s).o).toBe(true);
    });

    test("slicing a bomb ends the game instantly, even with fruit in the same swipe", () => {
        const s = quiet();
        addFruit(s, F.Lemon, 300, 500, 0, 0, 0);
        addFruit(s, F.Bomb, 500, 500, 0, 0, 0);
        swipe(s, 200, 500, 700, 500);
        expect(slice.over(s)).toBe(true);
        const v = checkView(s);
        expect(v.x).toEqual([500, 500]);
        expect(slice.fx(s).map((f) => f.s)).toContain("boom");
        // Nothing moves or scores after the end.
        const before = JSON.stringify(slice.view(s));
        slice.step(s, 50);
        slice.input(s, { k: "act" });
        expect(JSON.stringify(slice.view(s))).toBe(before);
    });

    test("frost fruit slows time for a while", () => {
        const s = quiet();
        addFruit(s, F.Frost, 500, 500, 0, 0, 0);
        const a = addFruit(s, F.Kiwi, 200, 300, 0, -600, GRAV);
        const b = quiet();
        const bb = addFruit(b, F.Kiwi, 200, 300, 0, -600, GRAV);
        swipe(s, 400, 500, 600, 500);
        expect(s.frost).toBe(FROST_MS);
        expect(s.score).toBe(2);
        run(s, 300, 10);
        run(b, 300, 10);
        expect(300 - a.y).toBeLessThan((300 - bb.y) * 0.6);
        run(s, FROST_MS);
        expect(s.frost).toBe(0);
    });

    test("coconut takes several cuts", () => {
        const s = quiet();
        const f = addFruit(s, F.Nut, 500, 500, 0, 0, 0);
        for (let i = 0; i < NUT_HP - 1; i++) {
            swipe(s, 400, f.y, 600, f.y);
            expect(s.fruit.includes(f)).toBe(true);
            run(s, 150);
        }
        expect(f.hp).toBe(1);
        expect(s.score).toBe(NUT_HP - 1);
        // Hits too close together count once.
        swipe(s, 400, f.y, 600, f.y);
        swipe(s, 600, f.y, 400, f.y);
        expect(s.fruit.includes(f)).toBe(false);
        expect(s.score).toBe(NUT_HP - 1 + 3);
    });

    test("keyboard: arrows move the blade cursor, Space cuts along its path", () => {
        const s = quiet();
        addFruit(s, F.Orange, 800, 600, 0, 0, 0);
        slice.input(s, { k: "act" });
        expect(s.kbT).toBe(KB_BLADE_MS);
        slice.input(s, { k: "dir", d: "right", src: "key" });
        run(s, 400);
        slice.input(s, { k: "dirUp", d: "right" });
        expect(s.cx).toBeGreaterThan(800);
        expect(s.fruit.length).toBe(0);
        expect(s.score).toBe(1);
        expect(checkView(s).cu.length).toBe(3);
        // The blade dulls after a moment: moving on doesn't cut.
        run(s, KB_BLADE_MS);
        addFruit(s, F.Orange, 300, 600, 0, 0, 0);
        slice.input(s, { k: "dir", d: "left", src: "key" });
        run(s, 600);
        expect(s.fruit.length).toBe(1);
        // Swipe-dirs (from touch) don't move the cursor; a tap's act doesn't sharpen it.
        const t = quiet();
        slice.input(t, { k: "dir", d: "left", src: "swipe" });
        expect(t.kb).toBe(false);
        slice.input(t, { k: "trace", x: 10, y: 10, s: 0 });
        slice.input(t, { k: "trace", x: 10, y: 10, s: 2 });
        slice.input(t, { k: "act" });
        expect(t.kbT).toBe(0);
    });

    test("never more than 16 fruit in the air; view caps hold", () => {
        const s = quiet();
        for (let i = 0; i < 30; i++) addFruit(s, i % 9, 50 + i * 30, 500, 0, 0, 0);
        const v = checkView(s);
        expect(v.f.length).toBe(MAX_FRUIT * 5);
        const w = slice.init(1);
        for (let i = 0; i < 30; i++) makeWave(w);
        for (let i = 0; i < 3000 && !w.over; i++) {
            slice.step(w, 16);
            expect(w.fruit.length).toBeLessThanOrEqual(MAX_FRUIT);
        }
    });

    test("bot play reaches later waves; score counts slices", () => {
        const s = slice.init(2024);
        for (let i = 0; i < 6000 && !s.over; i++) {
            if (i % 3 === 0) bot(s);
            slice.step(s, 16);
            slice.fx(s);
        }
        expect(s.wave).toBeGreaterThan(5);
        expect(s.score).toBeGreaterThanOrEqual(s.sliced);
    });

    test("long fuzz: many seeds, random input, every frame's view passes the schema", () => {
        const DIRS: Dir[] = ["up", "down", "left", "right"];
        let biggest = 0;
        let maxStep = 0;
        expect(matches(schema, JSON.parse(JSON.stringify(slice.preview())))).toBe(true);
        for (let r = 0; r < 24; r++) {
            const rng = new Rng(900 + r);
            let s = slice.init(r * 7919 + (r % 3 ? 0xfffffff0 : 0));
            for (let i = 0; i < 4000; i++) {
                if (s.over) s = slice.init(rng.int(0xffffffff));
                const q = rng.next();
                if (q < 0.25) bot(s);
                else if (q < 0.4) {
                    const e: Input[] = [
                        { k: "trace", x: rng.range(-300, 1300), y: rng.range(-300, 1300), s: rng.int(3) as 0 | 1 | 2 },
                        { k: "act" },
                        { k: "act2" },
                        { k: "dir", d: DIRS[rng.int(4)]!, src: rng.next() < 0.7 ? "key" : "swipe" },
                        { k: "dirUp", d: DIRS[rng.int(4)]! },
                        { k: "tap", x: rng.int(1000), y: rng.int(1000) },
                        { k: "stick", a: rng.range(-3, 3), m: rng.next() },
                        { k: "flick", d: DIRS[rng.int(4)]! },
                        { k: "trace", x: NaN, y: Infinity, s: 1 },
                    ];
                    slice.input(s, e[rng.int(e.length)]!);
                }
                const t0 = performance.now();
                slice.step(s, rng.int(51));
                maxStep = Math.max(maxStep, performance.now() - t0);
                slice.fx(s);
                const v = checkView(s);
                biggest = Math.max(biggest, JSON.stringify(v).length);
            }
        }
        expect(biggest).toBeLessThan(1500);
        expect(maxStep).toBeLessThan(20);
    });

    test("schema rejects tampered views", () => {
        const v = checkView(slice.init(1));
        const ok = (x: unknown) => matches(schema, x);
        expect(ok(v)).toBe(true);
        expect(ok({ ...v, s: "HI" })).toBe(false);
        expect(ok({ ...v, extra: 1 })).toBe(false);
        expect(ok({ ...v, f: new Array(81).fill(0) })).toBe(false);
        expect(ok({ ...v, c: new Array(57).fill(0) })).toBe(false);
        expect(ok({ ...v, b: new Array(17).fill(0) })).toBe(false);
        expect(ok({ ...v, b: [0.5, 1] })).toBe(false);
        expect(ok({ ...v, l: 4 })).toBe(false);
        expect(ok({ ...v, fr: 1e6 })).toBe(false);
        expect(ok({ ...v, o: 1 })).toBe(false);
        expect(ok({ ...v, m: { length: 1e9 } })).toBe(false);
        const { w: _w, ...missing } = v;
        expect(ok(missing)).toBe(false);
    });

    test("render: preview and fuzzed views, badges, tile on/off, me variants", () => {
        const views: unknown[] = [slice.preview()];
        const s = slice.init(77);
        for (let i = 0; i < 3000 && !s.over; i++) {
            if (i % 4 === 0) bot(s);
            if (i === 500) slice.input(s, { k: "act" });
            slice.step(s, 16);
            if (i % 37 === 0) views.push(checkView(s));
        }
        // Frost, combo popup, blast and game over.
        const q = quiet();
        for (let i = 0; i < 4; i++) addFruit(q, i === 1 ? F.Frost : F.Nut, 200 + i * 150, 500, 0, 0, 0);
        addFruit(q, F.Orange, 150, 500, 0, 0, 0);
        swipe(q, 100, 500, 800, 500, 8);
        views.push(checkView(q));
        addFruit(q, F.Bomb, 500, 300, 0, 0, 0);
        swipe(q, 400, 300, 600, 300);
        views.push(checkView(q));
        // Extreme but schema-valid views.
        views.push({
            f: new Array(80).fill(1400),
            c: [9, -300, 1400, 359, 1000, -3000, 3000, 8, 1400, -300, 0, 0, 3000, -3000],
            b: new Array(16).fill(-100),
            cu: [1000, 1000, 1],
            l: 0,
            s: 1e9,
            w: 9999,
            fr: 4000,
            p: [1000, 1000, 1000, 1000],
            m: [0, 1000, 1000, 0, 500, 500],
            x: [-300, 1400],
            o: true,
        });
        views.push({ f: [], c: [], b: [], cu: [], l: 3, s: 0, w: 0, fr: 0, p: [], m: [], x: [], o: false });
        views.push({ f: [1, 2], c: [3], b: [5], cu: [1], l: 9, s: -1, w: NaN, fr: Infinity, p: [1], m: [3], x: [1], o: "x" } as unknown);
        const plain = stubCtx();
        for (const v of views) {
            for (const tile of [false, true]) {
                for (const me of [null, "p1", "nobody"]) slice.render(plain, v as any, { t: 1234, me, tile });
                slice.render(plain, v as any, { t: 99, me: "p", tile, av: testAv(3) });
                slice.render(plain, v as any, { t: 99, me: "p", tile, av: { bg: 11, fg: 0, pat: 0 } }); // solid dark badge
                slice.render(plain, v as any, { t: 99, me: "p", tile, av: { bg: 2, fg: 2, pat: 0 } }); // solid badge
            }
        }
        withFakeDom(() => {
            const ctx = stubCtx();
            for (const v of views) for (const tile of [false, true]) slice.render(ctx, v as any, { t: 5, me: null, tile, av: testAv(5) });
        });
    });

    test("render performance", () => {
        const ctx = stubCtx();
        const v = slice.preview();
        const t0 = performance.now();
        for (let i = 0; i < 300; i++) slice.render(ctx, v, { t: i * 16, me: null, tile: i % 2 === 0 });
        expect(performance.now() - t0).toBeLessThan(1500);
    });

    test("track compiles and loops in 15-40 s", () => {
        const c = compileTrack(track);
        const sec = trackSeconds(c);
        expect(sec).toBeGreaterThanOrEqual(15);
        expect(sec).toBeLessThanOrEqual(40);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
    });
});
