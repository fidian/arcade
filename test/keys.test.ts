import { describe, expect, test } from "bun:test";
import {
    BREAK_LIFE,
    HOLD_TOL,
    LIFE_MAX,
    MISS_LIFE,
    St,
    WIN_GOOD,
    WIN_GREAT,
    WIN_PERFECT,
    WRONG_LIFE,
    autoPlay,
    buildChart,
    keys,
    laneAt,
    lookOf,
    type KeysState,
    type Note,
} from "../shared/games/keys/index";
import { track } from "../shared/games/keys/music";
import { MELODIES, PITCHES, SONGS, parseMelody } from "../shared/games/keys/songs";
import { compileTrack, trackSeconds } from "../shared/music";
import { Rng } from "../shared/rng";
import type { Dir, Input } from "../shared/types";
import { matches } from "../server/schema";
import { schema } from "../server/schemas/keys";
import { testAv, withFakeDom } from "./badgeStub";
import { stubCtx } from "./stubCanvas";

const LANES: Dir[] = ["left", "down", "up", "right"];

function checkView(s: KeysState) {
    const v = JSON.parse(JSON.stringify(keys.view(s)));
    if (!matches(schema, v)) throw new Error(`keys view failed schema: ${JSON.stringify(v)}`);
    return v;
}

/** Step to exactly time T. */
function advanceTo(s: KeysState, T: number) {
    while (s.t < T - 1e-9 && !s.dead) keys.step(s, Math.min(50, T - s.t));
}

function firstNote(s: KeysState, pred: (n: Note) => boolean = () => true): Note {
    const n = s.notes.find((x) => x.st === St.Pending && pred(x));
    if (!n) throw new Error("no note");
    return n;
}

const down = (lane: number): Input => ({ k: "dir", d: LANES[lane]!, src: "key" });
const up = (lane: number): Input => ({ k: "dirUp", d: LANES[lane]! });

