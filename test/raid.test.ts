import { describe, expect, test } from "bun:test";
import { raid, type RaidState } from "../shared/games/raid/index";
import { track } from "../shared/games/raid/music";
import { compileTrack, trackSeconds } from "../shared/music";
import type { ArenaPlayer, Input } from "../shared/types";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);
const CX = 500;
const CY = 548;
const BR = 96;
const P = (s: RaidState, id: string) => s.ps.find((p) => p.id === id)!;
function run(s: RaidState, ms: number) {
    for (let t = 0; t < ms; t += 50) raid.step(s, 50);
}
function toFight(s: RaidState) {
    while (s.ph !== 1) raid.step(s, 50);
}
/** Stop the boss from attacking (for mechanics tests). */
function calm(s: RaidState) {
    s.nextAt = 1e12;
    s.att = [];
    s.orbs = [];
    s.mins = [];
}
function put(s: RaidState, id: string, x: number, y: number) {
    const p = P(s, id);
    p.x = x;
    p.y = y;
}

/** A decent bot: hug the boss, swing, and dash out of danger. */
function bot(s: RaidState, i: number) {
    s.ps.forEach((p, k) => {
        if (p.st !== 0) {
            return;
        }
        // revive a downed friend nearby
        const friend = s.ps.find((q) => q.st === 1 && Math.hypot(q.x - p.x, q.y - p.y) < 250);
        let tx: number;
        let ty: number;
        if (friend && k % 2 === 0) {
            tx = friend.x;
            ty = friend.y;
        } else {
            const a = (k / s.ps.length) * Math.PI * 2 + i / 400;
            tx = CX + Math.cos(a) * (BR + 45);
            ty = CY + Math.sin(a) * (BR + 45);
        }
        const d = Math.hypot(tx - p.x, ty - p.y);
        raid.input(s, p.id, { k: "stick", a: Math.atan2(ty - p.y, tx - p.x), m: d > 8 ? 1 : 0 });
        if ((i + k) % 3 === 0) raid.input(s, p.id, { k: "act" });
        // danger?
        const pd = Math.hypot(p.x - CX, p.y - CY);
        let danger = false;
        let away = Math.atan2(p.y - CY, p.x - CX) + Math.PI / 2;
        for (const at of s.att) {
            const age = s.time - at.t0;
            if (age < 0) continue;
            if (at.ty === 2 && at.tel - age < 200 && at.tel - age > 0 && Math.hypot(p.x - at.a, p.y - at.b) < at.c + 20) {
                danger = true;
                away = Math.atan2(p.y - at.b, p.x - at.a);
            }
            if (at.ty === 1) {
                const r = BR + (at.b * (age - at.tel)) / 1000; // (negative age: not out yet)
                const gapSafe = at.a >= 0 && Math.abs(Math.atan2(Math.sin(Math.atan2(p.y - CY, p.x - CX) - at.a), Math.cos(Math.atan2(p.y - CY, p.x - CX) - at.a))) < at.c - 0.1;
                if (!gapSafe && pd - 16 - r > -10 && (pd - 16 - r) / at.b < 0.1) {
                    danger = true;
                    away = Math.atan2(CY - p.y, CX - p.x); // jump through it toward the boss
                }
            }
            if (at.ty === 0 && age >= at.tel) {
                const base = at.a + (at.b * (age - at.tel)) / 1000;
                for (let j = 0; j < at.c; j++) {
                    const rel = Math.atan2(Math.sin(Math.atan2(p.y - CY, p.x - CX) - base - (j * Math.PI * 2) / at.c), Math.cos(Math.atan2(p.y - CY, p.x - CX) - base - (j * Math.PI * 2) / at.c));
                    if (Math.abs(rel) < 0.35 && rel * at.b > 0) {
                        danger = true;
                        away = Math.atan2(p.y - CY, p.x - CX) - Math.sign(at.b) * (Math.PI / 2); // through the beam
                    }
                }
            }
        }
        for (const o of s.orbs) {
            const od = Math.hypot(o.x - p.x, o.y - p.y);
            if (od < 85) raid.input(s, p.id, { k: "act" });
            if (od < 60 && p.swingCd > 0) {
                danger = true;
                away = Math.atan2(p.y - o.y, p.x - o.x) + Math.PI / 2;
            }
        }
        for (const m of s.mins) if (Math.hypot(m.x - p.x, m.y - p.y) < 70) raid.input(s, p.id, { k: "act" });
        if (danger) {
            raid.input(s, p.id, { k: "stick", a: away, m: 1 });
            raid.input(s, p.id, { k: "act2" });
        }
    });
}

