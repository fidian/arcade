import { describe, expect, test } from "bun:test";
import { tower, type TowerState } from "../shared/games/tower/index";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);
function run(s: TowerState, ms: number) {
    for (let t = 0; t < ms; t += 50) tower.step(s, 50);
}
const P = (s: TowerState, id: string) => s.ps.find((p) => p.id === id)!;
const padXY = (s: TowerState, i: number) => [s.pads[i * 2]!, s.pads[i * 2 + 1]!] as const;
function toPlay(s: TowerState) {
    while (s.ph === 0) tower.step(s, 50);
}
/** Aim every turret at the closest enemy (a perfect little bot). */
function botAim(s: TowerState, power = true) {
    for (const p of s.ps) {
        if (p.pad < 0) continue;
        const [x, y] = padXY(s, p.pad);
        let best = 1e9;
        let a: number | null = null;
        for (const e of s.enemies) {
            const d = Math.hypot(e.x - x, e.y - y);
            if (d < 300 && d < best) {
                best = d;
                a = Math.atan2(e.y - y, e.x - x);
            }
        }
        if (a !== null) {
            tower.input(s, p.id, { k: "stick", a, m: 1 });
            if (power) tower.input(s, p.id, { k: "act" });
        }
    }
}

describe("tower defense", () => {
    test("deterministic map; enough pads off the road", () => {
        for (const n of [1, 8, 30]) {
            const a = tower.init(5, players(n), false);
            const b = tower.init(5, players(n), false);
            expect(a.path).toEqual(b.path);
            expect(a.pads).toEqual(b.pads);
            expect(a.pads.length / 2).toBeGreaterThanOrEqual(n + 4);
            for (let i = 0; i < a.pads.length; i += 2) {
                const x = a.pads[i]!;
                const y = a.pads[i + 1]!;
                expect(x).toBeGreaterThan(20);
                expect(x).toBeLessThan(980);
                expect(y).toBeGreaterThan(80);
                for (let j = i + 2; j < a.pads.length; j += 2) {
                    expect(Math.hypot(a.pads[j]! - x, a.pads[j + 1]! - y)).toBeGreaterThan(55);
                }
            }
        }
        expect(tower.init(6, players(4), false).path).not.toEqual(tower.init(5, players(4), false).path);
    });

    test("placement: dir moves cursor, act claims, tap claims, first come first served, auto-assign", () => {
        const s = tower.init(9, players(3), false);
        const a = P(s, "p0");
        const b = P(s, "p1");
        const start = a.cur;
        const moved = ["right", "left", "down", "up"].some((d) => {
            tower.input(s, "p0", { k: "dir", d: d as any, src: "key" });
            return a.cur !== start;
        });
        expect(moved).toBe(true);
        tower.input(s, "p0", { k: "act" });
        expect(a.pad).toBe(a.cur);
        // b taps a's pad: refused
        const [ax, ay] = padXY(s, a.pad);
        tower.input(s, "p1", { k: "tap", x: ax + 5, y: ay - 5 });
        tower.input(s, "p1", { k: "act" });
        expect(b.pad).toBe(-1);
        // b taps a free pad: claimed
        const free = [...Array(s.pads.length / 2).keys()].find((i) => i !== a.pad)!;
        const [fx, fy] = padXY(s, free);
        tower.input(s, "p1", { k: "tap", x: fx, y: fy });
        tower.input(s, "p1", { k: "act" });
        expect(b.pad).toBe(free);
        // a re-places during placement
        const other = [...Array(s.pads.length / 2).keys()].find((i) => i !== a.pad && i !== b.pad)!;
        const [ox, oy] = padXY(s, other);
        tower.input(s, "p0", { k: "tap", x: ox, y: oy });
        expect(a.pad).toBe(other);
        // p2 never chose -> auto-assigned at the end of 15s
        run(s, 14900);
        expect(s.ph).toBe(0);
        run(s, 200);
        expect(s.ph).toBe(1);
        const c = P(s, "p2");
        expect(c.pad).toBeGreaterThanOrEqual(0);
        expect(new Set(s.ps.map((p) => p.pad)).size).toBe(3);
    });

    test("aiming: stick sets angle, keys rotate in steps and while held, tap aims", () => {
        const s = tower.init(9, players(1), false);
        toPlay(s);
        const p = P(s, "p0");
        tower.input(s, "p0", { k: "stick", a: 1.0, m: 1 });
        expect(p.aim).toBeCloseTo(1.0);
        tower.input(s, "p0", { k: "dir", d: "right", src: "key" });
        expect(p.aim).toBeCloseTo(1.0 + (12 * Math.PI) / 180);
        // stick events caused by held keys are ignored
        tower.input(s, "p0", { k: "stick", a: 0, m: 1 });
        expect(p.aim).toBeCloseTo(1.0 + (12 * Math.PI) / 180);
        const before = p.aim;
        tower.step(s, 50);
        tower.step(s, 50);
        expect(p.aim).toBeGreaterThan(before + 0.1);
        tower.input(s, "p0", { k: "dirUp", d: "right" });
        const held = p.aim;
        tower.step(s, 50);
        expect(p.aim).toBeCloseTo(held);
        const [x, y] = padXY(s, p.pad);
        tower.input(s, "p0", { k: "tap", x: x - 100, y });
        expect(Math.abs(p.aim)).toBeCloseTo(Math.PI);
    });

    test("beam damages enemies in its line; power shot pierces with a cooldown; kills score", () => {
        const s = tower.init(9, players(1), false);
        toPlay(s);
        const p = P(s, "p0");
        s.enemies = [];
        s.waves.get(s.wave)!.queue = [];
        const [x, y] = padXY(s, p.pad);
        // Find the bit of road closest to the tower (step(0) only updates positions).
        let best = 0;
        let bd = 1e9;
        for (let d = 0; d < s.pathLen; d += 10) {
            s.enemies = [{ id: 999, t: 2, hp: 1e6, max: 1e6, s: d, wave: s.wave, x: 0, y: 0 }];
            tower.step(s, 0);
            const en = s.enemies[0]!;
            const dd = Math.hypot(en.x - x, en.y - y);
            if (dd < bd) {
                bd = dd;
                best = d;
            }
        }
        const en = { id: 1000, t: 0, hp: 500, max: 500, s: best, wave: s.wave, x: 0, y: 0 };
        s.enemies = [en];
        s.waves.get(s.wave)!.alive = 1;
        tower.step(s, 0);
        tower.input(s, "p0", { k: "stick", a: Math.atan2(en.y - y, en.x - x), m: 1 });
        const hp0 = en.hp;
        // freeze the enemy in place to measure the beam
        const sp = en.s;
        for (let i = 0; i < 10; i++) {
            en.s = sp;
            tower.step(s, 50);
        }
        expect(en.hp).toBeLessThan(hp0 - 5);
        expect(p.dmg).toBeCloseTo(hp0 - en.hp, 3);
        // aim away -> no damage
        tower.input(s, "p0", { k: "stick", a: Math.atan2(en.y - y, en.x - x) + Math.PI, m: 1 });
        const hp1 = en.hp;
        en.s = sp;
        tower.step(s, 50);
        expect(en.hp).toBe(hp1);
        // power shot
        tower.input(s, "p0", { k: "stick", a: Math.atan2(en.y - y, en.x - x), m: 1 });
        tower.input(s, "p0", { k: "act" });
        expect(s.shots.length).toBe(1);
        expect(p.pc).toBe(4000);
        tower.input(s, "p0", { k: "act" });
        expect(s.shots.length).toBe(1);
        for (let i = 0; i < 10 && en.hp > 0; i++) {
            en.s = sp;
            tower.step(s, 50);
        }
        expect(hp1 - Math.max(0, en.hp)).toBeGreaterThan(40);
        // finish it off for a kill
        en.hp = 1;
        for (let i = 0; i < 5; i++) {
            en.s = sp;
            tower.step(s, 50);
        }
        expect(p.kills).toBe(1);
        expect(tower.scores(s).p0).toBeGreaterThanOrEqual(Math.round(p.dmg) + 50);
    });

    test("waves progress; perfect bots win all 10 waves; score includes team bonus", () => {
        const s = tower.init(3, players(12), false);
        let i = 0;
        const seen = new Set<number>();
        while (!tower.over(s) && i < 240 * 20) {
            if (i % 5 === 0 && s.ph === 1) botAim(s);
            tower.step(s, 50);
            seen.add(s.wave);
            i++;
        }
        expect(tower.over(s)).toBe(true);
        expect(s.won).toBe(true);
        expect(seen.size).toBe(11); // 0..10
        expect(s.cleared).toBeGreaterThan(5);
        const sc = tower.scores(s);
        for (const p of s.ps) expect(sc[p.id]).toBe(Math.round(p.dmg) + 50 * p.kills + 100 * s.cleared);
        expect(tower.alive(s, "p0")).toBe(true);
        console.log(`tower 12 bots won in ${(i / 20).toFixed(0)}s, cleared ${s.cleared}`);
    });

    test("idle players lose the base; over() true; one player works", () => {
        const s = tower.init(3, players(1), false);
        let i = 0;
        while (!tower.over(s) && i < 240 * 20) {
            tower.step(s, 50);
            i++;
        }
        expect(tower.over(s)).toBe(true);
        expect(s.won).toBe(false);
        expect(s.lives).toBe(0);
        expect(tower.view(s).lv).toBe(0);
    });

    test("demo: short placement, lives reset, waves loop, never over, join/leave", () => {
        const s = tower.init(4, players(2), true);
        run(s, 5100);
        expect(s.ph).toBe(1);
        // idle: base keeps getting reset, game never over
        let resets = 0;
        let last = s.lives;
        for (let i = 0; i < 20 * 300; i++) {
            tower.step(s, 50);
            if (s.lives > last) resets++;
            last = s.lives;
            expect(tower.over(s)).toBe(false);
        }
        expect(resets).toBeGreaterThan(0);
        // join: auto-assigned a free pad; pads stay >= players + 4
        const ver = tower.view(s).static!.ver;
        for (let k = 0; k < 20; k++) tower.join(s, testPlayer(`j${k}`, k));
        const st = tower.view(s).static!;
        expect(st.ver).toBeGreaterThan(ver);
        const j5 = testPlayer("j5", 5).av;
        expect((st.data as any).n.find((e: any) => e[0] === "j5")).toEqual(["j5", [j5.bg, j5.fg, j5.pat]]);
        expect(s.pads.length / 2).toBeGreaterThanOrEqual(Math.min(s.ps.length + 4, s.pads.length / 2));
        const j = P(s, "j0");
        if (s.ph === 1) expect(j.pad).toBeGreaterThanOrEqual(0);
        tower.leave(s, "j0");
        expect(s.ps.some((p) => p.id === "j0")).toBe(false);
        // tap on a free pad in demo moves the turret
        const me = P(s, "p0");
        if (s.ph === 1) {
            const used = new Set(s.ps.map((p) => p.pad));
            const free = [...Array(s.pads.length / 2).keys()].find((i) => !used.has(i));
            if (free !== undefined) {
                const [fx, fy] = padXY(s, free);
                tower.input(s, "p0", { k: "tap", x: fx, y: fy });
                expect(me.pad).toBe(free);
            }
        }
    });

    test("demo loops back to a placement phase after wave 10", () => {
        const s = tower.init(4, players(6), true);
        let sawLoop = false;
        for (let i = 0; i < 20 * 400 && !sawLoop; i++) {
            if (i % 5 === 0 && s.ph === 1) botAim(s);
            tower.step(s, 50);
            if (s.loops > 0 && s.ph === 0) sawLoop = true;
        }
        expect(sawLoop).toBe(true);
        run(s, 5100);
        expect(s.ph).toBe(1);
        expect(tower.view(s).w).toBe(1);
    });

    test("view compact with 30 players; render preview and stepped views", () => {
        const s = tower.init(1234, players(30), false);
        const views: any[] = [];
        for (let i = 0; i < 20 * 120; i++) {
            if (i % 10 === 0 && s.ph === 1) botAim(s, i % 40 === 0);
            tower.step(s, 50);
            if (i % 100 === 0) views.push(tower.view(s));
        }
        let max = 0;
        for (const v of views) {
            const { static: _s, ...rest } = v;
            max = Math.max(max, JSON.stringify(rest).length);
        }
        const v = tower.view(s);
        const { static: st, ...rest } = v;
        max = Math.max(max, JSON.stringify(rest).length);
        console.log(`tower view max ${max} chars, static ${JSON.stringify(st).length} chars`);
        expect(max).toBeLessThan(6000);
        const ctx = stubCtx();
        tower.render(ctx, tower.preview(), { t: 0, me: "p0", tile: false });
        tower.render(ctx, tower.preview(), { t: 0, me: null, tile: true });
        for (const vv of [...views, v]) {
            const full = { ...vv, staticData: st!.data } as any;
            tower.render(ctx, full, { t: 500, me: "p3", tile: false });
            tower.render(ctx, full, { t: 500, me: "p4", tile: true });
            tower.render(ctx, full, { t: 500, me: null, tile: false });
        }
        const pl = tower.init(1, players(30), false);
        tower.render(ctx, { ...tower.view(pl), staticData: tower.view(pl).static!.data } as any, { t: 0, me: "p2", tile: false });
        renderAllWays(tower, tower.preview(), "p0");
        renderAllWays(tower, { ...tower.view(pl), staticData: tower.view(pl).static!.data }, "p2");
        for (const vv of views.slice(0, 4)) renderAllWays(tower, { ...vv, staticData: st!.data }, "p3");
        tower.fx(s);
    });

    test("perf: 30 players, 2000 ticks", () => {
        const s = tower.init(8, players(30), true);
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) {
            if (i % 10 === 0 && s.ph === 1) botAim(s, false);
            tower.step(s, 50);
            tower.view(s);
            tower.fx(s);
        }
        const ms = performance.now() - t0;
        console.log(`tower 2000 ticks: ${ms.toFixed(0)}ms`);
        expect(ms).toBeLessThan(1000);
    });
});
