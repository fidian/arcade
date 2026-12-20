import { describe, expect, test } from "bun:test";
import { decodeBody, snake, type SnakeState } from "../shared/games/snake/index";
import type { ArenaPlayer } from "../shared/types";
import { DIRS } from "../shared/draw";
import { stubCtx } from "./stubCanvas";
import { renderAllWays, testPlayer, testPlayers } from "./badgeStub";

const players = (n: number): ArenaPlayer[] => testPlayers(n);
const tick = (s: SnakeState, n = 1) => {
    for (let i = 0; i < n; i++) snake.step(s, 50);
};
const get = (s: SnakeState, id: string) => s.snakes.find((x) => x.id === id)!;
/** Place a snake: head at (x,y), body extending opposite to dir. */
function place(s: SnakeState, id: string, x: number, y: number, dir: "up" | "down" | "left" | "right", len = 5) {
    const sn = get(s, id);
    const [dx, dy] = DIRS[dir];
    sn.body = [];
    for (let i = 0; i < len; i++) sn.body.push((y - dy * i) * s.w + (x - dx * i));
    sn.dir = dir;
    sn.q = [];
    sn.inv = 0;
    sn.acc = 0;
    sn.alive = true;
}

describe("snake arena", () => {
    test("init is deterministic and sized by player count", () => {
        const a = snake.init(9, players(4), false);
        const b = snake.init(9, players(4), false);
        expect(a.snakes.map((x) => x.body)).toEqual(b.snakes.map((x) => x.body));
        expect(a.food).toEqual(b.food);
        expect(a.w).toBe(68);
        expect(snake.init(1, players(30), false).w).toBe(120);
        expect(a.foodN).toBeGreaterThan(50);
    });

    test("snakes move one cell every 3 ticks; boost every 2", () => {
        const s = snake.init(1, players(1), true);
        s.food.fill(0);
        s.foodN = 0;
        place(s, "p0", 20, 20, "right");
        tick(s, 2);
        expect(get(s, "p0").body[0]).toBe(20 * s.w + 20);
        tick(s, 1);
        expect(get(s, "p0").body[0]).toBe(20 * s.w + 21);
        snake.input(s, "p0", { k: "act" });
        tick(s, 4);
        expect(get(s, "p0").body[0]).toBe(20 * s.w + 23);
    });

    test("turns are buffered, 180 reversal ignored", () => {
        const s = snake.init(1, players(1), true);
        place(s, "p0", 20, 20, "right");
        snake.input(s, "p0", { k: "dir", d: "left", src: "key" });
        expect(get(s, "p0").q).toEqual([]);
        snake.input(s, "p0", { k: "dir", d: "up", src: "key" });
        snake.input(s, "p0", { k: "dir", d: "left", src: "swipe" });
        expect(get(s, "p0").q).toEqual(["up", "left"]);
        tick(s, 3);
        expect(get(s, "p0").body[0]).toBe(19 * s.w + 20);
        tick(s, 3);
        expect(get(s, "p0").body[0]).toBe(19 * s.w + 19);
    });

    test("stick steers, but ignores diagonals and sticks that echo a dir", () => {
        const s = snake.init(1, players(1), true);
        place(s, "p0", 20, 20, "right");
        snake.input(s, "p0", { k: "stick", a: Math.PI / 2, m: 1 }); // down
        expect(get(s, "p0").q).toEqual(["down"]);
        snake.input(s, "p0", { k: "stick", a: (3 * Math.PI) / 4, m: 1 }); // diagonal
        expect(get(s, "p0").q).toEqual(["down"]);
    });

    test("eating food grows the snake and plays a personal sound", () => {
        const s = snake.init(1, players(1), true);
        place(s, "p0", 20, 20, "right");
        s.food[20 * s.w + 21] = 1;
        s.foodN++;
        snake.fx(s);
        tick(s, 3);
        expect(snake.fx(s)).toContainEqual({ p: "p0", s: "eat" });
        tick(s, 3);
        expect(get(s, "p0").body.length).toBe(6);
        expect(snake.scores(s).p0).toBe(6);
    });

    test("walls kill; demo mode respawns after ~1.5s with invulnerability", () => {
        const s = snake.init(1, players(1), true);
        place(s, "p0", s.w - 1, 10, "right");
        tick(s, 3);
        expect(get(s, "p0").alive).toBe(false);
        expect(snake.alive(s, "p0")).toBe(true);
        expect(snake.over(s)).toBe(false);
        tick(s, 31);
        expect(get(s, "p0").alive).toBe(true);
        expect(get(s, "p0").inv).toBeGreaterThan(0);
    });

    test("running into another body kills you and credits the owner", () => {
        const s = snake.init(2, players(3), false);
        place(s, "p0", 20, 20, "right");
        place(s, "p2", 50, 50, "left");
        // p1 lies vertically across p0's path at x=21 (head at y=22, moving down).
        const sn1 = get(s, "p1");
        sn1.body = [22 * s.w + 21, 21 * s.w + 21, 20 * s.w + 21, 19 * s.w + 21, 18 * s.w + 21];
        sn1.dir = "down";
        sn1.acc = -100; // keep p1 still
        sn1.inv = 0;
        tick(s, 3);
        expect(get(s, "p0").alive).toBe(false);
        expect(get(s, "p1").kills).toBe(1);
        expect(snake.scores(s).p1).toBe(5 + 5);
        expect(snake.alive(s, "p0")).toBe(false);
        // Corpse turned into food.
        expect(s.food[20 * s.w + 19]).toBe(1);
    });

    test("head-on collision kills both; over() when one left", () => {
        const s = snake.init(3, players(3), false);
        place(s, "p0", 20, 20, "right");
        place(s, "p1", 22, 20, "left");
        place(s, "p2", 60, 50, "left");
        tick(s, 3);
        expect(get(s, "p0").alive).toBe(false);
        expect(get(s, "p1").alive).toBe(false);
        expect(get(s, "p1").kills + get(s, "p0").kills).toBe(0);
        expect(snake.over(s)).toBe(true);
    });

    test("self collision kills", () => {
        const s = snake.init(3, players(1), false);
        place(s, "p0", 20, 20, "right", 8);
        snake.input(s, "p0", { k: "dir", d: "down", src: "key" });
        snake.input(s, "p0", { k: "dir", d: "left", src: "key" });
        tick(s, 6);
        snake.input(s, "p0", { k: "dir", d: "up", src: "key" });
        tick(s, 3);
        expect(get(s, "p0").alive).toBe(false);
        expect(snake.over(s)).toBe(true); // single player out
    });

    test("boost burns length down to the minimum, dropping food", () => {
        const s = snake.init(3, players(1), true);
        place(s, "p0", 10, 30, "right", 6);
        const before = s.foodN;
        snake.input(s, "p0", { k: "act" });
        expect(get(s, "p0").boost).toBeGreaterThan(0);
        tick(s, 40);
        expect(get(s, "p0").body.length).toBe(4);
        expect(s.foodN).toBeGreaterThanOrEqual(before + 1);
        expect(snake.scores(s).p0).toBe(6);
    });

    test("join/leave in practice", () => {
        const s = snake.init(3, players(2), true);
        const v0 = snake.view(s).static!.ver;
        snake.join(s, testPlayer("new", 7));
        expect(get(s, "new").alive).toBe(true);
        snake.leave(s, "p0");
        expect(s.snakes.length).toBe(2);
        expect(snake.view(s).static!.ver).toBeGreaterThan(v0);
    });

    test("body encoding round-trips", () => {
        const s = snake.init(3, players(1), true);
        place(s, "p0", 20, 20, "right", 6);
        snake.input(s, "p0", { k: "dir", d: "down", src: "key" });
        tick(s, 6);
        const e = snake.view(s).s[0]! as [number, number, number, string, number, number];
        const cells = decodeBody(e[1], e[2], e[3]);
        expect(cells.map(([x, y]) => y * s.w + x)).toEqual(get(s, "p0").body);
    });

    test("30 players: view stays compact and renders everywhere", () => {
        const ps = players(30);
        const s = snake.init(1234, ps, true);
        const ctx = stubCtx();
        let max = 0;
        let maxNoStatic = 0;
        for (let i = 0; i < 20 * 20; i++) {
            // Bots: turn pseudo-randomly, boost sometimes.
            for (let p = 0; p < ps.length; p++) {
                if ((i + p * 7) % 9 === 0) snake.input(s, ps[p]!.id, { k: "dir", d: (["up", "down", "left", "right"] as const)[(i * 3 + p) % 4]!, src: "key" });
                if ((i + p) % 97 === 0) snake.input(s, ps[p]!.id, { k: "act" });
            }
            snake.step(s, 50);
            snake.fx(s);
            const v = snake.view(s);
            const len = JSON.stringify(v).length;
            const { static: st, ...rest } = v;
            max = Math.max(max, len);
            maxNoStatic = Math.max(maxNoStatic, JSON.stringify(rest).length);
            if (i % 50 === 0) {
                const rv = { ...rest, staticData: st!.data as any };
                snake.render(ctx, rv, { t: i * 50, me: "p3", tile: false });
                snake.render(ctx, rv, { t: i * 50, me: "p3", tile: true });
                snake.render(ctx, rv, { t: i * 50, me: null, tile: false });
                snake.render(ctx, rv, { t: i * 50, me: "nobody", tile: true });
                snake.render(ctx, rest as any, { t: 0, me: "p1", tile: false }); // static not received yet
            }
        }
        console.log(`snake view: max ${max} bytes with static, ${maxNoStatic} per tick`);
        expect(max).toBeLessThan(6000);
    });

    test("preview renders", () => {
        renderAllWays(snake, snake.preview(), "a");
        renderAllWays(snake, snake.preview(), "b");
    });

    test("static roster carries each badge; per-tick view has no badges", () => {
        const ps = players(3);
        const s = snake.init(5, ps, true);
        const v = snake.view(s);
        const st = v.static!.data as { p: [string, number[]][] };
        expect(st.p).toEqual(ps.map((p) => [p.id, [p.av.bg, p.av.fg, p.av.pat]]));
        const v0 = v.static!.ver;
        snake.join(s, testPlayer("late", 9));
        const v2 = snake.view(s);
        expect(v2.static!.ver).toBeGreaterThan(v0);
        const late = testPlayer("late", 9).av;
        expect((v2.static!.data as typeof st).p.at(-1)).toEqual(["late", [late.bg, late.fg, late.pat]]);
    });

    test("stepped views render with badges, me alive / dead / absent", () => {
        const s = snake.init(8, players(4), true);
        for (let i = 0; i < 30; i++) snake.step(s, 50);
        get(s, "p1").alive = false;
        get(s, "p1").body = [];
        const { static: st, ...rest } = snake.view(s);
        const rv = { ...rest, staticData: st!.data as any };
        for (const me of ["p0", "p1", "zz"]) renderAllWays(snake, rv, me);
    });
});

