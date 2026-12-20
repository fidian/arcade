// Every frame of every solo game, from fresh starts and from deep into a game (late levels,
// big tiles, long runs), must produce a view the server accepts. A view the server refused
// once cost a real player their seat, so this guards against that class of bug.
import { expect, test } from "bun:test";
import { games } from "../shared/games/index";
import { validSoloView } from "../server/views";
import { MAX_MSG_BYTES, parseClientMsg } from "../server/validate";
import { Rng } from "../shared/rng";
import { startLevel } from "../shared/games/maze/index";
import { setupLevel } from "../shared/games/memory/index";
import { startWave } from "../shared/games/defense/index";

// Start deep into a game: late levels are where values get biggest.
function deepen(id: string, s: any, r: Rng, depth: number) {
    if (id === "blocks") { s.level = depth * 3; s.lines = depth * 30; s.score = depth * 99999; }
    if (id === "maze") { s.level = depth * 2; s.score = depth * 50000; s.lives = 5; startLevel(s); }
    if (id === "memory") { s.level = depth; s.score = depth * 5000; setupLevel(s); }
    if (id === "defense") { s.wave = depth * 3; s.score = depth * 100000; s.spare = depth % 10; startWave(s); }
    if (id === "runner") { s.dist = depth * 800; s.genZ = s.dist + 45; s.obs = []; s.coins = []; s.pows = []; s.pts = depth * 5000; s.coinCount = depth * 300; }
    if (id === "merge") { for (let i = 0; i < 16; i++) if (r.next() < 0.6) s.grid[i] = 1 + Math.floor(r.next() * Math.min(17, 3 + depth)); s.score = depth * 40000; s.best = Math.max(...s.grid); }
    if (id === "dash") { /* covered by its own long tests */ }
}
const DIRS = ["up", "down", "left", "right"] as const;

for (const g of games) {
    if (g.kind !== "solo" || g.id === "dash") continue; // dash has its own long fuzz
    test(`${g.id}: every frame's view passes the server's checks`, () => {
        for (let seed = 1; seed <= 24; seed++) {
            const r = new Rng(seed * 7919);
            const s = (g as any).init(seed * 104729);
            if (seed % 2 === 0) deepen(g.id, s, r, 1 + (seed % 12));
            const style = seed % 5;
            for (let t = 0; t < 90 * 60; t++) {
                if (r.next() < [0.15, 0.3, 0.2, 0.25, 0.05][style]!) {
                    const d = DIRS[Math.floor(r.next() * 4)]!;
                    const k = r.next();
                    const e = style === 3 && k < 0.7 ? { k: "tap", x: r.next() * 1000, y: r.next() * 1000 }
                        : k < 0.35 ? { k: "dir", d, src: r.next() < 0.5 ? "key" : "swipe" }
                        : k < 0.5 ? { k: "dirUp", d } : k < 0.75 ? { k: "act" } : k < 0.85 ? { k: "act2" } : k < 0.93 ? { k: "flick", d } : { k: "stick", a: r.next() * 6 - 3, m: r.next() };
                    (g as any).input(s, e);
                }
                (g as any).step(s, r.next() < 0.03 ? 50 : r.next() < 0.5 ? 16.7 : 8.3);
                const msg = JSON.stringify({ t: "solo", score: (g as any).score(s), over: (g as any).over(s), v: (g as any).view(s) });
                const parsed = parseClientMsg(msg, false) as any;
                const ok = !!parsed && validSoloView(g.id, parsed.v) && msg.length <= MAX_MSG_BYTES;
                if (!ok) throw new Error(`seed ${seed} frame ${t}: ${msg.slice(0, 300)}`);
                if ((g as any).over(s)) break;
            }
        }
        expect(true).toBe(true);
    }, 60_000);
}
