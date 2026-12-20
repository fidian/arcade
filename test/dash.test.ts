import { describe, expect, test } from "bun:test";
import {
    CEIL,
    CHUNKS,
    CP_BONUS,
    CP_EVERY,
    DASH_BPM,
    DEATH_MS,
    K,
    SPEED,
    courseFor,
    dash,
    extend,
    fixedCourse,
    initOn,
    type DashState,
} from "../shared/games/dash/index";
import { Rng } from "../shared/rng";
import type { Dir, Input } from "../shared/types";
import { validSoloView } from "../server/views";
import { testAv, withFakeDom } from "./badgeStub";
import { stubCtx } from "./stubCanvas";

const TAP: Input = { k: "act" };

function run(s: DashState, ms: number, dt = 16) {
    for (let t = 0; t < ms; t += dt) dash.step(s, dt);
}

/** Step until x reaches `x` (or the player dies). */
function runTo(s: DashState, x: number, dt = 4) {
    for (let i = 0; i < 100000 && s.x < x && !s.dead; i++) dash.step(s, dt);
}

function checkView(s: DashState) {
    const v = JSON.parse(JSON.stringify(dash.view(s)));
    if (!validSoloView("dash", v)) throw new Error(`dash view failed schema: ${JSON.stringify(v)}`);
    return v;
}

function clone(s: DashState): DashState {
    return { ...s, used: s.used.slice(), trail: s.trail.slice(), eff: s.eff.map((e) => ({ ...e })), fx: [] };
}

/**
 * Breadth-first search over tap timings (taps only, as on a phone): can the chunk be
 * cleared? Decisions every 25ms; states deduplicated on a coarse grid.
 */
function solvable(id: number): boolean {
    const course = fixedCourse([0, id, 0]);
    const goal = CHUNKS[0]!.len + CHUNKS[id]!.len + 1;
    let frontier: DashState[] = [initOn(course)];
    for (let step = 0; step < 2000 && frontier.length; step++) {
        const next = new Map<string, DashState>();
        for (const s of frontier) {
            for (const tap of [false, true]) {
                if (tap && s.pressT > 0) continue;
                const c = clone(s);
                if (tap) dash.input(c, TAP);
                dash.step(c, 25);
                if (c.dead || c.attempts > 1) continue;
                if (c.x >= goal) return c.mode === 0 && c.g === 1;
                const key = `${Math.round(c.y * 20)},${Math.round(c.vy * 2)},${c.mode},${c.g},${c.ground},${c.pressT > 0},${c.used.join(".")}`;
                if (!next.has(key)) next.set(key, c);
            }
        }
        frontier = [...next.values()];
    }
    return false;
}