describe("sending only changes", () => {
    const strip = (v: any) => {
        const { static: _s, ...rest } = v;
        return JSON.parse(JSON.stringify(rest));
    };
    const dirs = ["up", "down", "left", "right"] as const;

    test("patch(prev, diff(prev, next)) rebuilds next exactly, through joins, deaths, boosts and leaves", () => {
        for (const [seed, n, demo] of [[1, 30, true], [2, 6, false], [3, 1, true], [4, 60, true]] as const) {
            const s = snake.init(seed, testPlayers(n), demo);
            let prev = strip(snake.view(s));
            let rng = seed * 7919;
            const rand = () => ((rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648);
            let full = 0;
            let changes = 0;
            let fullBytes = 0;
            let changeBytes = 0;
            for (let t = 0; t < 1500; t++) {
                for (const sn of s.snakes) {
                    const r = rand();
                    if (r < 0.15) snake.input(s, sn.id, { k: "dir", d: dirs[Math.floor(rand() * 4)]!, src: "key" });
                    else if (r < 0.17) snake.input(s, sn.id, { k: "act" });
                }
                if (t === 400) snake.join(s, testPlayer("late", 5));
                if (t === 900) snake.leave(s, s.snakes[0]!.id);
                snake.step(s, 50);
                snake.fx(s);
                const next = strip(snake.view(s));
                const d = snake.diff!(prev, next);
                fullBytes += JSON.stringify(next).length;
                if (d === null) full++;
                else {
                    changes++;
                    changeBytes += JSON.stringify(d).length;
                    // Exactly what a phone does: JSON in, patch the view it has.
                    expect(snake.patch!(JSON.parse(JSON.stringify(prev)), JSON.parse(JSON.stringify(d)))).toEqual(next);
                }
                prev = next;
            }
            expect(changes).toBeGreaterThan(1400);
            if (n >= 30) {
                // Whole views every tick were ~2.5 KB with 30 players; changes are a small fraction.
                expect(changeBytes / changes).toBeLessThan((fullBytes / 1500) * 0.2);
                console.log(`snake ${n} players: whole view ${Math.round(fullBytes / 1500)} B, changes ${Math.round(changeBytes / changes)} B per tick (${full} whole)`);
            }
        }
    });
});