describe("keys", () => {
    test("songs parse with whole bars and every pitch has a sound", () => {
        expect(SONGS.length).toBeGreaterThanOrEqual(3);
        expect(SONGS.length).toBeLessThanOrEqual(5);
        for (const s of SONGS) expect(() => parseMelody(s)).not.toThrow();
        for (const p of PITCHES) expect(keys.sounds[`n${p}`]).toBeDefined();
        expect(PITCHES.length).toBeLessThanOrEqual(25);
        // Every chart tile (any loop, any seed) plays a pitch with a sound.
        for (let seed = 0; seed < 5; seed++)
            for (let song = 0; song < SONGS.length; song++)
                for (const loop of [0, 3, 12]) for (const n of buildChart(seed, song, loop, 0)) expect(keys.sounds[`n${n.p}`]).toBeDefined();
        for (const k of ["thud", "up", "over"]) expect(keys.sounds[k]).toBeDefined();
    });

    test("charts: one tile at a time, holds end before the next tile, sorted", () => {
        for (let seed = 0; seed < 20; seed++) {
            for (let song = 0; song < SONGS.length; song++) {
                for (const loop of [0, 1, 4, 9, 20]) {
                    const c = buildChart(seed * 977, song, loop, 1000);
                    expect(c.length).toBeGreaterThanOrEqual(MELODIES[song]!.notes.length);
                    for (let i = 1; i < c.length; i++) {
                        const a = c[i - 1]!;
                        const b = c[i]!;
                        expect(b.t).toBeGreaterThan(a.t + a.len + 60); // one finger can play it
                        expect(b.lane).toBeGreaterThanOrEqual(0);
                        expect(b.lane).toBeLessThanOrEqual(3);
                    }
                }
            }
        }
        // Loop 0 is the plain melody; later loops add tiles.
        const plain = buildChart(1, 0, 0, 0).length;
        expect(plain).toBe(MELODIES[0]!.notes.length);
        expect(buildChart(1, 0, 6, 0).length).toBeGreaterThan(plain);
        // Holds come from long melody notes.
        expect(buildChart(1, 3, 0, 0).some((n) => n.len > 0)).toBe(true);
    });

    test("same seed gives the same chart and play; different seeds differ later", () => {
        const a = keys.init(42);
        const b = keys.init(42);
        for (let i = 0; i < 3000; i++) {
            if (i % 37 === 0) {
                keys.input(a, down(i % 4));
                keys.input(b, down(i % 4));
            }
            if (i % 37 === 5) {
                keys.input(a, up(i % 4));
                keys.input(b, up(i % 4));
            }
            keys.step(a, 16 + (i % 5));
            keys.step(b, 16 + (i % 5));
        }
        expect(JSON.stringify(keys.view(a))).toBe(JSON.stringify(keys.view(b)));
        expect(JSON.stringify(buildChart(42, 1, 5, 0))).toBe(JSON.stringify(buildChart(42, 1, 5, 0)));
        let differ = false;
        for (let song = 0; song < SONGS.length && !differ; song++)
            differ = JSON.stringify(buildChart(42, song, 5, 0)) !== JSON.stringify(buildChart(43, song, 5, 0));
        expect(differ).toBe(true);
        // Loop 0 is the same song for everyone (it matches the backing track).
        expect(keys.view(keys.init(1)).sg).toBe(0);
        expect(keys.view(keys.init(999)).sg).toBe(0);
    });

    test("game time follows real elapsed time, whatever the frame rate", () => {
        const a = keys.init(5);
        const b = keys.init(5);
        for (let i = 0; i < 300; i++) keys.step(a, 10);
        for (let i = 0; i < 75; i++) keys.step(b, 40);
        expect(a.t).toBe(3000);
        expect(b.t).toBe(3000);
        expect(keys.view(a).st).toBe(keys.view(b).st);
        // dt is capped at 50 and junk is ignored.
        const c = keys.init(5);
        keys.step(c, 500);
        keys.step(c, NaN);
        keys.step(c, -20);
        expect(c.t).toBe(50);
    });

    test("judgement windows: perfect, great, good, then wrong press", () => {
        for (const [off, j] of [
            [0, 1],
            [WIN_PERFECT, 1],
            [-WIN_PERFECT, 1],
            [WIN_PERFECT + 5, 2],
            [-WIN_GREAT, 2],
            [WIN_GREAT + 5, 3],
            [-WIN_GOOD, 3],
            [WIN_GOOD, 3],
        ] as const) {
            const s = keys.init(7);
            const n = firstNote(s);
            advanceTo(s, n.t + off);
            keys.input(s, down(n.lane));
            expect(s.j).toBe(j);
            expect(s.combo).toBe(1);
            expect(keys.fx(s).map((f) => f.s)).toEqual([`n${n.p}`]);
            expect(n.st === St.Done || n.st === St.Holding).toBe(true);
        }
        // Too early: no tile there, a wrong press (thud, life lost); then it passes and is missed.
        const s = keys.init(7);
        const n = firstNote(s);
        advanceTo(s, n.t - WIN_GOOD - 30);
        keys.input(s, down(n.lane));
        expect(s.j).toBe(4);
        expect(s.life).toBe(LIFE_MAX - WRONG_LIFE);
        expect(keys.fx(s).map((f) => f.s)).toEqual(["thud"]);
        expect(n.st).toBe(St.Pending);
        keys.input(s, up(n.lane));
        advanceTo(s, n.t + WIN_GOOD + 20);
        expect(n.st).toBe(St.Dead);
        expect(s.life).toBe(LIFE_MAX - WRONG_LIFE - MISS_LIFE);
        expect(keys.fx(s).map((f) => f.s)).toContain("thud");
        // Wrong lane at the right time is a wrong press too.
        const w = keys.init(7);
        const m = firstNote(w);
        advanceTo(w, m.t);
        keys.input(w, down((m.lane + 1) % 4));
        expect(w.j).toBe(4);
        expect(m.st).toBe(St.Pending);
    });

    test("scoring and the combo multiplier", () => {
        const s = keys.init(3);
        autoPlay(s, 8000);
        expect(s.misses).toBe(0);
        expect(s.combo).toBeGreaterThanOrEqual(12);
        expect(s.score).toBeGreaterThan(300 * s.combo); // multiplier kicked in after 10
        expect(keys.score(s)).toBe(Math.round(s.score));
        const n = firstNote(s, (x) => x.len === 0 && x.t > s.t + WIN_GOOD + 50);
        advanceTo(s, n.t + WIN_GOOD + 10);
        expect(s.combo).toBe(0);
    });

    test("holds: kept to the end pays, let go early breaks; works with keys and the finger", () => {
        const find = (s: KeysState) => firstNote(s, (x) => x.len > 0);
        // Key held to the end.
        const a = keys.init(11);
        const h = find(a);
        autoPlay(a, h.t - 200); // play everything before it
        expect(a.misses).toBe(0);
        advanceTo(a, h.t);
        keys.input(a, down(h.lane));
        expect(h.st).toBe(St.Holding);
        expect(checkView(a).n.slice(0, 4)).toEqual([h.lane, 0, h.len, 1]);
        const before = a.score;
        advanceTo(a, h.t + h.len + 1);
        expect(h.st).toBe(St.Done);
        expect(a.score).toBeGreaterThan(before);
        keys.input(a, up(h.lane));
        expect(a.combo).toBeGreaterThan(0);
        // Key released halfway: broken.
        const b = keys.init(11);
        const hb = find(b);
        autoPlay(b, hb.t - 200);
        advanceTo(b, hb.t);
        keys.input(b, down(hb.lane));
        advanceTo(b, hb.t + hb.len / 2);
        const life = b.life;
        keys.fx(b);
        keys.input(b, up(hb.lane));
        expect(hb.st).toBe(St.Dead);
        expect(b.combo).toBe(0);
        expect(b.life).toBe(life - BREAK_LIFE);
        expect(keys.fx(b).map((f) => f.s)).toEqual(["thud"]);
        // Released just before the end still counts.
        const c = keys.init(11);
        const hc = find(c);
        autoPlay(c, hc.t - 200);
        advanceTo(c, hc.t);
        keys.input(c, down(hc.lane));
        advanceTo(c, hc.t + hc.len - HOLD_TOL + 10);
        keys.input(c, up(hc.lane));
        expect(hc.st).toBe(St.Done);
        // Finger: trace down in the lane, moves, keep holding, release at the end.
        const x = 140 + 180 * h.lane + 90;
        expect(laneAt(x)).toBe(h.lane);
        const d = keys.init(11);
        const hd = find(d);
        autoPlay(d, hd.t - 200);
        advanceTo(d, hd.t + 10);
        keys.input(d, { k: "trace", x, y: 800, s: 0 });
        expect(hd.st).toBe(St.Holding);
        expect(checkView(d).k).toBe(1 << hd.lane);
        keys.input(d, { k: "trace", x: x + 30, y: 700, s: 1 });
        advanceTo(d, hd.t + hd.len / 2);
        expect(hd.st).toBe(St.Holding);
        // A key release elsewhere does not end a finger hold.
        keys.input(d, up(hd.lane));
        expect(hd.st).toBe(St.Holding);
        keys.input(d, { k: "trace", x: x + 30, y: 700, s: 2 });
        expect(hd.st).toBe(St.Dead);
        expect(checkView(d).k).toBe(0);
    });

    test("touch: finger-down x picks the lane, swipes and taps are ignored", () => {
        expect(laneAt(-50)).toBe(0);
        expect(laneAt(200)).toBe(0);
        expect(laneAt(400)).toBe(1);
        expect(laneAt(600)).toBe(2);
        expect(laneAt(800)).toBe(3);
        expect(laneAt(1200)).toBe(3);
        const s = keys.init(9);
        const n = firstNote(s);
        advanceTo(s, n.t);
        keys.input(s, { k: "tap", x: 500, y: 500 });
        keys.input(s, { k: "act" });
        keys.input(s, { k: "dir", d: LANES[n.lane]!, src: "swipe" });
        expect(n.st).toBe(St.Pending);
        keys.input(s, { k: "trace", x: 140 + 180 * n.lane + 20, y: 820, s: 0 });
        expect(s.j).toBe(1);
        expect(n.st === St.Done || n.st === St.Holding).toBe(true);
    });

    test("perfect play survives a long time, through faster loops", () => {
        for (const seed of [1, 2026, 0xffffffff]) {
            const s = keys.init(seed);
            const songs = new Set<number>();
            let lastLoop = 0;
            let ups = 0;
            for (let i = 0; i < 60; i++) {
                autoPlay(s, 5000);
                const v = checkView(s);
                songs.add(v.sg);
                lastLoop = v.lp;
                ups += keys.fx(s).filter((f) => f.s === "up").length;
            }
            // 5 minutes of play
            expect(keys.over(s)).toBe(false);
            expect(s.misses).toBe(0);
            expect(s.life).toBe(LIFE_MAX);
            expect(lastLoop).toBeGreaterThanOrEqual(7);
            expect(ups).toBe(lastLoop);
            expect(songs.size).toBe(SONGS.length);
            expect(s.best).toBe(s.hits);
            expect(s.notes.length).toBeLessThan(600); // old tiles are dropped
        }
    }, 30_000);

    test("no presses at all ends the game", () => {
        const s = keys.init(4);
        let ms = 0;
        let over = 0;
        while (!keys.over(s) && ms < 60000) {
            keys.step(s, 16);
            ms += 16;
            over += keys.fx(s).filter((f) => f.s === "over").length;
        }
        expect(keys.over(s)).toBe(true);
        expect(ms).toBeLessThan(20000);
        expect(over).toBe(1);
        expect(checkView(s).hp).toBe(0);
        // Nothing changes afterwards.
        const t = s.t;
        keys.input(s, down(0));
        keys.step(s, 16);
        expect(s.t).toBe(t);
        expect(keys.fx(s)).toEqual([]);
    });

    test("view: visible tiles are capped and inside the look-ahead", () => {
        const s = keys.init(8);
        autoPlay(s, 60000);
        const v = checkView(s);
        expect(v.n.length % 4).toBe(0);
        expect(v.n.length).toBeLessThanOrEqual(96);
        for (let i = 0; i < v.n.length; i += 4) expect(v.n[i + 1]).toBeLessThanOrEqual(lookOf(v.lp));
    });

    test("long fuzz: random input, every frame's view passes the schema and stays small", () => {
        let biggest = 0;
        let worstStep = 0;
        expect(matches(schema, JSON.parse(JSON.stringify(keys.preview())))).toBe(true);
        for (let run = 0; run < 24; run++) {
            const rng = new Rng(700 + run);
            const s = keys.init(run * 7919 + (run % 3 ? 0xfffffff0 : 0));
            const good = run % 2 === 0; // half the runs mostly play well, to reach later loops
            for (let i = 0; i < 5000; i++) {
                if (good && rng.next() < 0.97) {
                    autoPlay(s, 16);
                } else {
                    if (rng.next() < 0.2) {
                        const r = rng.next();
                        const d = LANES[rng.int(4)]!;
                        const e: Input =
                            r < 0.3
                                ? { k: "dir", d, src: rng.next() < 0.8 ? "key" : "swipe" }
                                : r < 0.5
                                  ? { k: "dirUp", d }
                                  : r < 0.8
                                    ? { k: "trace", x: rng.range(-100, 1100), y: rng.range(-100, 1100), s: rng.int(3) as 0 | 1 | 2 }
                                    : r < 0.9
                                      ? { k: "tap", x: rng.int(1000), y: rng.int(1000) }
                                      : { k: "stick", a: rng.range(-3, 3), m: rng.next() };
                        keys.input(s, e);
                    }
                    const t0 = performance.now();
                    keys.step(s, rng.int(51));
                    worstStep = Math.max(worstStep, performance.now() - t0);
                }
                keys.fx(s);
                const v = checkView(s);
                biggest = Math.max(biggest, JSON.stringify(v).length);
            }
        }
        expect(biggest).toBeLessThan(1000);
        expect(worstStep).toBeLessThan(20);
    }, 60_000);

    test("schema rejects tampered views", () => {
        const v = checkView(keys.init(1));
        expect(matches(schema, v)).toBe(true);
        expect(matches(schema, { ...v, extra: 1 })).toBe(false);
        expect(matches(schema, { ...v, n: new Array(100).fill(0) })).toBe(false);
        expect(matches(schema, { ...v, n: [0, 1e6, 0, 0] })).toBe(false);
        expect(matches(schema, { ...v, sg: 9 })).toBe(false);
        expect(matches(schema, { ...v, hp: 101 })).toBe(false);
        expect(matches(schema, { ...v, j: 5 })).toBe(false);
        expect(matches(schema, { ...v, k: 16 })).toBe(false);
        expect(matches(schema, { ...v, st: 0.5 })).toBe(false);
        expect(matches(schema, { ...v, s: -1 })).toBe(false);
        const { c: _c, ...missing } = v;
        expect(matches(schema, missing)).toBe(false);
    });

    test("render: preview, played, extreme and junk views, with and without a badge", () => {
        const views: unknown[] = [keys.preview()];
        const s = keys.init(77);
        for (let i = 0; i < 40; i++) {
            autoPlay(s, 1500);
            views.push(checkView(s));
            if (i === 20) keys.input(s, down(0)); // a wrong press
        }
        const dead = keys.init(5);
        while (!keys.over(dead)) keys.step(dead, 50);
        views.push(checkView(dead));
        views.push({ sg: 3, lp: 9999, st: 60000, n: new Array(96).fill(4000), hp: 100, c: 1e6, s: 1e9, j: 4, jl: 3, jt: 0, k: 15 });
        views.push({ sg: 0, lp: 0, st: -4000, n: new Array(96).fill(-300), hp: 0, c: 0, s: 0, j: 1, jl: 0, jt: 600, k: 0 });
        views.push({ sg: 99, lp: NaN, st: "x", n: null, hp: -5, c: Infinity, s: undefined, j: 7, jl: -2, jt: 1e9, k: 255 });
        const plain = stubCtx();
        for (const v of views) {
            for (const tile of [false, true]) {
                keys.render(plain, v as any, { t: 1234, me: null, tile });
                keys.render(plain, v as any, { t: 99, me: "p", tile, av: testAv(3) });
                keys.render(plain, v as any, { t: 99, me: "nobody", tile, av: testAv(0) }); // solid badge
            }
        }
        withFakeDom(() => {
            const ctx = stubCtx();
            for (const v of views) for (const tile of [false, true]) keys.render(ctx, v as any, { t: 5, me: null, tile, av: testAv(5) });
        });
    });

    test("preview is a lively mid-song view", () => {
        const v = keys.preview();
        expect(v.n.length).toBeGreaterThanOrEqual(20);
        expect(v.lp).toBeGreaterThan(0);
        expect(v.c).toBeGreaterThan(5);
        expect(v.hp).toBe(100);
        expect(v.st).toBeGreaterThan(0);
    });

    test("backing track compiles, matches the first song's tempo, and stays quiet", () => {
        const c = compileTrack(track);
        const secs = trackSeconds(c);
        expect(secs).toBeGreaterThanOrEqual(15);
        expect(secs).toBeLessThanOrEqual(40);
        expect(track.bpm).toBe(SONGS[0]!.bpm);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol!).toBeLessThanOrEqual(0.2);
    });

    test("performance: stepping and rendering are cheap", () => {
        const s = keys.init(123);
        const t0 = performance.now();
        autoPlay(s, 20000 * 16);
        expect(performance.now() - t0).toBeLessThan(2000);
        const ctx = stubCtx();
        const v = keys.view(s);
        const t1 = performance.now();
        for (let i = 0; i < 300; i++) keys.render(ctx, v, { t: i * 16, me: null, tile: i % 2 === 0 });
        expect(performance.now() - t1).toBeLessThan(1500);
    });
});
