import { describe, expect, test } from "bun:test";
import {
    DEATH_MS,
    FIRST,
    FLAP_V,
    GAP_MIN,
    GEM_PTS,
    GY,
    R,
    SP,
    SPEED0,
    SPEED_MAX,
    W,
    autoWants,
    centerOf,
    colX,
    courseFor,
    flap,
    gapAt,
    gapOf,
    gemOf,
    initState,
    speedAt,
    sub,
    type Course,
    type FlapState,
} from "../shared/games/flap/index";
import { track } from "../shared/games/flap/music";
import { compileTrack, trackSeconds } from "../shared/music";
import { Rng } from "../shared/rng";
import type { Dir, Input } from "../shared/types";
import { matches } from "../server/schema";
import { schema } from "../server/schemas/flap";
import { testAv, withFakeDom } from "./badgeStub";
import { stubCtx } from "./stubCanvas";

const TAP: Input = { k: "act" };

function run(s: FlapState, ms: number, dt = 16) {
    for (let t = 0; t < ms; t += dt) flap.step(s, dt);
}

function checkView(s: FlapState) {
    const v = JSON.parse(JSON.stringify(flap.view(s)));
    if (!matches(schema, v)) throw new Error(`flap view failed schema: ${JSON.stringify(v)}`);
    return v;
}

/** A course with these gap centres (and gems) first; the seed's course after that. */
function fixedCourse(centers: number[], gems: number[] = []): Course {
    return { seed: 0, rng: new Rng(99), c: centers.slice(), gem: centers.map((_, i) => gems[i] ?? -1) };
}

function on(course: Course): FlapState {
    return { ...initState(0), course };
}

/**
 * Breadth-first search over flap timings: a decision (flap or not) every 1/30 s, states
 * merged on a coarse (y, vy) grid. Returns how many gaps the best line cleared.
 */
function search(s0: FlapState, goal: number): number {
    flap.input(s0, TAP);
    let frontier: FlapState[] = [s0];
    let best = 0;
    for (let step = 0; step < 30 * 120 && frontier.length; step++) {
        const next = new Map<string, FlapState>();
        for (const s of frontier) {
            for (const f of [false, true]) {
                const c: FlapState = { ...s, fx: [] };
                if (f) c.flap = true;
                for (let k = 0; k < 4; k++) sub(c);
                if (c.dead) continue;
                best = Math.max(best, c.passed);
                if (c.passed >= goal) return c.passed;
                const key = `${Math.round(c.y / 6)},${Math.round(c.vy / 60)}`;
                if (!next.has(key)) next.set(key, c);
            }
        }
        frontier = [...next.values()];
    }
    return best;
}