function playOut(seed: number, n: number, useBot: boolean) {
    const s = raid.init(seed, players(n), false);
    let i = 0;
    while (!raid.over(s) && i < 180 * 20) {
        if (useBot) bot(s, i);
        raid.step(s, 50);
        i++;
    }
    return { s, i };
}

describe("boss raid", () => {
    test("same seed and inputs give the same fight", () => {
        const a = playOut(42, 6, true);
        const b = playOut(42, 6, true);
        expect(JSON.stringify(raid.view(a.s))).toBe(JSON.stringify(raid.view(b.s)));
        expect(raid.scores(a.s)).toEqual(raid.scores(b.s));
        // and the boss's pattern sequence comes from the seed
        const pats = (seed: number) => {
            const s = raid.init(seed, players(4), true);
            const seen: string[] = [];
            for (let i = 0; i < 20 * 30; i++) {
                raid.step(s, 50);
                for (const at of s.att) seen.push(`${at.ty}@${at.t0}`);
            }
            return [...new Set(seen)].join(",");
        };
        expect(pats(9)).toBe(pats(9));
        expect(pats(9)).not.toBe(pats(10));
    });

    test("intro, then fight; health scales with player count", () => {
        const s1 = raid.init(1, players(1), false);
        const s10 = raid.init(1, players(10), false);
        expect(s10.max).toBeGreaterThan(s1.max * 4);
        expect(s1.ph).toBe(0);
        run(s1, 2900);
        expect(s1.ph).toBe(0);
        run(s1, 200);
        expect(s1.ph).toBe(1);
    });

    test("movement, boss and wall block players, dash moves fast with cooldown", () => {
        const s = raid.init(3, players(1), false);
        toFight(s);
        calm(s);
        const p = P(s, "p0");
        put(s, "p0", CX, CY + 300);
        raid.input(s, "p0", { k: "stick", a: -Math.PI / 2, m: 1 });
        run(s, 3000);
        expect(Math.hypot(p.x - CX, p.y - CY)).toBeGreaterThanOrEqual(BR + 18);
        raid.input(s, "p0", { k: "stick", a: Math.PI / 2, m: 1 });
        run(s, 4000);
        expect(Math.hypot(p.x - CX, p.y - CY)).toBeLessThanOrEqual(432);
        raid.input(s, "p0", { k: "stick", a: 0, m: 0 });
        put(s, "p0", CX - 300, CY);
        raid.input(s, "p0", { k: "flick", d: "up" });
        expect(p.ifr).toBeGreaterThan(0);
        raid.step(s, 50);
        expect(p.y).toBeLessThan(CY - 25);
        run(s, 300);
        expect(p.y).toBeLessThan(CY - 130);
        const y1 = p.y;
        raid.input(s, "p0", { k: "act2" }); // still on cooldown
        raid.step(s, 50);
        expect(p.y).toBe(y1);
        run(s, 700);
        raid.input(s, "p0", { k: "act2" });
        raid.step(s, 50);
        expect(p.y).toBeLessThan(y1 - 25);
        // bad input is ignored
        raid.input(s, "p0", { k: "stick", a: NaN, m: 1 });
        raid.input(s, "nobody", { k: "act" });
        raid.input(s, "p0", { k: "tap", x: 1, y: 2 } as Input);
        raid.step(s, 50);
        expect(Number.isFinite(p.x)).toBe(true);
    });

    test("melee combo, auto-shots, weak point doubles damage", () => {
        const s = raid.init(3, players(2), false);
        toFight(s);
        calm(s);
        s.wpNext = 1e12;
        put(s, "p0", CX + BR + 30, CY);
        put(s, "p1", CX, CY + 400); // out of auto-shot range
        const p = P(s, "p0");
        const hp0 = s.hp;
        raid.input(s, "p0", { k: "act" });
        expect(hp0 - s.hp).toBe(9);
        raid.input(s, "p0", { k: "act" }); // on cooldown
        expect(hp0 - s.hp).toBe(9);
        run(s, 300);
        raid.input(s, "p0", { k: "act" });
        run(s, 300);
        raid.input(s, "p0", { k: "act" });
        expect(hp0 - s.hp).toBe(9 + 11 + 20);
        expect(p.dmg).toBe(40);
        // out of melee range: swing doesn't reach, but auto-shots do
        put(s, "p0", CX + BR + 200, CY);
        const hp1 = s.hp;
        raid.input(s, "p0", { k: "act" });
        expect(s.hp).toBe(hp1);
        run(s, 2100);
        expect(hp1 - s.hp).toBeGreaterThanOrEqual(12);
        // far away: nothing
        put(s, "p0", CX + 420, CY + 10);
        P(s, "p0").x = CX - 320;
        P(s, "p0").y = CY + 300;
        const hp2 = s.hp;
        run(s, 2000);
        expect(s.hp).toBe(hp2);
        // weak point on p0's side: x2
        put(s, "p0", CX + BR + 30, CY);
        run(s, 800);
        s.wpA = 0;
        s.wpEnd = s.time + 2000;
        const hp3 = s.hp;
        raid.input(s, "p0", { k: "act" });
        expect(hp3 - s.hp).toBe(18);
        // wrong side: normal
        s.wpA = Math.PI;
        run(s, 800);
        const hp4 = s.hp;
        raid.input(s, "p0", { k: "act" });
        expect(hp4 - s.hp).toBe(9);
        expect(raid.view(s).wp.length).toBe(2);
    });

    test("telegraphed attacks: slam, ring (dash i-frames), laser, orbs, minions", () => {
        const s = raid.init(5, players(2), false);
        toFight(s);
        calm(s);
        s.wpNext = 1e12;
        const p = P(s, "p0");
        const q = P(s, "p1");
        // slam: no hit during the telegraph, hit at impact
        put(s, "p0", 300, 700);
        put(s, "p1", 700, 400);
        s.att.push({ ty: 2, t0: s.time, tel: 1000, dur: 450, a: 300, b: 700, c: 110, live: false, fired: false });
        run(s, 900);
        expect(p.hearts).toBe(3);
        run(s, 200);
        expect(p.hearts).toBe(2);
        expect(q.hearts).toBe(3);
        run(s, 2000);
        // ring: hits unless dashing through
        put(s, "p0", CX + 200, CY);
        put(s, "p1", CX - 200, CY);
        s.att.push({ ty: 1, t0: s.time, tel: 1100, dur: 1500, a: -1, b: 250, c: 0.55, live: false, fired: false });
        let dashed = false;
        for (let i = 0; i < 40; i++) {
            const r = BR + 250 * ((s.time - s.att[0]!.t0 - 1100) / 1000);
            if (!dashed && s.att[0] && r > 200 - 45 && s.time - s.att[0].t0 >= 1100) {
                raid.input(s, "p1", { k: "stick", a: 0, m: 1 }); // toward the boss: jump through the wave
                raid.input(s, "p1", { k: "act2" });
                dashed = true;
            }
            raid.step(s, 50);
        }
        expect(p.hearts).toBe(1);
        expect(q.hearts).toBe(3);
        run(s, 2000);
        // laser sweeping across a player
        p.hearts = 3;
        put(s, "p0", CX + 250, CY);
        s.att.push({ ty: 0, t0: s.time, tel: 1300, dur: 3000, a: -0.5, b: 1, c: 1, live: false, fired: false });
        run(s, 1300);
        expect(p.hearts).toBe(3);
        run(s, 1000);
        expect(p.hearts).toBe(2);
        run(s, 3000);
        // orbs home in
        p.inv = 0;
        put(s, "p0", CX, CY + 300);
        put(s, "p1", CX, CY - 300);
        s.att.push({ ty: 3, t0: s.time, tel: 800, dur: 0, a: Math.PI / 2, b: 2, c: 0, live: false, fired: false });
        run(s, 850);
        expect(s.orbs.length).toBe(2);
        run(s, 4000);
        expect(s.orbs.length).toBe(0);
        expect(p.hearts + q.hearts).toBeLessThan(5);
        // minions spawn at a portal and chase; a swing kills them for points
        s.ps.forEach((x) => {
            x.hearts = 3;
            x.inv = 0;
        });
        put(s, "p0", 300, 548);
        put(s, "p1", 700, 548);
        raid.input(s, "p1", { k: "stick", a: 0, m: 0 });
        s.att.push({ ty: 4, t0: s.time, tel: 1000, dur: 0, a: 150, b: 548, c: 2, live: false, fired: false });
        run(s, 1050);
        expect(s.mins.length).toBe(2);
        while (s.mins.length && Math.hypot(s.mins[0]!.x - p.x, s.mins[0]!.y - p.y) > 70) raid.step(s, 50);
        const ex = p.extra;
        p.inv = 5000; // so it can't pop on us first
        raid.input(s, "p0", { k: "act" });
        expect(s.mins[0]!.hp).toBeLessThan(30);
        run(s, 300);
        raid.input(s, "p0", { k: "act" });
        expect(p.extra).toBe(ex + 25);
        expect(s.mins.length).toBe(1);
        // the other one reaches p1 and hurts them
        const h1 = q.hearts;
        put(s, "p0", 880, 560); // p1 is now the closest
        q.inv = 0;
        run(s, 8000);
        expect(q.hearts).toBe(h1 - 1);
        expect(s.mins.length).toBe(0);
    });

    test("downed at 0 hearts; a teammate revives in 2 s; out after 15 s alone", () => {
        const s = raid.init(5, players(3), false);
        toFight(s);
        calm(s);
        s.wpNext = 1e12;
        const p = P(s, "p0");
        put(s, "p0", 300, 700);
        put(s, "p1", 700, 300);
        put(s, "p2", 700, 700);
        p.hearts = 1;
        s.att.push({ ty: 2, t0: s.time, tel: 100, dur: 450, a: 300, b: 700, c: 100, live: false, fired: false });
        run(s, 150);
        expect(p.st).toBe(1);
        expect(raid.alive(s, "p0")).toBe(true);
        // p1 walks over and stands there
        put(s, "p1", 330, 700);
        s.nextAt = 1e12;
        run(s, 1900);
        expect(p.st).toBe(1);
        run(s, 200);
        expect(p.st).toBe(0);
        expect(p.hearts).toBe(2);
        expect(P(s, "p1").revives).toBe(1);
        expect(raid.scores(s).p1).toBeGreaterThanOrEqual(150);
        // p2 downed alone -> out after 15 s
        const q = P(s, "p2");
        q.hearts = 1;
        s.att.push({ ty: 2, t0: s.time, tel: 100, dur: 450, a: 700, b: 700, c: 100, live: false, fired: false });
        run(s, 150);
        expect(q.st).toBe(1);
        run(s, 14800);
        expect(q.st).toBe(1);
        run(s, 300);
        expect(q.st).toBe(2);
        expect(raid.alive(s, "p2")).toBe(false);
        expect(raid.view(s).p[2]![2]).toBe(2);
    });

    test("all downed ends a scored round", () => {
        const s = raid.init(5, players(2), false);
        toFight(s);
        calm(s);
        for (const p of s.ps) {
            p.hearts = 1;
            put(s, p.id, 300, 700);
        }
        s.att.push({ ty: 2, t0: s.time, tel: 100, dur: 450, a: 300, b: 700, c: 100, live: false, fired: false });
        run(s, 150);
        expect(s.ph).toBe(4);
        expect(raid.over(s)).toBe(false);
        run(s, 2600);
        expect(raid.over(s)).toBe(true);
        expect(s.won).toBe(false);
    });

    test("bots beat the boss through 3 phases; scores = damage + revives + survival + bonus", () => {
        for (const n of [8, 25, 3]) {
            const { s, i } = playOut(11 + n, n, true);
            expect(raid.over(s)).toBe(true);
            expect(s.won).toBe(true);
            expect(s.bp).toBe(3);
            const sc = raid.scores(s);
            let dmg = 0;
            for (const p of s.ps) {
                dmg += p.dmg;
                const want = Math.round(p.dmg) + 150 * p.revives + Math.floor(p.surv / 1000) * 3 + p.extra + (p.st !== 2 ? 1000 : 0);
                expect(sc[p.id]).toBe(want);
            }
            expect(Math.round(dmg)).toBe(s.max);
            const outs = s.ps.filter((p) => p.st === 2).length;
            console.log(`raid ${n} bots won in ${(i / 20).toFixed(0)}s, ${outs} out`);
        }
    });

    test("idle players lose (or time out) and score little", () => {
        const { s, i } = playOut(4, 4, false);
        expect(s.won).toBe(false);
        console.log(`raid idle: ended after ${(i / 20).toFixed(0)}s, phase ${s.ph}`);
        for (const v of Object.values(raid.scores(s))) expect(v).toBeLessThan(2000);
    });

    test("demo: downed players get up on their own, boss respawns, never over; join/leave", () => {
        const s = raid.init(4, players(3), true);
        for (let i = 0; i < 20 * 120; i++) {
            raid.step(s, 50);
            expect(raid.over(s)).toBe(false);
            for (const p of s.ps) expect(p.st).not.toBe(2);
        }
        expect(s.ps.some((p) => p.surv > 0)).toBe(true);
        // beat it in practice: comes back
        toFight(s);
        s.hp = 1;
        s.bp = 3;
        put(s, "p0", CX + BR + 20, CY);
        P(s, "p0").st = 0;
        P(s, "p0").swingCd = 0;
        raid.input(s, "p0", { k: "act" });
        expect(s.ph).toBe(3);
        run(s, 6600);
        expect(s.ph).toBe(0);
        expect(s.hp).toBe(s.max);
        expect(s.fights).toBe(2);
        // join grows the boss, keeps the health fraction
        const ver = raid.view(s).static!.ver;
        const max0 = s.max;
        for (let k = 0; k < 10; k++) raid.join(s, testPlayer(`j${k}`, k + 3));
        expect(s.max).toBeGreaterThan(max0);
        expect(s.hp).toBe(s.max);
        expect(raid.view(s).static!.ver).toBeGreaterThan(ver);
        expect(raid.alive(s, "j3")).toBe(true);
        // rejoin keeps the same player
        const j3 = P(s, "j3");
        j3.dmg = 77;
        raid.join(s, testPlayer("j3", 9));
        expect(P(s, "j3").dmg).toBe(77);
        expect(s.ps.filter((p) => p.id === "j3").length).toBe(1);
        raid.leave(s, "j0");
        expect(s.ps.some((p) => p.id === "j0")).toBe(false);
        expect(raid.alive(s, "j0")).toBe(false);
        raid.leave(s, "nobody");
        run(s, 5000);
    });

    test("fuzz: 34 players, random input, joins and leaves; views small; render everything", () => {
        let seed = 99;
        const rnd = () => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            return seed / 0x7fffffff;
        };
        const s = raid.init(77, players(30), true);
        const views: any[] = [];
        let max = 0;
        let maxStep = 0;
        let nextId = 0;
        const kinds: Input[] = [
            { k: "act" },
            { k: "act2" },
            { k: "flick", d: "left" },
            { k: "dir", d: "up", src: "swipe" },
            { k: "dirUp", d: "up" },
            { k: "tap", x: 300, y: 300 },
        ];
        const t0 = performance.now();
        for (let i = 0; i < 12000; i++) {
            for (const p of s.ps) {
                const r = rnd();
                if (r < 0.1) raid.input(s, p.id, { k: "stick", a: rnd() * 7 - 3.5, m: rnd() * 1.2 });
                else if (r < 0.16) raid.input(s, p.id, kinds[Math.floor(rnd() * kinds.length)]!);
            }
            if (i % 500 === 0) raid.join(s, testPlayer(`n${nextId++}`, nextId));
            if (i % 700 === 350 && s.ps.length > 1) raid.leave(s, s.ps[Math.floor(rnd() * s.ps.length)]!.id);
            if (i % 900 === 450 && s.ps.length > 3) raid.join(s, testPlayer(s.ps[2]!.id, 5)); // rejoin
            const a = performance.now();
            raid.step(s, 50);
            const v = raid.view(s);
            raid.fx(s);
            maxStep = Math.max(maxStep, performance.now() - a);
            const { static: _st, ...rest } = v;
            const js = JSON.stringify(rest);
            expect(js.includes("null")).toBe(false); // NaN / Infinity serialize to null
            max = Math.max(max, js.length);
            if (i % 600 === 0) views.push({ ...rest, staticData: v.static!.data });
        }
        const ms = performance.now() - t0;
        console.log(`raid fuzz: 12000 ticks ${ms.toFixed(0)}ms, max step ${maxStep.toFixed(1)}ms, view max ${max} chars, players ${s.ps.length}`);
        expect(max).toBeLessThan(3500);
        expect(ms).toBeLessThan(6000);
        for (const p of s.ps) for (const k of ["x", "y", "dmg", "surv"] as const) expect(Number.isFinite(p[k])).toBe(true);
        // render
        const ctx = stubCtx();
        renderAllWays(raid, raid.preview(), "p0");
        for (const vv of views) {
            renderAllWays(raid, vv, s.ps[0]!.id, 777);
            raid.render(ctx, vv, { t: 5, me: "unknown-id", tile: false });
            raid.render(ctx, vv, { t: 5, me: "unknown-id", tile: true });
        }
        // scored views (countdowns, defeat, victory banners)
        const sc = playOut(5, 5, true).s;
        renderAllWays(raid, { ...raid.view(sc), staticData: raid.view(sc).static!.data }, "p1");
        // garbage views must not throw
        for (const junk of [{}, { p: [[NaN, 1e9, 7]], a: [9, 9, 9], e: [1, 2] }, { p: "x", a: null, staticData: { n: 5 } }]) {
            renderAllWays(raid, junk, "p0");
        }
    });

    test("preview is a mid-fight view", () => {
        const v = raid.preview();
        expect(v.ph).toBe(1);
        expect(v.bp).toBe(2);
        expect(v.a.length).toBeGreaterThan(0);
        expect(v.staticData!.n.length).toBe(8);
        expect(JSON.stringify(v).length).toBeLessThan(2000);
    });

    test("track compiles, 15-40 s, within limits", () => {
        const c = compileTrack(track);
        const sec = trackSeconds(c);
        expect(sec).toBeGreaterThanOrEqual(15);
        expect(sec).toBeLessThanOrEqual(40);
        expect(track.ch.length).toBeLessThanOrEqual(4);
        for (const ch of track.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
        console.log(`raid track ${sec.toFixed(1)}s`);
    });
});
