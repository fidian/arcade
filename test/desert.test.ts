import { describe, expect, test } from "bun:test";
import {
    DEATH_MS,
    MOTH_B,
    O,
    PER_POINT,
    SWIPE_DUCK,
    V0,
    VMAX,
    courseFor,
    desert,
    extend,
    fixedCourse,
    initOn,
    initState,
    minGap,
    nightness,
    obsAt,
    speedAt,
    widthOf,
    type DesertState,
    type DesertView,
} from "../shared/games/desert/index";
import { track } from "../shared/games/desert/music";
import { schema } from "../server/schemas/desert";
import { matches } from "../server/schema";
import { compileTrack, trackSeconds } from "../shared/music";
import { Rng } from "../shared/rng";
import type { Input } from "../shared/types";
import { testAv, withFakeDom } from "./badgeStub";
import { stubCtx } from "./stubCanvas";

const FRAME = 1000 / 60;
const UP: Input = { k: "dir", d: "up", src: "key" };
const UPR: Input = { k: "dirUp", d: "up" };
const DN: Input = { k: "dir", d: "down", src: "key" };
const DNR: Input = { k: "dirUp", d: "down" };
const ACT: Input = { k: "act" };

function run(s: DesertState, ms: number, dt = FRAME) {
    for (let t = 0; t < ms && !s.dead; t += dt) desert.step(s, dt);
}

/** Step until the distance reaches `d` (or the player crashes). */
function runTo(s: DesertState, d: number) {
    for (let i = 0; i < 100000 && s.d < d && !s.dead; i++) desert.step(s, 4);
}

/** Highest point of a jump started now. */
function apex(s: DesertState, releaseAfterMs: number | null): number {
    let top = 0;
    for (let t = 0; t < 1500; t += FRAME) {
        if (releaseAfterMs !== null && t >= releaseAfterMs && s.upKey) desert.input(s, UPR);
        desert.step(s, FRAME);
        top = Math.max(top, s.y);
    }
    return top;
}

function checkView(s: DesertState): DesertView {
    const v = JSON.parse(JSON.stringify(desert.view(s)));
    if (!matches(schema, v)) throw new Error(`desert view failed schema: ${JSON.stringify(v)}`);
    return v;
}

const fxNames = (s: DesertState) => desert.fx(s).map((f) => f.s);
const open = () => initOn(fixedCourse([]));

// ------------------------------------------------------------------ solver bot

const clone = (s: DesertState): DesertState => ({ ...s, fx: [] });
interface Plan {
    pre: Input[];
    hold: number; // seconds before Up is let go
}
const PLANS: Plan[] = [
    { pre: [], hold: 0 }, // keep doing what we do
    { pre: [UPR, DNR], hold: 0 }, // stand and run
    { pre: [UPR, DN], hold: 0 }, // duck (or drop)
    { pre: [DNR, UP], hold: 0 }, // short hop
    { pre: [DNR, UP], hold: 0.1 },
    { pre: [DNR, UP], hold: 0.3 }, // full jump
];

/** End of the first obstacle still ahead of the player. */
function nextEnd(s: DesertState): number {
    const c = s.course;
    extend(c, s.d);
    for (let i = obsAt(c, s.d - 200); i < c.x.length; i++) {
        const e = c.x[i]! + widthOf(c.k[i]!, c.n[i]!);
        if (e > s.d) return e;
    }
    return s.d + 2000;
}

/** Frames survived following a plan (Infinity once past `end`). */
function sim(s0: DesertState, p: Plan, upLeft: number, end: number): number {
    const s = clone(s0);
    for (const e of p.pre) desert.input(s, e);
    let hold = p.pre.length ? p.hold : upLeft;
    for (let f = 0; f < 400; f++) {
        if (hold <= 0 && s.upKey) desert.input(s, UPR);
        desert.step(s, FRAME);
        hold -= FRAME / 1000;
        if (s.dead) return f;
        if (s.d > end + 12) return Infinity;
    }
    return Infinity;
}

/**
 * A keyboard-only solver. Each frame it checks whether carrying on clears the next
 * obstacle; if not, it takes the first plan that does (stand, duck, short / mid / full
 * jump), waiting while none does yet. It only uses moves a player has.
 */