describe("flap", () => {
    test("same seed gives the same course and the same run; different seeds differ", () => {
        const a = courseFor(42);
        const ca = Array.from({ length: 60 }, (_, i) => centerOf(a, i));
        const ga = Array.from({ length: 60 }, (_, i) => gemOf(a, i));
        // Push the cache out, then rebuild from scratch.
        for (let k = 0; k < 10; k++) centerOf(courseFor(1000 + k), 5);
        const b = courseFor(42);
        expect(b).not.toBe(a);
        expect(Array.from({ length: 60 }, (_, i) => centerOf(b, i))).toEqual(ca);
        expect(Array.from({ length: 60 }, (_, i) => gemOf(b, i))).toEqual(ga);
        const d = courseFor(43);
        expect(Array.from({ length: 60 }, (_, i) => centerOf(d, i))).not.toEqual(ca);
        expect(ga.some((g) => g >= 0)).toBe(true);

        const sa = flap.init(7);
        const sb = flap.init(7);
        for (let i = 0; i < 600; i++) {
            if (i % 19 === 0) {
                flap.input(sa, TAP);
                flap.input(sb, TAP);
            }
            flap.step(sa, 16 + (i % 7));
            flap.step(sb, 16 + (i % 7));
        }
        expect(JSON.stringify(flap.view(sa))).toBe(JSON.stringify(flap.view(sb)));
    });

    test("gaps stay inside the playfield, shrink to a floor; speed rises to a cap", () => {
        const c = courseFor(5);
        for (let i = 0; i < 400; i++) {
            const y = centerOf(c, i);
            const h = gapOf(i) / 2;
            expect(y - h).toBeGreaterThan(50);
            expect(y + h).toBeLessThan(GY - 50);
            const gy = gemOf(c, i);
            if (gy >= 0) {
                expect(Math.abs(gy - y)).toBeLessThan(h - 20);
                expect(i).toBeGreaterThanOrEqual(3);
            }
        }
        expect(gapAt(0)).toBeGreaterThan(gapAt(10));
        expect(gapAt(10)).toBeGreaterThan(gapAt(20));
        expect(gapAt(500)).toBe(GAP_MIN);
        expect(speedAt(0)).toBe(SPEED0);
        expect(speedAt(5000)).toBeGreaterThan(SPEED0);
        expect(speedAt(1e6)).toBe(SPEED_MAX);
    });

    test("waits for the first tap, then gravity pulls and a tap puffs upward", () => {
        const s = flap.init(3);
        run(s, 1000);
        expect(s.x).toBe(0);
        expect(s.y).toBe(430);
        expect(checkView(s).gh.length).toBe(3); // tutorial ghost while waiting
        flap.input(s, TAP);
        flap.step(s, 10);
        expect(s.vy).toBeLessThan(0);
        expect(flap.fx(s).map((f) => f.s)).toEqual(["flap"]);
        expect(checkView(s).gh).toEqual([]);
        run(s, 400);
        expect(s.vy).toBeGreaterThan(0); // falling again
        const y0 = s.y;
        flap.input(s, { k: "dir", d: "up", src: "key" });
        flap.step(s, 10);
        expect(s.vy).toBeCloseTo(FLAP_V + 2200 / 120, 6);
        run(s, 100);
        expect(s.y).toBeLessThan(y0);
        expect(s.x).toBeGreaterThan(0);
    });

    test("a touch puffs on press, and the act sent on release is not a second puff", () => {
        const s = flap.init(3);
        flap.input(s, { k: "trace", x: 500, y: 500, s: 0 });
        flap.step(s, 10);
        expect(flap.fx(s).filter((f) => f.s === "flap").length).toBe(1);
        run(s, 50);
        flap.input(s, { k: "trace", x: 500, y: 500, s: 2 });
        flap.input(s, { k: "tap", x: 500, y: 500 });
        flap.input(s, TAP);
        flap.step(s, 10);
        expect(flap.fx(s).filter((f) => f.s === "flap").length).toBe(0);
        // A keyboard act later still works; swipes and other keys don't puff.
        run(s, 100);
        flap.input(s, TAP);
        flap.step(s, 10);
        expect(flap.fx(s).filter((f) => f.s === "flap").length).toBe(1);
        flap.input(s, { k: "dir", d: "up", src: "swipe" });
        flap.input(s, { k: "dir", d: "left", src: "key" });
        flap.input(s, { k: "stick", a: 1, m: 1 });
        flap.step(s, 10);
        expect(flap.fx(s).filter((f) => f.s === "flap").length).toBe(0);
        flap.input(s, { k: "act2" });
        flap.step(s, 10);
        expect(flap.fx(s).filter((f) => f.s === "flap").length).toBe(1);
    });

    test("physics is frame-rate independent", () => {
        const a = flap.init(11);
        const b = flap.init(11);
        flap.input(a, TAP);
        flap.input(b, TAP);
        run(a, 600, 5);
        run(b, 600, 40);
        expect(a.x).toBeCloseTo(b.x, 3);
        expect(a.y).toBeCloseTo(b.y, 3);
        // A puff between frames lands on the next physics step either way.
        flap.input(a, TAP);
        flap.input(b, TAP);
        run(a, 400, 5);
        run(b, 400, 40);
        expect(a.y).toBeCloseTo(b.y, 3);
    });

    test("one point per gap passed; gems are worth +3", () => {
        const s = on(fixedCourse([450, 450, 450, 450, 450], [-1, 450]));
        flap.input(s, TAP);
        s.y = 450;
        // Hold the middle line by puffing whenever we sink below it.
        let points = 0;
        let gems = 0;
        for (let i = 0; i < 2000 && s.passed < 3 && !s.dead; i++) {
            if (s.y > 470 && s.vy > 0) flap.input(s, TAP);
            flap.step(s, 8);
            for (const f of flap.fx(s)) {
                if (f.s === "point") points++;
                if (f.s === "gem") gems++;
            }
        }
        expect(s.dead).toBe(0);
        expect(s.passed).toBe(3);
        expect(points).toBe(3);
        expect(gems).toBe(1);
        expect(s.gc).toBe(1);
        expect(flap.score(s)).toBe(3 + GEM_PTS);
        const v = checkView(s);
        expect(v.s).toBe(3 + GEM_PTS);
        expect(v.gc).toBe(1);
        // The point comes when the puffball passes the middle of the column.
        expect(s.x).toBeGreaterThanOrEqual(colX(2) + W / 2);
        expect(s.x).toBeLessThan(colX(2) + W / 2 + 10);
    });

    test("hitting a column, the ground or the ceiling ends the run after the tumble", () => {
        // Column: fly straight into the top part of column 0.
        const a = on(fixedCourse([700]));
        flap.input(a, TAP);
        a.x = FIRST - R - 5;
        a.y = 400;
        a.vy = 0;
        a.flap = false;
        flap.step(a, 50);
        expect(a.dead).toBeGreaterThan(0);
        expect(flap.fx(a).map((f) => f.s)).toContain("hit");
        expect(flap.over(a)).toBe(false);
        const x = a.x;
        flap.input(a, TAP); // no puffs while crashed
        run(a, DEATH_MS - 100);
        expect(a.x).toBe(x);
        expect(flap.over(a)).toBe(false);
        expect(checkView(a).dt).toBeGreaterThan(0);
        run(a, 200);
        expect(flap.over(a)).toBe(true);
        expect(checkView(a).dt).toBe(DEATH_MS);
        expect(a.y).toBe(GY - R); // fell to the ground

        // Ground: never tap after the first puff.
        const b = flap.init(4);
        flap.input(b, TAP);
        for (let i = 0; i < 500 && !b.dead; i++) flap.step(b, 16);
        expect(b.dead).toBeGreaterThan(0);
        expect(b.x).toBeLessThan(FIRST); // before the first column
        expect(b.y).toBeGreaterThan(GY - R - 10);
        run(b, DEATH_MS + 50);
        expect(b.y).toBe(GY - R);
        expect(flap.over(b)).toBe(true);
        expect(flap.score(b)).toBe(0);

        // Ceiling: puff all the time.
        const c = flap.init(4);
        for (let i = 0; i < 500 && !c.dead; i++) {
            flap.input(c, TAP);
            flap.step(c, 16);
        }
        expect(c.dead).toBeGreaterThan(0);
        expect(c.y).toBeLessThan(R + 5);
        expect(c.x).toBeLessThan(FIRST);
    });

    test("every course is passable: a search over flap timings clears the first 40 gaps", () => {
        for (const seed of [1, 2, 99, 2026, 0xfffffff0]) {
            const got = search(flap.init(seed), 40);
            if (got < 40) throw new Error(`seed ${seed}: only ${got} gaps cleared`);
        }
    }, 60_000);

    test("the search does fail on an impossible course (sanity check)", () => {
        // The fourth column's gap is above the ceiling: three gaps and no more.
        const s = on(fixedCourse([450, 300, 600, -500, 450]));
        expect(search(s, 5)).toBe(3);
    });

    test("preview: mid-flight with a 3-puff ghost, and the ghost path is safe", () => {
        const v = flap.preview();
        expect(matches(schema, JSON.parse(JSON.stringify(v)))).toBe(true);
        expect(v.x).toBeGreaterThan(colX(4));
        expect(v.dt).toBe(0);
        expect(v.s).toBeGreaterThanOrEqual(5);
        expect(v.gh.length).toBe(3);
        expect(v.gh[0]!).toBeGreaterThanOrEqual(v.x);
        // Replay the ghost's puffs from the preview state: no crash.
        const s: FlapState = { ...initState(v.sd), started: true, x: v.x, y: v.y, vy: v.v };
        let fi = 0;
        for (let k = 0; k < 400 && fi < 3; k++) {
            if (s.x >= v.gh[fi]! - 0.5) {
                s.flap = true;
                fi++;
            }
            sub(s);
            expect(s.dead).toBe(0);
        }
        expect(fi).toBe(3);
    });

    test("long fuzz: random input on many seeds, every frame's view passes the schema", () => {
        const DIRS: Dir[] = ["up", "down", "left", "right"];
        let biggest = 0;
        let maxStep = 0;
        for (let r = 0; r < 24; r++) {
            const rng = new Rng(700 + r);
            let s = flap.init(r * 7919 + (r % 3 ? 0xfffff000 : 0));
            for (let i = 0; i < 5000; i++) {
                if (rng.next() < 0.12) {
                    const q = rng.next();
                    const e: Input =
                        q < 0.45
                            ? { k: "act" }
                            : q < 0.6
                              ? { k: "dir", d: DIRS[rng.int(4)]!, src: rng.next() < 0.5 ? "key" : "swipe" }
                              : q < 0.68
                                ? { k: "dirUp", d: DIRS[rng.int(4)]! }
                                : q < 0.75
                                  ? { k: "tap", x: rng.int(1000), y: rng.int(1000) }
                                  : q < 0.8
                                    ? { k: "act2" }
                                    : q < 0.9
                                      ? { k: "trace", x: rng.range(-50, 1050), y: rng.range(-50, 1050), s: rng.int(3) as 0 | 1 | 2 }
                                      : { k: "stick", a: rng.range(-3, 3), m: rng.next() };
                    flap.input(s, e);
                }
                const dt = rng.next() < 0.01 ? [NaN, -5, 1e9][rng.int(3)]! : rng.int(51);
                const t0 = performance.now();
                flap.step(s, dt);
                maxStep = Math.max(maxStep, performance.now() - t0);
                flap.fx(s);
                const v = checkView(s);
                biggest = Math.max(biggest, JSON.stringify(v).length);
                if (flap.over(s)) s = flap.init(rng.int(0xffffffff));
            }
        }
        expect(biggest).toBeLessThan(200);
        expect(maxStep).toBeLessThan(20);
    });

    test("a long autopilot flight keeps valid views (far course, high speed)", () => {
        const s = flap.init(8);
        flap.input(s, TAP);
        // Jump far ahead (testing only) at a safe height inside the gap.
        const i = 2000;
        s.x = colX(i) - 140;
        s.y = centerOf(s.course, i);
        s.passed = i;
        for (let k = 0; k < 600; k++) {
            if (!s.flap && autoWants(s)) flap.input(s, TAP);
            flap.step(s, 16);
            checkView(s);
        }
        expect(speedAt(s.x)).toBe(SPEED_MAX);
    });

    test("schema rejects tampered views", () => {
        const v = checkView(flap.init(1));
        expect(matches(schema, v)).toBe(true);
        expect(matches(schema, { ...v, extra: 1 })).toBe(false);
        expect(matches(schema, { ...v, x: -1 })).toBe(false);
        expect(matches(schema, { ...v, x: 1e12 })).toBe(false);
        expect(matches(schema, { ...v, y: 0.5 })).toBe(false);
        expect(matches(schema, { ...v, y: 2000 })).toBe(false);
        expect(matches(schema, { ...v, v: 5000 })).toBe(false);
        expect(matches(schema, { ...v, s: -1 })).toBe(false);
        expect(matches(schema, { ...v, s: "10" })).toBe(false);
        expect(matches(schema, { ...v, dt: NaN })).toBe(false);
        expect(matches(schema, { ...v, dt: 5000 })).toBe(false);
        expect(matches(schema, { ...v, gc: -2 })).toBe(false);
        expect(matches(schema, { ...v, sd: 2 ** 32 })).toBe(false);
        expect(matches(schema, { ...v, gh: [1, 2, 3, 4] })).toBe(false);
        expect(matches(schema, { ...v, gh: { length: 1e9 } })).toBe(false);
        const { gc: _gc, ...missing } = v;
        expect(matches(schema, missing)).toBe(false);
    });

    test("render: preview, stepped and extreme views; badges, tiles and every `me`", () => {
        const views: unknown[] = [flap.preview(), flap.view(flap.init(5))];
        const s = flap.init(77);
        for (let i = 0; i < 2500; i++) {
            if (!s.flap && autoWants(s)) flap.input(s, TAP);
            flap.step(s, 16);
            if (i % 61 === 0) views.push(checkView(s));
            if (flap.over(s)) break;
        }
        views.push(checkView(s));
        // Extreme but schema-valid views must render too (host tiles).
        views.push({ sd: 0xffffffff, x: 9_900_000, y: GY - R, v: 950, s: 120000, dt: DEATH_MS, gc: 29999, gh: [9_900_000, 0, 5] });
        views.push({ sd: 0, x: 0, y: R, v: -720, s: 0, dt: 0, gc: -1, gh: [] });
        views.push({ sd: 3, x: 1234, y: 400, v: 0, s: 2, dt: 1, gc: 2, gh: [] });
        const ctx = stubCtx();
        for (const v of views) {
            expect(matches(schema, v)).toBe(true);
            for (const tile of [false, true]) {
                for (const me of [null, "p1", "nobody"]) {
                    flap.render(ctx, v as any, { t: 1234, me, tile });
                    flap.render(ctx, v as any, { t: 99, me, tile, av: testAv(3) });
                    flap.render(ctx, v as any, { t: 99, me, tile, av: testAv(0) }); // solid badge
                }
            }
        }
        withFakeDom(() => {
            const c2 = stubCtx();
            for (const v of views) for (const tile of [false, true]) flap.render(c2, v as any, { t: 5, me: null, tile, av: testAv(5) });
        });
    });

    test("step and render performance", () => {
        const s = flap.init(123);
        flap.input(s, TAP);
        const t0 = performance.now();
        for (let i = 0; i < 20000; i++) {
            if (i % 20 === 0) flap.input(s, TAP);
            flap.step(s, 16);
            if (flap.over(s)) {
                Object.assign(s, flap.init(i));
                flap.input(s, TAP);
            }
        }
        expect(performance.now() - t0).toBeLessThan(1000);
        const ctx = stubCtx();
        const v = flap.preview();
        const t1 = performance.now();
        for (let i = 0; i < 300; i++) flap.render(ctx, v, { t: i * 16, me: null, tile: i % 2 === 0 });
        expect(performance.now() - t1).toBeLessThan(1500);
    });

    test("sounds and help", () => {
        for (const k of ["flap", "point", "gem", "hit"]) expect(flap.sounds[k]!.length).toBeGreaterThan(0);
        expect(flap.help.length).toBeLessThan(80);
        expect(flap.kind).toBe("solo");
    });

    test("music compiles to a 15-40 s loop within the limits", () => {
        const c = compileTrack(track);
        const secs = trackSeconds(c);
        expect(secs).toBeGreaterThanOrEqual(15);
        expect(secs).toBeLessThanOrEqual(40);
        expect(c.length % c.bar).toBe(0);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
    });
});
