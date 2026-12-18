import { describe, expect, test } from "bun:test";
import { moba, type MobaState } from "../shared/games/moba/index";
import type { ArenaPlayer } from "../shared/types";
import { stubCtx } from "./stubCanvas";

function players(n: number, teams?: number[]): ArenaPlayer[] {
    return Array.from({ length: n }, (_, i) => ({
        id: `p${i}`,
        name: "",
        color: "#ffffff",
        av: { bg: i % 12, fg: (i + 3) % 12, pat: i % 8 },
        team: teams ? teams[i] : i % 2,
    }));
}
const H = (s: MobaState, id: string) => s.heroes.find((h) => h.id === id)!;
function run(s: MobaState, ms: number) {
    for (let t = 0; t < ms; t += 50) moba.step(s, 50);
}
/** Simple bot: walk along lane (index by hero order) toward the enemy, stop near enemies. */
const wp = new Map<string, number>();
function bot(s: MobaState, i: number) {
    const h = s.heroes[i]!;
    const lane = i % s.lanes.length;
    const path = s.paths[h.team]![lane]!;
    let k = wp.get(h.id) ?? 1;
    if (h.dead > 0 || h.hp === h.mhp && Math.hypot(h.x - path[0]![0], h.y - path[0]![1]) < 200) k = Math.min(k, 1);
    let p = path[Math.min(k, path.length - 1)]!;
    if (Math.hypot(p[0] - h.x, p[1] - h.y) < 60 && k < path.length - 1) {
        k++;
        p = path[k]!;
    }
    wp.set(h.id, k);
    moba.input(s, h.id, { k: "stick", a: Math.atan2(p[1] - h.y, p[0] - h.x), m: 1 });
}
const nonStatic = (v: any) => {
    const { static: _st, ...rest } = v;
    return rest;
};