function makeBot() {
    let upLeft = 0;
    const stats = { jumps: 0, ducks: 0 };
    const play = (s: DesertState) => {
        if (!s.dead) {
            const end = nextEnd(s);
            const keep = sim(s, PLANS[0]!, upLeft, end);
            if (keep !== Infinity) {
                let best = -1;
                let bestT = keep;
                for (let i = 1; i < PLANS.length; i++) {
                    const t = sim(s, PLANS[i]!, upLeft, end);
                    if (t > bestT) {
                        bestT = t;
                        best = i;
                    }
                    if (t === Infinity) break;
                }
                if (best > 0 && (bestT === Infinity || keep <= 2)) {
                    for (const e of PLANS[best]!.pre) desert.input(s, e);
                    upLeft = PLANS[best]!.hold;
                    if (best === 2) stats.ducks++;
                    if (best >= 3) stats.jumps++;
                }
            }
        }
        if (upLeft <= 0 && s.upKey) desert.input(s, UPR);
        upLeft -= FRAME / 1000;
        desert.step(s, FRAME);
    };
    return { play, stats };
}

// ------------------------------------------------------------------ tests

describe("desert", () => {
    test("same seed gives the same desert; different seeds differ", () => {
        const a = initState(42);
        const b = courseFor(42);
        extend(a.course, 50000);
        expect(b.x.slice(0, 40)).toEqual(a.course.x.slice(0, 40));
        const c = initState(43);
        extend(c.course, 50000);
        expect(c.course.k.slice(0, 40)).not.toEqual(a.course.k.slice(0, 40));
        // Identical play gives identical views, whatever the frame timing.
        const sa = initState(7);
        const sb = initState(7);
        for (let i = 0; i < 600; i++) {
            if (i % 37 === 0) {
                desert.input(sa, ACT);
                desert.input(sb, ACT);
            }
            desert.step(sa, 16 + (i % 7));
            desert.step(sb, 16 + (i % 7));
        }
        expect(JSON.stringify(desert.view(sa))).toBe(JSON.stringify(desert.view(sb)));
    });

    test("physics is frame-rate independent", () => {
        const a = open();
        const b = open();
        desert.input(a, ACT);
        desert.input(b, ACT);
        run(a, 1200, 10);
        run(b, 1200, 40);
        expect(a.d).toBeCloseTo(b.d, 5);
        expect(a.y).toBeCloseTo(b.y, 5);
    });

    test("constant run with speed rising over distance to a cap", () => {
        expect(speedAt(0)).toBe(V0);
        expect(speedAt(50000)).toBeGreaterThan(V0);
        expect(speedAt(1e7)).toBe(VMAX);
        const s = open();
        run(s, 1000);
        expect(s.d).toBeGreaterThan(V0 * 0.98);
        expect(s.d).toBeLessThan(V0 * 1.02);
        expect(checkView(s).v).toBe(Math.round(speedAt(s.d)));
    });

    test("Up jumps; holding it jumps higher; Space gives a medium jump", () => {
        const tap = open();
        desert.input(tap, UP);
        const low = apex(tap, 0);
        const held = open();
        desert.input(held, UP);
        const high = apex(held, null);
        const sp = open();
        desert.input(sp, ACT);
        const mid = apex(sp, null);
        expect(low).toBeGreaterThan(95); // clears the tallest cactus
        expect(high).toBeGreaterThan(low + 60);
        expect(mid).toBeGreaterThan(low);
        expect(mid).toBeLessThan(high);
        expect(held.y).toBe(0); // landed again
        // A press just before landing is remembered.
        const s = open();
        desert.input(s, ACT);
        for (let i = 0; i < 300 && !(s.vy < 0 && s.y < 20); i++) desert.step(s, 4);
        desert.input(s, ACT);
        fxNames(s);
        run(s, 150);
        expect(fxNames(s)).toContain("jump");
        expect(s.y).toBeGreaterThan(0);
    });

    test("Down ducks until released; a swipe down ducks for a while; Down mid-air drops fast", () => {
        const s = open();
        desert.input(s, DN);
        run(s, 50);
        expect(checkView(s).k).toBe(true);
        run(s, 1000);
        expect(s.duck).toBe(true);
        desert.input(s, DNR);
        run(s, 20);
        expect(checkView(s).k).toBe(false);

        const w = open();
        desert.input(w, { k: "dir", d: "down", src: "swipe" });
        run(w, 100);
        expect(w.duck).toBe(true);
        run(w, SWIPE_DUCK * 1000);
        expect(w.duck).toBe(false);

        const normal = open();
        const fast = open();
        desert.input(normal, UP);
        desert.input(fast, UP);
        let tn = 0;
        let tf = 0;
        for (let i = 0; i < 200; i++) {
            if (i === 15) desert.input(fast, DN);
            desert.step(normal, 4);
            desert.step(fast, 4);
            if (!tn && normal.ground && i > 2) tn = i;
            if (!tf && fast.ground && i > 2) tf = i;
        }
        expect(tf).toBeGreaterThan(0);
        expect(tf).toBeLessThan(tn - 10);
        expect(fast.duck).toBe(true); // keeps ducking after the drop while Down is held
    });

    test("touch: press jumps, long press goes higher, drag down ducks, tap's act is not a second jump", () => {
        // Quick tap: press + release, then the client's tap + act.
        const t = open();
        desert.input(t, { k: "trace", x: 500, y: 500, s: 0 });
        desert.step(t, 30);
        desert.input(t, { k: "trace", x: 500, y: 500, s: 2 });
        desert.input(t, { k: "tap", x: 500, y: 500 });
        desert.input(t, ACT);
        let jumps = 0;
        let top = 0;
        for (let i = 0; i < 120; i++) {
            desert.step(t, FRAME);
            jumps += fxNames(t).filter((f) => f === "jump").length;
            top = Math.max(top, t.y);
        }
        expect(jumps).toBe(1);
        expect(top).toBeGreaterThan(95);

        // Long press: higher.
        const l = open();
        desert.input(l, { k: "trace", x: 500, y: 500, s: 0 });
        let topL = 0;
        for (let i = 0; i < 90; i++) {
            if (i === 40) desert.input(l, { k: "trace", x: 500, y: 500, s: 2 });
            desert.step(l, FRAME);
            topL = Math.max(topL, l.y);
        }
        expect(topL).toBeGreaterThan(top + 40);

        // Drag down: ducks, no jump, stands soon after the finger lifts.
        const d = open();
        desert.input(d, { k: "trace", x: 500, y: 500, s: 0 });
        desert.input(d, { k: "trace", x: 500, y: 560, s: 1 });
        desert.input(d, { k: "dir", d: "down", src: "swipe" });
        run(d, 1500);
        expect(d.duck).toBe(true);
        expect(d.y).toBe(0);
        expect(fxNames(d)).not.toContain("jump");
        desert.input(d, { k: "trace", x: 500, y: 560, s: 2 });
        run(d, 200);
        expect(d.duck).toBe(false);

        // Swipe up jumps at once.
        const u = open();
        desert.input(u, { k: "trace", x: 500, y: 500, s: 0 });
        desert.input(u, { k: "trace", x: 500, y: 440, s: 1 });
        desert.step(u, FRAME);
        expect(u.y).toBeGreaterThan(0);
    });

    test("cacti must be jumped; moths: duck the mid ones, jump the low ones, run under the high ones", () => {
        const at = 700;
        const runPast = (k: number, n: number, act: (s: DesertState) => void) => {
            const s = initOn(fixedCourse([[at, k, n]]));
            runTo(s, at - 140);
            act(s);
            runTo(s, at + 200);
            return s;
        };
        const nothing = () => {};
        const duck = (s: DesertState) => desert.input(s, DN);
        const jump = (s: DesertState) => {
            desert.input(s, UP);
        };
        const jumpFull = (s: DesertState) => {
            runTo(s, at - 260);
            desert.input(s, UP);
        };
        expect(runPast(O.Small, 1, nothing).dead).toBeGreaterThan(0);
        expect(runPast(O.Small, 1, jump).dead).toBe(0);
        expect(runPast(O.Big, 1, duck).dead).toBeGreaterThan(0);
        expect(runPast(O.Big, 3, jumpFull).dead).toBe(0);
        expect(runPast(O.MothLow, 1, nothing).dead).toBeGreaterThan(0);
        expect(runPast(O.MothLow, 1, duck).dead).toBeGreaterThan(0);
        expect(runPast(O.MothLow, 1, jump).dead).toBe(0);
        expect(runPast(O.MothMid, 1, nothing).dead).toBeGreaterThan(0);
        expect(runPast(O.MothMid, 1, duck).dead).toBe(0);
        expect(runPast(O.MothHigh, 1, nothing).dead).toBe(0);
        expect(runPast(O.MothHigh, 1, duck).dead).toBe(0);
        expect(MOTH_B.length).toBe(3);
    });

    test("score is distance; every 100 points chimes", () => {
        const s = open();
        let chimes = 0;
        for (let i = 0; i < 60 * 30; i++) {
            desert.step(s, FRAME);
            chimes += fxNames(s).filter((f) => f === "chime").length;
        }
        const sc = desert.score(s);
        expect(sc).toBe(Math.floor(s.d / PER_POINT));
        expect(checkView(s).s).toBe(sc);
        expect(chimes).toBe(Math.floor(sc / 100));
        expect(sc).toBeGreaterThan(300);
    });

    test("a collision ends the run after the crash animation", () => {
        const s = initOn(fixedCourse([[600, O.Big, 2]]));
        runTo(s, 2000);
        expect(s.dead).toBeGreaterThan(0);
        expect(fxNames(s)).toContain("crash");
        expect(desert.over(s)).toBe(false);
        const d = s.d;
        desert.input(s, ACT);
        run(s, DEATH_MS + 100);
        for (let i = 0; i < 80; i++) desert.step(s, FRAME);
        expect(desert.over(s)).toBe(true);
        expect(s.d).toBe(d);
        expect(s.y).toBe(0);
        expect(checkView(s).dt).toBe(DEATH_MS);
        // A run that does nothing crashes into the first cactus.
        const idle = initState(5);
        run(idle, 10000);
        expect(idle.dead).toBeGreaterThan(0);
    });

    test("gaps always leave room for a jump or duck at the speed there", () => {
        for (let seed = 1; seed <= 200; seed++) {
            const c = courseFor(seed * 104729);
            extend(c, 300000);
            for (let i = 1; i < c.x.length; i++) {
                const gap = c.x[i]! - (c.x[i - 1]! + widthOf(c.k[i - 1]!, c.n[i - 1]!));
                expect(gap).toBeGreaterThanOrEqual(minGap(speedAt(c.x[i]!)));
            }
            // Moths only once things are under way; big triple clumps only when fast enough to clear.
            expect(c.k.slice(0, 3).every((k) => k <= O.Big)).toBe(true);
            for (let i = 0; i < c.x.length; i++) if (c.k[i] === O.Big && c.n[i] === 3) expect(speedAt(c.x[i]!)).toBeGreaterThan(640);
        }
    });

    test("a solver bot survives past top speed on many seeds", () => {
        const FRAMES = 60 * 170; // 170 s: top speed is reached after ~153 s
        let ducks = 0;
        let jumps = 0;
        for (let k = 1; k <= 12; k++) {
            const seed = (k * 2654435761) >>> 0;
            const s = initState(seed);
            const bot = makeBot();
            for (let f = 0; f < FRAMES && !s.dead; f++) bot.play(s);
            if (s.dead) throw new Error(`bot crashed on seed ${seed} at distance ${Math.round(s.d)}`);
            expect(speedAt(s.d)).toBe(VMAX);
            ducks += bot.stats.ducks;
            jumps += bot.stats.jumps;
        }
        expect(ducks).toBeGreaterThan(20);
        expect(jumps).toBeGreaterThan(500);
    }, 60_000);

    test("day and night alternate", () => {
        expect(nightness(100)).toBe(0);
        expect(nightness(700)).toBe(1);
        expect(nightness(900)).toBe(0);
        for (let s = 0; s < 3000; s++) {
            const n = nightness(s);
            expect(n).toBeGreaterThanOrEqual(0);
            expect(n).toBeLessThanOrEqual(1);
        }
    });

    test("random-input fuzz: every frame's view fits the schema, nothing NaN, small and fast", () => {
        const views: DesertView[] = [];
        let worst = 0;
        let maxBytes = 0;
        for (let seed = 1; seed <= 40; seed++) {
            const r = new Rng(seed * 31);
            const s = initState(seed * 7777);
            for (let f = 0; f < 2500; f++) {
                const roll = r.next();
                if (roll < 0.04) desert.input(s, ACT);
                else if (roll < 0.06) desert.input(s, r.next() < 0.5 ? UP : UPR);
                else if (roll < 0.08) desert.input(s, r.next() < 0.5 ? DN : DNR);
                else if (roll < 0.1) desert.input(s, { k: "dir", d: r.pick(["up", "down", "left", "right"] as const), src: "swipe" });
                else if (roll < 0.14) desert.input(s, { k: "trace", x: r.range(-100, 1100), y: r.range(-100, 1100), s: r.pick([0, 1, 2] as const) });
                else if (roll < 0.15) desert.input(s, { k: "stick", a: r.range(-4, 4), m: r.next() });
                else if (roll < 0.16) desert.input(s, { k: "act2" });
                else if (roll < 0.165) desert.input(s, { k: "flick", d: "down" });
                // Sometimes survive longer by not touching anything near obstacles.
                const t0 = performance.now();
                desert.step(s, r.next() < 0.05 ? 50 : 8 + r.next() * 30);
                worst = Math.max(worst, performance.now() - t0);
                desert.fx(s);
                const v = checkView(s);
                for (const x of Object.values(v)) if (typeof x === "number") expect(Number.isFinite(x)).toBe(true);
                maxBytes = Math.max(maxBytes, JSON.stringify(v).length);
                if (f % 97 === 0) views.push(v);
                if (desert.over(s)) break;
            }
        }
        // Long runs (bot) also fit the schema at high speed and distance.
        const s = initState(99);
        const bot = makeBot();
        for (let f = 0; f < 60 * 170; f++) {
            bot.play(s);
            if (f % 30 === 0) views.push(checkView(s));
        }
        expect(maxBytes).toBeLessThan(150);
        expect(worst).toBeLessThan(20);
        // Odd but in-schema extremes.
        views.push({ sd: 0xffffffff, d: 4_000_000, y: 400, k: true, v: 900, s: 100000, dt: 1000 });
        views.push({ sd: 0, d: 0, y: 0, k: false, v: 460, s: 0, dt: 0 });
        for (const v of views.slice(-2)) expect(matches(schema, v)).toBe(true);
        renderAll(views);
    }, 60_000);

    test("preview is a valid mid-game view", () => {
        const v = desert.preview();
        expect(matches(schema, JSON.parse(JSON.stringify(v)))).toBe(true);
        expect(v.y).toBeGreaterThan(0);
        expect(v.s).toBeGreaterThan(100);
    });

    test("render handles previews, fuzzed and broken views with every badge kind", () => {
        renderAll([desert.preview()]);
        const bad = [
            { sd: NaN, d: Infinity, y: -5, k: "x", v: null, s: -1, dt: 1e9 },
            {},
            { sd: 1, d: 1e12, y: 1e9, k: true, v: 1, s: 1e12, dt: -1 },
        ] as unknown as DesertView[];
        renderAll(bad);
    });

    test("music track compiles to a 15-40 s loop within limits", () => {
        const c = compileTrack(track);
        const secs = trackSeconds(c);
        expect(secs).toBeGreaterThanOrEqual(15);
        expect(secs).toBeLessThanOrEqual(40);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
    });
});

function renderAll(views: DesertView[]) {
    const badges = [undefined, testAv(3), { bg: 4, fg: 4, pat: 0 }];
    withFakeDom(() => {
        for (const v of views)
            for (const av of badges)
                for (const tile of [false, true])
                    for (const me of [null, "me", "nobody"]) {
                        const ctx = stubCtx();
                        const t0 = performance.now();
                        desert.render(ctx, v, { t: 12345, me, tile, ...(av ? { av } : {}) });
                        expect(performance.now() - t0).toBeLessThan(50);
                    }
    });
    // And without a DOM (plain colors).
    desert.render(stubCtx(), views[0]!, { t: 0, me: null, tile: false, av: testAv(1) });
}
