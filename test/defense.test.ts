import { describe, expect, test } from "bun:test";
import { AMMO, BASE_X, CITY_X, defense, fire, mult, Ph, type DefenseState, type Enemy } from "../shared/games/defense/index";
import { validSoloView } from "../server/views";
import { testAv, withFakeDom } from "./badgeStub";
import { stubCtx } from "./stubCanvas";

function toPlay(s: DefenseState) {
    for (let i = 0; i < 200 && s.ph !== Ph.Play; i++) defense.step(s, 50);
    expect(s.ph).toBe(Ph.Play);
}

function run(s: DefenseState, ms: number, dt = 20) {
    for (let t = 0; t < ms; t += dt) defense.step(s, dt);
}

function enemy(over: Partial<Enemy>): Enemy {
    return { x0: 500, y0: 0, x: 500, y: 300, tx: 500, ty: 890, vx: 0, vy: 60, sp: 60, k: 0, split: 0, drops: 0, dropT: 0, ...over };
}

/** Round-trip like the network does, then check the schema. */
function checkView(s: DefenseState) {
    const v = JSON.parse(JSON.stringify(defense.view(s)));
    if (!validSoloView("defense", v)) throw new Error(`defense view failed schema: ${JSON.stringify(v).slice(0, 500)}`);
    return v;
}

/** A decent auto-player: taps just ahead of the lowest incoming threat it hasn't shot at yet. */
function autoPlay(s: DefenseState, shot: Set<Enemy>) {
    const targets = s.enemies.filter((e) => !shot.has(e) && e.y > 80).sort((a, b) => b.y - a.y);
    const e = targets[0];
    if (!e) return;
    shot.add(e);
    const lead = 0.45;
    defense.input(s, { k: "tap", x: e.x + e.vx * lead, y: e.y + e.vy * lead });
    defense.input(s, { k: "act" });
}