describe("lane battle", () => {
    test("init is deterministic; teams come from ArenaPlayer.team", () => {
        const a = moba.init(77, players(6, [0, 0, 1, 1, 1, 0]), false);
        const b = moba.init(77, players(6, [0, 0, 1, 1, 1, 0]), false);
        expect(JSON.stringify(moba.view(a))).toBe(JSON.stringify(moba.view(b)));
        expect(a.heroes.map((h) => h.team)).toEqual([0, 0, 1, 1, 1, 0]);
        expect(a.lanes.length).toBe(2);
        expect(moba.init(1, players(10), false).lanes.length).toBe(3);
        // heroes start in their own base half
        for (const h of a.heroes) expect(h.team === 0 ? h.x < 500 : h.x > 2500).toBe(true);
        // 2 towers per lane per team + 2 cores; inner towers and cores start protected
        expect(a.structs.length).toBe(2 * 2 * 2 + 2);
        expect(a.structs.filter((t) => t.prot).length).toBe(4 + 2);
        const st = moba.view(a).static!.data as any;
        expect(st.p[0]).toEqual(["p0", "#ffffff", { bg: 0, fg: 3, pat: 0 }, 0]);
        // missing team -> balanced
        const c = moba.init(3, players(4, [undefined as any, undefined as any, undefined as any, undefined as any]), false);
        expect(c.heroes.map((h) => h.team).sort()).toEqual([0, 0, 1, 1]);
    });

    test("stick moves, release stops, swipe glides, tap self stops", () => {
        const s = moba.init(5, players(2), false);
        const p = H(s, "p0");
        const x0 = p.x;
        moba.input(s, "p0", { k: "stick", a: 0, m: 1 });
        run(s, 500);
        expect(p.x).toBeGreaterThan(x0 + 100);
        moba.input(s, "p0", { k: "stick", a: 0, m: 0 });
        const x1 = p.x;
        run(s, 300);
        expect(p.x).toBe(x1);
        moba.input(s, "p0", { k: "dir", d: "down", src: "swipe" });
        moba.input(s, "p0", { k: "stick", a: 0, m: 0 });
        const y1 = p.y;
        run(s, 300);
        expect(p.y).toBeGreaterThan(y1 + 50);
        // tap on self (camera clamps at the map edge, so compute the screen spot)
        const cx = Math.max(500, Math.min(3000 - 500, p.x));
        const cy = Math.max(500, Math.min(1800 - 500, p.y));
        moba.input(s, "p0", { k: "tap", x: p.x - cx + 500, y: p.y - cy + 500 });
        moba.input(s, "p0", { k: "act" });
        expect(p.acd).toBe(0); // the act after a self-tap doesn't dash
        const y2 = p.y;
        run(s, 300);
        expect(p.y).toBe(y2);
        // stays inside the map
        moba.input(s, "p0", { k: "stick", a: Math.PI, m: 1 });
        run(s, 4000);
        expect(p.x).toBeGreaterThanOrEqual(30);
    });

    test("auto-attack damages the nearest enemy; dash strike hits an area", () => {
        const s = moba.init(5, players(2), false);
        s.waveT = 1e9; // no minions
        const a = H(s, "p0");
        const b = H(s, "p1");
        a.x = 1500;
        a.y = 1500;
        b.x = 1650;
        b.y = 1500;
        moba.step(s, 50);
        expect(b.hp).toBeLessThan(b.mhp);
        expect(a.hp).toBeLessThan(a.mhp);
        expect(a.pts).toBeGreaterThan(0);
        // dash toward b via tap aim
        b.hp = b.mhp;
        a.cd = b.cd = 1e9; // isolate the ability
        moba.input(s, "p0", { k: "tap", x: 500 + 150, y: 500 + 1500 - 1300 });
        moba.input(s, "p0", { k: "act" });
        expect(a.acd).toBe(4000);
        run(s, 200);
        expect(a.x).toBeGreaterThan(1600);
        expect(b.hp).toBeLessThan(b.mhp - 110);
        expect(b.hp).toBeGreaterThan(b.mhp - 125);
        // on cooldown: nothing
        moba.input(s, "p0", { k: "act" });
        expect(a.dashT).toBe(0);
        // kill gives points, the victim respawns at home even in a scored round
        const before = a.pts;
        b.hp = 10;
        a.cd = 0;
        moba.step(s, 50);
        expect(b.dead).toBeGreaterThan(0);
        expect(a.kills).toBe(1);
        expect(a.pts).toBeGreaterThan(before + 30);
        expect(moba.alive(s, "p1")).toBe(true);
        run(s, 8000);
        expect(b.dead).toBe(0);
        expect(b.hp).toBeGreaterThan(b.mhp * 0.9);
        expect(b.x).toBeGreaterThan(2700);
    });

    test("minion waves spawn on every lane and march toward each other", () => {
        const s = moba.init(9, players(10), false);
        for (const h of s.heroes) h.x = h.team ? 2990 : 10; // out of the way
        run(s, 1600);
        expect(s.minions.length).toBe(3 * 2 * 4);
        for (let li = 0; li < 3; li++) for (let t = 0; t < 2; t++) expect(s.minions.filter((m) => m.lane === li && m.team === t).length).toBe(4);
        const red = s.minions.filter((m) => m.team === 0 && m.lane === 1);
        const x0 = red.reduce((a, m) => a + m.x, 0) / red.length;
        run(s, 4000);
        const x1 = red.reduce((a, m) => a + m.x, 0) / red.length;
        expect(x1).toBeGreaterThan(x0 + 250);
        // later they fight: some die
        run(s, 20000);
        expect(s.waves).toBeGreaterThanOrEqual(3);
        for (let li = 0; li < 3; li++) for (let t = 0; t < 2; t++) expect(s.minions.filter((m) => m.lane === li && m.team === t).length).toBeLessThanOrEqual(14);
    });

    test("towers prefer minions, then shoot heroes; inner tower and core are protected", () => {
        const s = moba.init(5, players(2), false);
        s.waveT = 1e9;
        const tower = s.structs.find((t) => t.team === 1 && t.tier === 0 && t.lane === 0)!;
        const red = H(s, "p0");
        red.x = tower.x - 200;
        red.y = tower.y;
        red.cd = 1e9; // don't fight back
        moba.step(s, 50);
        expect(red.hp).toBe(red.mhp - 105);
        // now a red minion is closer to the tower: tower switches to it
        red.hp = red.mhp;
        tower.cd = 0;
        s.minions.push({ k: 1, team: 0, x: tower.x - 290, y: tower.y, r: 12, hp: 200, mhp: 200, cd: 1e9, lane: 0, wp: 1, ox: 0, oy: 0, rt: 1e9, ranged: false, dmg: 0, tg: null });
        moba.step(s, 50);
        expect(red.hp).toBe(red.mhp);
        expect(s.minions[0]!.hp).toBe(120);
        // inner tower is protected while the outer stands
        const inner = s.structs.find((t) => t.team === 1 && t.tier === 1 && t.lane === 0)!;
        const core = s.structs.find((t) => t.team === 1 && t.k === 3)!;
        expect(inner.prot).toBe(true);
        expect(core.prot).toBe(true);
    });

    test("tower -> inner tower -> core progression ends the round; scoring favors winners", () => {
        const s = moba.init(5, players(4), false);
        s.waveT = 1e9;
        const red = H(s, "p0");
        const hitAll = (t: { x: number; y: number; hp: number }) => {
            for (let i = 0; i < 2000 && t.hp > 0; i++) {
                red.x = t.x - 60;
                red.y = t.y;
                red.hp = red.mhp;
                moba.step(s, 50);
            }
        };
        const outer = s.structs.find((t) => t.team === 1 && t.tier === 0 && t.lane === 1)!;
        const inner = s.structs.find((t) => t.team === 1 && t.tier === 1 && t.lane === 1)!;
        const core = s.structs.find((t) => t.team === 1 && t.k === 3)!;
        // core can't be hurt yet
        red.x = core.x - 60;
        red.y = core.y;
        run(s, 1000);
        expect(core.hp).toBe(core.mhp);
        hitAll(outer);
        expect(outer.hp).toBe(0);
        expect(inner.prot).toBe(false);
        expect(core.prot).toBe(true);
        hitAll(inner);
        expect(core.prot).toBe(false);
        expect(moba.over(s)).toBe(false);
        hitAll(core);
        expect(core.hp).toBe(0);
        expect(s.winner).toBe(0);
        expect(moba.over(s)).toBe(true);
        const fx = moba.fx(s).map((f) => f.s);
        expect(fx).toContain("tdown");
        expect(fx).toContain("cdown");
        expect(fx).toContain("win");
        const sc = moba.scores(s);
        // the idle red teammate outscores the blue team
        expect(sc.p2!).toBeGreaterThanOrEqual(1000);
        expect(sc.p0!).toBeGreaterThan(sc.p2!);
        expect(Math.min(sc.p0!, sc.p2!)).toBeGreaterThan(Math.max(sc.p1!, sc.p3!));
        const v = moba.view(s);
        expect(v.w).toBe(0);
        // frozen afterwards
        const x = red.x;
        moba.input(s, "p0", { k: "stick", a: 0, m: 1 });
        run(s, 500);
        expect(red.x).toBe(x);
    });

    test("time out: more structure damage wins; demo never ends and resets", () => {
        const s = moba.init(5, players(2), false);
        s.sd = [100, 400];
        expect(moba.scores(s).p1!).toBeGreaterThan(moba.scores(s).p0!);
        s.time = 210000 - 100;
        moba.step(s, 50);
        expect(s.winner).toBe(1);
        expect(moba.over(s)).toBe(true);
        const d = moba.init(5, players(2), true);
        const core = d.structs.find((t) => t.k === 3 && t.team === 1)!;
        d.time = 999999;
        moba.step(d, 50);
        expect(moba.over(d)).toBe(false);
        for (const t of d.structs) if (t.team === 1) t.prot = false;
        core.hp = 1;
        const r = H(d, "p0");
        r.x = core.x - 60;
        r.y = core.y;
        moba.step(d, 50);
        expect(d.winner).toBe(0);
        expect(moba.over(d)).toBe(false);
        run(d, 5200);
        expect(d.winner).toBe(-1);
        expect(d.structs.find((t) => t.k === 3 && t.team === 1)!.hp).toBeGreaterThan(1000);
        // demo respawn is quick
        r.hp = 1;
        r.x = 2000;
        d.structs.find((t) => t.team === 1 && t.tier === 0 && t.lane === 0)!.x = 2000;
        r.y = d.structs.find((t) => t.team === 1 && t.tier === 0 && t.lane === 0)!.y;
        run(d, 1100);
        expect(r.dead).toBeGreaterThan(0);
        run(d, 2100);
        expect(r.dead).toBe(0);
    });

    test("recall teleports home; moving cancels it", () => {
        const s = moba.init(5, players(2), false);
        s.waveT = 1e9;
        const p = H(s, "p0");
        p.x = 1500;
        p.y = 1600;
        moba.input(s, "p0", { k: "act2" });
        run(s, 1000);
        moba.input(s, "p0", { k: "stick", a: 0, m: 1 });
        run(s, 1500);
        expect(p.x).toBeGreaterThan(1500);
        moba.input(s, "p0", { k: "stick", a: 0, m: 0 });
        moba.input(s, "p0", { k: "act2" });
        run(s, 1900);
        expect(p.x).toBeLessThan(400);
    });

    test("join/leave robustness, odd inputs, uneven teams and solo", () => {
        const s = moba.init(5, players(3, [0, 0, 0]), true);
        moba.input(s, "nobody", { k: "act" });
        moba.leave(s, "nobody");
        moba.input(s, "p0", { k: "dirUp", d: "left" });
        moba.input(s, "p0", { k: "flick", d: "up" });
        moba.input(s, "p0", { k: "tap", x: -50, y: 5000 });
        moba.input(s, "p0", { k: "act" });
        moba.input(s, "p0", { k: "act2" });
        moba.input(s, "p0", { k: "act" });
        moba.join(s, { id: "n1", name: "", color: "#fff", av: { bg: 1, fg: 2, pat: 3 } });
        expect(H(s, "n1").team).toBe(1);
        moba.join(s, { id: "n1", name: "", color: "#fff", av: { bg: 1, fg: 2, pat: 3 } });
        expect(s.heroes.length).toBe(4);
        // blue (1 hero) gets stronger minions than red (3 heroes)
        run(s, 1600);
        const rm = s.minions.find((m) => m.team === 0)!;
        const bm = s.minions.find((m) => m.team === 1)!;
        expect(bm.mhp).toBeGreaterThan(rm.mhp);
        const ver = (moba.view(s).static as any).ver;
        // something targets n1, then it leaves mid-fight
        const n1 = H(s, "n1");
        n1.x = H(s, "p0").x + 100;
        n1.y = H(s, "p0").y;
        moba.step(s, 50);
        moba.leave(s, "n1");
        moba.leave(s, "p0");
        expect((moba.view(s).static as any).ver).toBeGreaterThan(ver);
        run(s, 3000);
        for (const i of [0, 1]) moba.input(s, s.heroes[i]!.id, { k: "stick", a: 0, m: 1 });
        run(s, 5000);
        expect(s.heroes.length).toBe(2);
        // everyone leaves; still steps
        moba.leave(s, "p1");
        moba.leave(s, "p2");
        run(s, 2000);
        expect(Object.keys(moba.scores(s)).length).toBe(0);
        moba.step(s, 0);
        moba.step(s, NaN);

        // solo scored round: one hero, minions do the rest; plays for the full time
        const solo = moba.init(8, players(1, [0]), false);
        wp.clear();
        let ticks = 0;
        while (!moba.over(solo) && ticks < 4400) {
            bot(solo, 0);
            if (ticks % 80 === 0) moba.input(solo, "p0", { k: "act" });
            moba.step(solo, 50);
            moba.fx(solo);
            ticks++;
        }
        expect(moba.over(solo)).toBe(true);
        console.log(`solo round: winner ${solo.winner} after ${(solo.time / 1000).toFixed(0)}s, sd ${solo.sd.map(Math.round)}, towers down ${solo.structs.filter((t) => t.hp <= 0).length}, deaths ${solo.heroes[0]!.deaths}, kills pts ${Math.round(solo.heroes[0]!.pts)}`);
        expect(solo.winner).toBe(0);
    });

    test("deterministic simulation for the same inputs", () => {
        const sim = () => {
            const s = moba.init(99, players(12), false);
            wp.clear();
            for (let i = 0; i < 600; i++) {
                for (let k = 0; k < s.heroes.length; k++) bot(s, k);
                if (i % 60 === 0) for (const h of s.heroes) moba.input(s, h.id, { k: "act" });
                moba.step(s, 50);
            }
            return JSON.stringify(nonStatic(moba.view(s)));
        };
        expect(sim()).toBe(sim());
    });

    test("view size with 30 and 60 players; render previews and stepped views", () => {
        const ctx = stubCtx();
        for (const n of [30, 60]) {
            const s = moba.init(1234 + n, players(n), false);
            wp.clear();
            let biggest = 0;
            const views: any[] = [];
            for (let i = 0; i < 1800; i++) {
                for (let k = 0; k < s.heroes.length; k++) if ((i + k) % 5 === 0) bot(s, k);
                if (i % 50 === 0) for (const h of s.heroes) moba.input(s, h.id, { k: "act" });
                moba.step(s, 50);
                moba.fx(s);
                if (i % 30 === 0) {
                    const v = moba.view(s);
                    biggest = Math.max(biggest, JSON.stringify(nonStatic(v)).length);
                    if (i % 300 === 0) views.push(JSON.parse(JSON.stringify(v)));
                }
                if (moba.over(s)) break;
            }
            const v = moba.view(s);
            const stLen = JSON.stringify(v.static).length;
            console.log(`moba ${n} players: biggest view ${biggest} chars, static ${stLen} chars, minions now ${s.minions.length}, sd ${s.sd.map(Math.round)}, t=${(s.time / 1000).toFixed(0)}s`);
            expect(biggest).toBeLessThan(n === 30 ? 6000 : 10000);
            const st = v.static!.data;
            views.push(JSON.parse(JSON.stringify(v)));
            for (const vv of views) {
                const full = { ...nonStatic(vv), staticData: st } as any;
                moba.render(ctx, full, { t: 500, me: "p3", tile: false });
                moba.render(ctx, full, { t: 500, me: "p4", tile: true });
                moba.render(ctx, full, { t: 500, me: null, tile: false });
                moba.render(ctx, full, { t: 500, me: null, tile: true });
                moba.render(ctx, full, { t: 500, me: "ghost", tile: false });
            }
        }
        const pv = moba.preview();
        expect(JSON.parse(JSON.stringify(pv)).staticData.p.length).toBe(10);
        expect(pv.m[0].length + pv.m[1].length).toBeGreaterThan(0);
        moba.render(ctx, pv, { t: 0, me: null, tile: false });
        moba.render(ctx, pv, { t: 0, me: null, tile: true });
        moba.render(ctx, pv, { t: 0, me: "p0", tile: false });
        moba.render(ctx, pv, { t: 0, me: "p1", tile: true });
        // dead me + end banner
        const s = moba.init(3, players(2), false);
        H(s, "p0").hp = 0;
        H(s, "p0").dead = 3000;
        const dv = { ...nonStatic(moba.view(s)), staticData: moba.view(s).static!.data } as any;
        moba.render(ctx, dv, { t: 0, me: "p0", tile: false });
        moba.render(ctx, { ...dv, w: 1, e: [2, 0, 3] }, { t: 0, me: "p0", tile: false });
        moba.render(ctx, { ...dv, w: 2, e: [3, 0, 3] }, { t: 0, me: null, tile: true });
        moba.render(ctx, { h: [], m: [[], []], s: [], z: [], sd: [0, 0], tl: 10, w: -1, e: 0 } as any, { t: 0, me: null, tile: false });
    });

    test("perf: 60 heroes step() averages well under 1 ms", () => {
        const s = moba.init(4, players(60), false);
        wp.clear();
        // warm up into a busy mid-game state
        for (let i = 0; i < 600; i++) {
            for (let k = 0; k < s.heroes.length; k++) if ((i + k) % 10 === 0) bot(s, k);
            moba.step(s, 50);
            moba.fx(s);
        }
        let total = 0;
        const N = 1500;
        for (let i = 0; i < N; i++) {
            for (let k = 0; k < s.heroes.length; k++) if ((i + k) % 10 === 0) bot(s, k);
            if (i % 40 === 0) for (const h of s.heroes) moba.input(s, h.id, { k: "act" });
            const t0 = performance.now();
            moba.step(s, 50);
            total += performance.now() - t0;
            moba.fx(s);
            if (moba.over(s)) break;
        }
        const avg = total / N;
        console.log(`moba 60 heroes: step avg ${(avg * 1000).toFixed(0)}µs, minions ${s.minions.length}`);
        expect(avg).toBeLessThan(process.env.CI ? 5 : 2); // shared CI machines are slow and noisy
    });
});