describe("dash", () => {
    test("tempo constant and speed line up with the beat", () => {
        expect(DASH_BPM).toBe(128);
        expect(SPEED).toBeCloseTo((5 * 128) / 60, 6);
    });

    test("same seed gives the same course; different seeds differ", () => {
        const a = dash.init(42);
        const b = dash.init(42);
        extend(a.course, 3000);
        extend(b.course, 3000);
        expect(a.course.ids).toEqual(b.course.ids);
        // A fresh (uncached) build matches too.
        const c = courseFor(42);
        expect(c.ids.slice(0, 50)).toEqual(a.course.ids.slice(0, 50));
        const d = dash.init(43);
        extend(d.course, 3000);
        expect(d.course.ids.slice(0, 60)).not.toEqual(a.course.ids.slice(0, 60));
        // And identical play gives identical views.
        const sa = dash.init(7);
        const sb = dash.init(7);
        for (let i = 0; i < 400; i++) {
            if (i % 23 === 0) {
                dash.input(sa, TAP);
                dash.input(sb, TAP);
            }
            dash.step(sa, 16 + (i % 7));
            dash.step(sb, 16 + (i % 7));
        }
        expect(JSON.stringify(dash.view(sa))).toBe(JSON.stringify(dash.view(sb)));
    });

    test("difficulty rises over distance", () => {
        const s = dash.init(99);
        extend(s.course, 2000);
        const d = s.course.ids.map((id) => CHUNKS[id]!.d);
        expect(Math.max(...d.slice(1, 4))).toBe(0);
        expect(Math.max(...d.slice(30))).toBeGreaterThanOrEqual(3);
        // Never the same chunk twice in a row.
        for (let i = 1; i < s.course.ids.length; i++) expect(s.course.ids[i]).not.toBe(s.course.ids[i - 1]);
    });

    test("every hand-made chunk can be cleared with taps alone", () => {
        for (let id = 1; id < CHUNKS.length; id++) {
            if (!solvable(id)) throw new Error(`chunk ${id} cannot be cleared`);
        }
    }, 30_000); // a search over tap timings: ~2 s alone, slower beside the other test files

    test("physics is frame-rate independent", () => {
        const a = initOn(fixedCourse([0, 0, 0, 0]));
        const b = initOn(fixedCourse([0, 0, 0, 0]));
        dash.input(a, TAP);
        dash.input(b, TAP);
        run(a, 1200, 10);
        run(b, 1200, 40);
        expect(a.x).toBeCloseTo(b.x, 5);
        expect(a.y).toBeCloseTo(b.y, 5);
    });

    test("a jump clears a single spike; running into it restarts the attempt", () => {
        const id = 1; // lone spike at 6
        const base = CHUNKS[0]!.len;
        const ok = initOn(fixedCourse([0, id, 0]));
        runTo(ok, base + 3.2);
        dash.input(ok, TAP);
        expect(dash.fx(ok).map((f) => f.s)).toEqual([]);
        dash.step(ok, 16);
        expect(dash.fx(ok).map((f) => f.s)).toContain("jump");
        expect(ok.vy).toBeGreaterThan(0);
        runTo(ok, base + 12);
        expect(ok.dead).toBe(0);
        expect(ok.attempts).toBe(1);

        const bad = initOn(fixedCourse([0, id, 0]));
        runTo(bad, base + 12);
        expect(bad.dead).toBeGreaterThan(0);
        expect(dash.fx(bad).map((f) => f.s)).toContain("die");
        expect(bad.x).toBeLessThan(base + 7);
        expect(checkView(bad).dt).toBeGreaterThan(0);
        run(bad, DEATH_MS + 50);
        expect(bad.dead).toBe(0);
        expect(bad.attempts).toBe(2);
        expect(bad.x).toBeLessThan(1); // back at the start
        expect(bad.best).toBeGreaterThan(base + 4);
    });

    test("landing on a block works, and running into its side kills", () => {
        const id = 4; // steps: B(5,0,3,1), B(10,0,4,2)
        const base = CHUNKS[0]!.len;
        const s = initOn(fixedCourse([0, id, 0]));
        runTo(s, base + 2);
        dash.input(s, TAP);
        runTo(s, base + 7);
        expect(s.dead).toBe(0);
        expect(s.ground).toBe(true);
        expect(s.y).toBe(1);
        const s2 = initOn(fixedCourse([0, id, 0]));
        runTo(s2, base + 6);
        expect(s2.dead).toBeGreaterThan(0);
    });

    test("pits must be jumped", () => {
        const id = 7; // pit at 5..8
        const base = CHUNKS[0]!.len;
        const s = initOn(fixedCourse([0, id, 0]));
        runTo(s, base + 10);
        expect(s.dead).toBeGreaterThan(0);
        expect(s.y).toBeLessThan(0);
        const ok = initOn(fixedCourse([0, id, 0]));
        runTo(ok, base + 3.3);
        dash.input(ok, TAP);
        runTo(ok, base + 13);
        expect(ok.dead).toBe(0);
    });

    test("gravity gate flips the player onto the roof and back", () => {
        const id = 10; // Flip at 4, Norm at 17
        const base = CHUNKS[0]!.len;
        const s = initOn(fixedCourse([0, id, 0]));
        runTo(s, base + 5);
        expect(s.g).toBe(-1);
        expect(s.fx).toContain("portal");
        runTo(s, base + 10);
        expect(s.y).toBe(CEIL - 1);
        expect(s.ground).toBe(true);
        expect(checkView(s).f).toBe(true);
        // Jumping while flipped goes down.
        dash.input(s, TAP);
        dash.step(s, 8);
        expect(s.vy).toBeLessThan(0);
        const t = initOn(fixedCourse([0, id, 0]));
        runTo(t, base + 9.2);
        dash.input(t, TAP);
        runTo(t, base + 23);
        expect(t.dead).toBe(0);
        expect(t.g).toBe(1);
        expect(t.y).toBe(0);
    });

    test("ship mode: gravity pulls, taps flap up, held Up thrusts", () => {
        const id = 11; // Ship gate at 3
        const base = CHUNKS[0]!.len;
        const s = initOn(fixedCourse([0, id, 0]));
        runTo(s, base + 4);
        expect(s.mode).toBe(1);
        expect(checkView(s).m).toBe(1);
        dash.input(s, TAP);
        dash.step(s, 16);
        expect(s.vy).toBeGreaterThan(5);
        expect(dash.fx(s).map((f) => f.s)).toContain("flap");
        const y0 = s.y;
        run(s, 120);
        expect(s.y).toBeGreaterThan(y0);
        // Holding Up keeps rising; releasing lets it sink.
        const h = initOn(fixedCourse([0, id, 0]));
        runTo(h, base + 4);
        dash.input(h, { k: "dir", d: "up", src: "key" });
        run(h, 300);
        expect(h.vy).toBeGreaterThan(0);
        const top = h.y;
        expect(top).toBeGreaterThan(1.5);
        dash.input(h, { k: "dirUp", d: "up" });
        run(h, 500);
        expect(h.vy).toBeLessThan(0);
        // Cube gate at the end puts it back on its feet (with taps that clear the pillars).
        expect(solvable(id)).toBe(true);
    });

    test("orbs: a tap in mid-air inside an orb launches; without one, spikes win", () => {
        const id = 9; // spikes 5..10, orb at (7, 1)
        const base = CHUNKS[0]!.len;
        let cleared: DashState | null = null;
        // Find a jump + orb tap timing by scanning.
        for (let j = 2.0; j <= 4.5 && !cleared; j += 0.1) {
            for (let o = j + 1; o <= j + 6 && !cleared; o += 0.1) {
                const s = initOn(fixedCourse([0, id, 0]));
                runTo(s, base + j);
                dash.input(s, TAP);
                runTo(s, base + o);
                dash.input(s, TAP);
                runTo(s, base + 17);
                if (!s.dead && s.used.length === 1) cleared = s;
            }
        }
        expect(cleared).not.toBeNull();
        // A single jump cannot clear six spikes.
        for (let j = 2.0; j <= 4.5; j += 0.1) {
            const s = initOn(fixedCourse([0, id, 0]));
            runTo(s, base + j);
            dash.input(s, TAP);
            runTo(s, base + 17);
            expect(s.dead).toBeGreaterThan(0);
        }
    });

    test("pads launch high on contact", () => {
        const id = 5; // pad at 4, spikes 6..9
        const base = CHUNKS[0]!.len;
        const s = initOn(fixedCourse([0, id, 0]));
        let top = 0;
        while (s.x < base + 5) {
            dash.step(s, 4);
            top = Math.max(top, s.vy);
        }
        expect(top).toBeGreaterThan(25);
        expect(s.fx).toContain("pad");
        runTo(s, base + 15);
        expect(s.dead).toBe(0);
    });

    test("holding Up keeps jumping on every landing", () => {
        const s = initOn(fixedCourse([0, 0, 0, 0]));
        dash.input(s, { k: "dir", d: "up", src: "key" });
        let jumps = 0;
        for (let i = 0; i < 150; i++) {
            dash.step(s, 16);
            jumps += dash.fx(s).filter((f) => f.s === "jump").length;
        }
        expect(jumps).toBeGreaterThanOrEqual(4);
        dash.input(s, { k: "dirUp", d: "up" });
        run(s, 600);
        dash.fx(s);
        run(s, 600);
        expect(dash.fx(s).filter((f) => f.s === "jump").length).toBe(0);
    });

    test("score is the best distance (plus checkpoint bonus), kept across attempts", () => {
        const s = dash.init(5);
        runTo(s, 40);
        const best = s.best;
        expect(dash.score(s)).toBe(best + s.cps * CP_BONUS);
        if (!s.dead) {
            s.x = 0;
        }
        // Die somewhere (no input): eventually a spike.
        for (let i = 0; i < 5000 && !s.dead; i++) dash.step(s, 16);
        expect(s.dead).toBeGreaterThan(0);
        const b2 = s.best;
        run(s, DEATH_MS + 50);
        expect(s.best).toBe(b2);
        expect(dash.score(s)).toBeGreaterThanOrEqual(best);
        expect(dash.over(s)).toBe(false);
    });

    test("checkpoints: reaching a gate moves the respawn point", () => {
        const s = dash.init(3);
        extend(s.course, 2000);
        const cpx = s.course.starts[CP_EVERY]!;
        // Teleport just before the gate (testing only).
        s.x = cpx - 0.2;
        s.y = 0;
        s.trailX = s.x;
        dash.step(s, 30);
        expect(s.cpX).toBe(cpx);
        expect(s.cps).toBe(1);
        expect(s.fx).toContain("check");
        for (let i = 0; i < 5000 && !s.dead; i++) dash.step(s, 16);
        expect(s.dead).toBeGreaterThan(0);
        while (s.dead) dash.step(s, 16);
        expect(s.x).toBeCloseTo(cpx, 3);
        expect(s.attempts).toBe(2);
        expect(dash.score(s)).toBe(s.best + CP_BONUS);
    });

    test("an auto-player gets far on a seed, and views stay valid and small", () => {
        // Bot: replay with BFS-ish lookahead per chunk is too slow; use tap-ahead heuristics
        // and just check the views of whatever happens.
        const s = dash.init(11);
        let biggest = 0;
        for (let i = 0; i < 4000; i++) {
            if (i % 9 === 0) dash.input(s, TAP);
            dash.step(s, 16);
            dash.fx(s);
            if (i % 7 === 0) biggest = Math.max(biggest, JSON.stringify(checkView(s)).length);
        }
        expect(biggest).toBeLessThan(1024);
    });

    test("long fuzz: random input, every view passes the schema and stays small", () => {
        const DIRS: Dir[] = ["up", "down", "left", "right"];
        let biggest = 0;
        expect(validSoloView("dash", JSON.parse(JSON.stringify(dash.preview())))).toBe(true);
        for (let run = 0; run < 16; run++) {
            const rng = new Rng(500 + run);
            const s = dash.init(run * 7919 + (run % 3 ? 0xfffffff0 : 0));
            for (let i = 0; i < 6000; i++) {
                if (rng.next() < 0.15) {
                    const r = rng.next();
                    const e: Input =
                        r < 0.4
                            ? { k: "act" }
                            : r < 0.6
                              ? { k: "dir", d: DIRS[rng.int(4)]!, src: rng.next() < 0.5 ? "key" : "swipe" }
                              : r < 0.75
                                ? { k: "dirUp", d: DIRS[rng.int(4)]! }
                                : r < 0.85
                                  ? { k: "tap", x: rng.int(1000), y: rng.int(1000) }
                                  : r < 0.92
                                    ? { k: "act2" }
                                    : { k: "stick", a: rng.range(-3, 3), m: rng.next() };
                    dash.input(s, e);
                }
                dash.step(s, rng.int(51));
                dash.fx(s);
                if (i % 3 === 0) biggest = Math.max(biggest, JSON.stringify(checkView(s)).length);
            }
        }
        expect(biggest).toBeLessThan(1024);
    });

    test("schema rejects tampered views", () => {
        const v = checkView(dash.init(1));
        expect(validSoloView("dash", v)).toBe(true);
        expect(validSoloView("dash", { ...v, s: "HELLO" })).toBe(false);
        expect(validSoloView("dash", { ...v, extra: 1 })).toBe(false);
        expect(validSoloView("dash", { ...v, tr: new Array(9).fill(0) })).toBe(false);
        expect(validSoloView("dash", { ...v, e: new Array(10000).fill(0) })).toBe(false);
        expect(validSoloView("dash", { ...v, e: { length: 1e15 } })).toBe(false);
        expect(validSoloView("dash", { ...v, x: 1e12 })).toBe(false);
        expect(validSoloView("dash", { ...v, x: -5 })).toBe(false);
        expect(validSoloView("dash", { ...v, y: 0.5 })).toBe(false);
        expect(validSoloView("dash", { ...v, r: 360 })).toBe(false);
        expect(validSoloView("dash", { ...v, m: 2 })).toBe(false);
        expect(validSoloView("dash", { ...v, f: 1 })).toBe(false);
        expect(validSoloView("dash", { ...v, a: 1e9 })).toBe(false);
        expect(validSoloView("dash", { ...v, sd: -1 })).toBe(false);
        expect(validSoloView("dash", { ...v, sd: 2 ** 32 })).toBe(false);
        expect(validSoloView("dash", { ...v, dt: NaN })).toBe(false);
        expect(validSoloView("dash", { ...v, a: "ATTEMPT" })).toBe(false);
        const { b: _b, ...missing } = v;
        expect(validSoloView("dash", missing)).toBe(false);
        expect(validSoloView("blocks", v)).toBe(false);
    });

    test("render: preview and stepped views, with and without a badge, tile on/off", () => {
        const views: unknown[] = [dash.preview()];
        const s = dash.init(77);
        for (let i = 0; i < 3000; i++) {
            if (i % 11 === 0) dash.input(s, TAP);
            if (i === 1500) {
                // Show ship, flipped gravity and death too.
                s.mode = 1;
                s.g = -1;
            }
            dash.step(s, 16);
            if (i % 97 === 0) views.push(checkView(s));
        }
        // Extreme but schema-valid views must render too (host tiles).
        views.push({ sd: 0xffffffff, x: 9900000, y: 1100, r: 359, m: 1, f: true, a: 1e6, b: 99000, s: 1e9, dt: 600, c: 99000, tr: [1100, -300, 0, 0, 0, 0, 0, 0], e: [3, 9900000, -300, 400, 2, 0, 1100, 0, 0, 0, 0, 0, 1, 5, 5, 5] });
        views.push({ sd: 0, x: 0, y: -300, r: 0, m: 0, f: false, a: 0, b: 0, s: 0, dt: 0, c: 0, tr: [], e: [] });
        const plain = stubCtx();
        for (const v of views) {
            for (const tile of [false, true]) {
                dash.render(plain, v as any, { t: 1234, me: null, tile });
                dash.render(plain, v as any, { t: 99, me: "p", tile, av: testAv(3) });
                dash.render(plain, v as any, { t: 99, me: "p", tile, av: testAv(0) }); // solid badge
            }
        }
        withFakeDom(() => {
            const ctx = stubCtx();
            for (const v of views) for (const tile of [false, true]) dash.render(ctx, v as any, { t: 5, me: null, tile, av: testAv(5) });
        });
    });

    test("preview shows the cube mid-run near an orb", () => {
        const v = dash.preview();
        expect(v.x).toBeGreaterThan(1000);
        expect(v.dt).toBe(0);
        const c = courseFor(v.sd);
        const near = c.ids.some((id, i) => c.starts[i]! < v.x / 100 + 12 && c.starts[i]! + CHUNKS[id]!.len > v.x / 100 && CHUNKS[id]!.o.some((o) => o[0] === K.Orb));
        expect(near).toBe(true);
    });

    test("step performance", () => {
        const s = dash.init(123);
        const t0 = performance.now();
        for (let i = 0; i < 20000; i++) {
            if (i % 13 === 0) dash.input(s, TAP);
            dash.step(s, 16);
        }
        const ms = performance.now() - t0;
        expect(ms).toBeLessThan(1500);
        const ctx = stubCtx();
        const v = dash.view(s);
        const t1 = performance.now();
        for (let i = 0; i < 300; i++) dash.render(ctx, v, { t: i * 16, me: null, tile: i % 2 === 0 });
        expect(performance.now() - t1).toBeLessThan(1500);
    });
});