describe("defense", () => {
    test("waves are identical for the same seed", () => {
        const a = defense.init(42);
        const b = defense.init(42);
        expect(a.queue).toEqual(b.queue);
        run(a, 8000);
        run(b, 8000);
        expect(JSON.stringify(defense.view(a))).toBe(JSON.stringify(defense.view(b)));
        expect(a.enemies.length).toBeGreaterThan(0);
        const c = defense.init(43);
        run(c, 8000);
        expect(JSON.stringify(defense.view(c))).not.toBe(JSON.stringify(defense.view(a)));
    });

    test("starts with six cities, three full bases, and a wave intro", () => {
        const s = defense.init(1);
        expect(s.cities).toEqual([true, true, true, true, true, true]);
        expect(s.ammo).toEqual([AMMO, AMMO, AMMO]);
        expect(s.ph).toBe(Ph.Intro);
        expect(defense.fx(s).map((f) => f.s)).toContain("wave");
        // No firing during the intro.
        defense.input(s, { k: "tap", x: 500, y: 400 });
        expect(s.missiles.length).toBe(0);
        toPlay(s);
    });

    test("a tap fires from the nearest base with ammo; act after tap does not double-fire", () => {
        const s = defense.init(1);
        toPlay(s);
        defense.input(s, { k: "tap", x: 100, y: 400 });
        defense.input(s, { k: "act" });
        expect(s.missiles.length).toBe(1);
        expect(s.missiles[0]!.sx).toBe(BASE_X[0]!);
        expect(s.ammo).toEqual([AMMO - 1, AMMO, AMMO]);
        expect(s.cx).toBe(100);
        expect(defense.fx(s).map((f) => f.s)).toContain("launch");
        defense.input(s, { k: "tap", x: 900, y: 400 });
        expect(s.missiles[1]!.sx).toBe(BASE_X[2]!);
        defense.input(s, { k: "tap", x: 520, y: 400 });
        expect(s.missiles[2]!.sx).toBe(BASE_X[1]!);
        // Empty left base: the next nearest one fires.
        s.ammo[0] = 0;
        defense.input(s, { k: "tap", x: 60, y: 300 });
        expect(s.missiles[3]!.sx).toBe(BASE_X[1]!);
        // Destroyed base too.
        s.ammo = [-1, 0, 0];
        s.missiles = [];
        defense.input(s, { k: "tap", x: 60, y: 300 });
        expect(s.missiles.length).toBe(0);
        expect(defense.fx(s).map((f) => f.s)).toContain("empty");
    });

    test("keyboard: arrows/stick move the crosshair, Space fires, Shift picks a base", () => {
        const s = defense.init(1);
        toPlay(s);
        const x0 = s.cx;
        defense.input(s, { k: "dir", d: "left", src: "key" });
        expect(s.cx).toBeLessThan(x0);
        defense.input(s, { k: "stick", a: 0, m: 1 });
        const x1 = s.cx;
        defense.step(s, 50);
        expect(s.cx).toBeGreaterThan(x1 + 30);
        defense.input(s, { k: "stick", a: 0, m: 0 });
        defense.input(s, { k: "stick", a: -Math.PI / 2, m: 1 });
        run(s, 2000);
        expect(s.cy).toBe(0);
        defense.input(s, { k: "stick", a: 0, m: 0 });
        s.cx = 100;
        s.cy = 300;
        defense.input(s, { k: "act2" });
        defense.input(s, { k: "act2" });
        defense.input(s, { k: "act2" });
        expect(s.sb).toBe(2); // right base, even when aiming left
        defense.input(s, { k: "act" });
        expect(s.missiles.at(-1)!.sx).toBe(BASE_X[2]!);
        defense.input(s, { k: "act2" });
        expect(s.sb).toBe(-1);
        defense.input(s, { k: "act" });
        expect(s.missiles.at(-1)!.sx).toBe(BASE_X[0]!);
    });

    test("counter-missiles fly to the target and blast; blasts destroy warheads and chain", () => {
        const s = defense.init(5);
        toPlay(s);
        s.queue = [];
        s.enemies = [enemy({ x: 400, y: 400, vy: 0 }), enemy({ x: 440, y: 400, vy: 0 }), enemy({ x: 480, y: 400, vy: 0 }), enemy({ x: 800, y: 400, vy: 0 })];
        expect(fire(s, 400, 400)).toBe(true);
        defense.fx(s);
        run(s, 1500);
        // The blast at 400 reaches 440, whose blast reaches 480: a chain of three.
        expect(s.enemies.length).toBe(1);
        expect(s.enemies[0]!.x).toBe(800);
        expect(s.score).toBe(3 * 25 * mult(1));
        expect(defense.fx(s).map((f) => f.s)).toContain("blast");
    });

    test("warheads destroy cities and bases on impact", () => {
        const s = defense.init(5);
        toPlay(s);
        s.queue = [];
        s.enemies = [enemy({ x: CITY_X[0]!, y: 880, vy: 300 }), enemy({ x: BASE_X[1]!, y: 880, vy: 300 })];
        run(s, 200);
        expect(s.cities[0]).toBe(false);
        expect(s.cities.slice(1).every(Boolean)).toBe(true);
        expect(s.ammo[1]).toBe(-1);
        expect(defense.fx(s).map((f) => f.s)).toContain("city");
        expect(defense.view(s).c).toBe(0b111110);
    });

    test("wave end: bonus for ammo and cities, then the next wave restores bases", () => {
        const s = defense.init(9);
        toPlay(s);
        s.queue = [];
        s.enemies = [];
        s.cities = [true, false, true, true, false, true];
        s.ammo = [3, -1, 2];
        run(s, 100);
        expect(s.ph).toBe(Ph.Tally);
        expect(defense.view(s).tb.length).toBe(3);
        run(s, 6000);
        // 5 missiles * 5 + 4 cities * 100 at multiplier 1
        expect(s.score).toBe(5 * 5 + 4 * 100);
        expect(s.wave).toBe(2);
        expect(s.ammo).toEqual([AMMO, AMMO, AMMO]);
        expect(s.cities.filter(Boolean).length).toBe(4);
        expect(defense.fx(s).map((f) => f.s)).toEqual(expect.arrayContaining(["bonus", "wave"]));
    });

    test("later waves are bigger and faster, with splitters, bombers and smart warheads", () => {
        const s = defense.init(3);
        const n1 = s.queue.length;
        s.wave = 7;
        s.ph = Ph.Tally;
        s.tally.done = true;
        s.tally.tick = -5000;
        defense.step(s, 50);
        expect(s.wave).toBe(8);
        expect(s.queue.length).toBeGreaterThan(n1);
        const kinds = new Set(s.queue.map((q) => q.k));
        expect(kinds.has(2)).toBe(true);
        expect(kinds.has(3)).toBe(true);
        expect(mult(8)).toBe(4);
        toPlay(s);
        run(s, 6000);
        expect(s.enemies.some((e) => e.k === 1 || e.k === 2 || e.k === 3) || s.enemies.length > 3).toBe(true);
    });

    test("a splitter splits into more warheads", () => {
        const s = defense.init(11);
        toPlay(s);
        s.queue = [];
        s.enemies = [enemy({ k: 1, y: 390, split: 400, vy: 100 })];
        run(s, 200);
        expect(s.enemies.length).toBeGreaterThanOrEqual(2);
        expect(s.enemies.every((e) => e.k === 0)).toBe(true);
    });

    test("bonus city every 10000 points rebuilds a city after the wave", () => {
        const s = defense.init(2);
        toPlay(s);
        s.queue = [];
        s.enemies = [];
        s.score = 9990;
        s.cities = [false, false, false, false, false, true];
        run(s, 8000);
        expect(s.spare).toBe(0);
        expect(s.cities.filter(Boolean).length).toBe(2);
    });

    test("game over when the last city falls", () => {
        const s = defense.init(2);
        toPlay(s);
        s.queue = [];
        s.cities = [false, false, false, false, false, true];
        s.enemies = [enemy({ x: CITY_X[5]!, y: 880, vy: 300 }), enemy({ x: 100, y: 200 })];
        run(s, 100);
        expect(defense.over(s)).toBe(true);
        expect(defense.fx(s).map((f) => f.s)).toContain("over");
        const sc = s.score;
        defense.input(s, { k: "tap", x: 100, y: 200 });
        run(s, 2000);
        expect(s.missiles.length).toBe(0);
        expect(s.score).toBe(sc);
        expect(checkView(s).ph).toBe(Ph.Over);
    });

    test("idle player eventually loses", () => {
        const s = defense.init(7);
        for (let i = 0; i < 40000 && !defense.over(s); i++) defense.step(s, 50);
        expect(defense.over(s)).toBe(true);
    });

    test("long auto-played games: every view passes the schema and stays small", () => {
        let biggest = 0;
        let total = 0;
        let count = 0;
        let bestWave = 0;
        for (let run = 0; run < 6; run++) {
            const s = defense.init(1000 + run * 31);
            const shot = new Set<Enemy>();
            for (let i = 0; i < 30000 && !defense.over(s); i++) {
                if (i % (6 + run) === 0) autoPlay(s, shot);
                if (run % 2 && i % 97 === 0) defense.input(s, { k: "act2" });
                if (run === 5 && i % 13 === 0) defense.input(s, { k: "act" }); // spam
                defense.step(s, 16 + ((i * 7) % 35));
                defense.fx(s);
                const v = checkView(s);
                const len = JSON.stringify(v).length;
                biggest = Math.max(biggest, len);
                total += len;
                count++;
            }
            bestWave = Math.max(bestWave, s.wave);
            checkView(s);
        }
        expect(bestWave).toBeGreaterThanOrEqual(4);
        expect(biggest).toBeLessThan(8000);
        expect(total / count).toBeLessThan(2000);
        console.log(`defense view: avg ${Math.round(total / count)} B, max ${biggest} B, best wave ${bestWave}`);
    });

    test("schema rejects tampered views", () => {
        const v = JSON.parse(JSON.stringify(defense.preview()));
        expect(validSoloView("defense", v)).toBe(true);
        expect(validSoloView("defense", { ...v, s: "HELLO" })).toBe(false);
        expect(validSoloView("defense", { ...v, extra: 1 })).toBe(false);
        expect(validSoloView("defense", { ...v, e: new Array(1000).fill(1) })).toBe(false);
        expect(validSoloView("defense", { ...v, b: [1, 2, 1e9, 0] })).toBe(false);
        expect(validSoloView("defense", { ...v, am: [1, 2, 3, 4] })).toBe(false);
        expect(validSoloView("defense", { ...v, w: 1.5 })).toBe(false);
        expect(validSoloView("defense", { ...v, ph: 7 })).toBe(false);
        expect(validSoloView("defense", { ...v, tb: { length: 1e9 } })).toBe(false);
        const { tb, ...missing } = v;
        expect(validSoloView("defense", missing)).toBe(false);
    });

    test("render preview and stepped views without throwing (with and without badge, tile or not)", () => {
        const ctx = stubCtx();
        const views = [defense.preview()];
        const s = defense.init(77);
        const shot = new Set<Enemy>();
        for (let i = 0; i < 6000 && !defense.over(s); i++) {
            if (i % 8 === 0) autoPlay(s, shot);
            defense.step(s, 33);
            if (i % 150 === 0) views.push(JSON.parse(JSON.stringify(defense.view(s))));
        }
        s.cities = [false, false, false, false, false, false];
        s.ph = Ph.Over;
        views.push(defense.view(s));
        expect(new Set(views.map((v) => v.ph)).size).toBeGreaterThanOrEqual(3);
        const run = () => {
            for (const v of views)
                for (const tile of [false, true])
                    for (const av of [undefined, testAv(0), testAv(3), testAv(11)]) defense.render(ctx, v, { t: 1234, me: null, tile, av });
        };
        run();
        withFakeDom(run);
    });
});
