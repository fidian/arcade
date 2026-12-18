// Simulated players for testing the server and filling the host screen.
// Usage: bun run bots <count> <group code> [server]   e.g. bun run bots 30 KQMX
//        server defaults to ws://localhost:3000 (use wss://arcade.example.com for a live site)
import { randomAvatar } from "../shared/avatar";
import { getGame } from "../shared/games/index";
import { normalizeCode, type PhaseInfo, type ServerMsg } from "../shared/protocol";
import type { Dir, Input, SoloGame } from "../shared/types";

const count = Number(process.argv[2] ?? 10);
const code = normalizeCode(process.argv[3] ?? "");
if (!code) {
    console.error("Usage: bun run bots <count> <group code> [server]");
    process.exit(1);
}
const base = `${(process.argv[4] ?? "ws://localhost:3000").replace(/\/+$/, "")}/ws?room=${code}`;
const DIRS: Dir[] = ["up", "down", "left", "right"];

let bytes = 0;
let msgs = 0;

function bot(n: number) {
    const ws = new WebSocket(base);
    let me = "";
    let phase: PhaseInfo | null = null;
    let solo: any = null;
    let soloKey = "";
    let offset = 0;

    const send = (m: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
    const rnd = (a: number) => Math.floor(Math.random() * a);

    function randomInput(): Input {
        const r = Math.random();
        if (r < 0.55) return { k: "dir", d: DIRS[rnd(4)]!, src: "swipe" };
        if (r < 0.8) return { k: "stick", a: (Math.random() * 2 - 1) * Math.PI, m: 1 };
        if (r < 0.9) return { k: "act" };
        return { k: "tap", x: rnd(1000), y: rnd(1000) };
    }

    ws.onclose = (e) => {
        if (e.code >= 4000) console.log(`bot ${n} closed by server: ${e.code} ${e.reason}`);
    };
    ws.onmessage = (e) => {
        bytes += String(e.data).length;
        msgs++;
        const msg = JSON.parse(String(e.data)) as ServerMsg;
        if (msg.t === "needAvatar" || msg.t === "taken") send({ t: "hello", av: randomAvatar(new Set(msg.taken)) });
        if (msg.t === "welcome") {
            me = msg.id;
            offset = msg.now - Date.now();
        }
        if (msg.t === "phase") {
            phase = msg;
            const g = msg.gameId ? getGame(msg.gameId) : undefined;
            const key = `${msg.phase === "demo" ? "d" : "r"}${msg.round}:${msg.seed}`;
            if (g?.kind === "solo" && key !== soloKey && (msg.phase === "demo" || msg.phase === "countdown")) {
                soloKey = key;
                solo = g.init(msg.seed);
            }
            if (!g || g.kind !== "solo") solo = null;
        }
    };

    let tick = 0;
    setInterval(() => {
        if (!phase || !me) return;
        const g = phase.gameId ? getGame(phase.gameId) : undefined;
        if (!g) return;
        const started = Date.now() + offset >= phase.startAt;
        const active = phase.phase === "demo" || (phase.phase === "playing" && started && phase.participants.includes(me));
        tick++;
        if (g.kind === "solo" && solo) {
            const sg = g as SoloGame;
            if (active && !sg.over(solo)) {
                if (tick % 4 === 0) sg.input(solo, randomInput());
                sg.step(solo, 50);
            }
            sg.fx(solo);
            if (phase.phase === "demo" && sg.over(solo)) solo = sg.init(phase.seed + n);
            if (tick % 2 === 0) send({ t: "solo", score: sg.score(solo), over: sg.over(solo), v: sg.view(solo) });
        } else if (g.kind === "arena" && active && tick % 8 === 0) {
            send({ t: "in", e: randomInput() });
        }
    }, 50);
}

for (let i = 1; i <= count; i++) setTimeout(() => bot(i), i * 40);

setInterval(() => {
    console.log(`${count} bots · ${(bytes / 1024 / 5).toFixed(0)} KB/s received in total (${((bytes / 1024 / 5) / count).toFixed(1)} KB/s per bot) · ${(msgs / 5).toFixed(0)} msgs/s`);
    bytes = 0;
    msgs = 0;
}, 5000);
