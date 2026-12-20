import hostPage from "../client/host.html";
import indexPage from "../client/index.html";
import playPage from "../client/play.html";
import soloPage from "../client/solo.html";
import { CODE_LENGTH, normalizeCode } from "../shared/protocol";
import { candidates, joinUrl, pickAddress, qrTerminal } from "./address";
import { Lobby } from "./lobby";
import { CLOSE, safe, type SocketData } from "./room";
import { allowMessage, excerpt, limitKey, newBucket, parseClientMsg, RateLimiter, rateCheck, Strikes } from "./validate";

// Settings (environment variables):
//   PORT          port to listen on (default 3000)
//   BIND          address to listen on (default 0.0.0.0; use 127.0.0.1 behind nginx)
//   ARCADE_URL    public URL players use, e.g. https://arcade.example.com/ (otherwise the LAN address is shown)
//   ARCADE_HOST   LAN address to show instead of the auto-picked one
const PORT = Number(process.env.PORT ?? 3000);
const BIND = process.env.BIND ?? "0.0.0.0";
const DEV = process.argv.includes("--hot") || process.env.ARCADE_DEV === "1";
const PUBLIC_URL = process.env.ARCADE_URL ? process.env.ARCADE_URL.replace(/\/*$/, "/") : undefined;

let override = process.env.ARCADE_HOST;
let currentBase = "";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** Behind nginx (public site) nobody is "local": only a laptop host at the keyboard is. */
const BEHIND_PROXY = !!PUBLIC_URL || LOOPBACK.has(BIND) || BIND === "localhost";

/** Visitor address. Behind nginx (a loopback connection carrying X-Real-IP) use the forwarded one. */
function visitor(req: Request, ip: string): { ip: string; local: boolean } {
    const fwd = req.headers.get("x-real-ip");
    if (LOOPBACK.has(ip) && fwd && fwd.length <= 64) return { ip: fwd, local: false };
    return { ip: ip.replace(/^::ffff:/, ""), local: LOOPBACK.has(ip) && !BEHIND_PROXY };
}

/** Browsers always send Origin on WebSockets: it must be this site, so other sites can't drive a host screen. */
function sameOrigin(req: Request): boolean {
    const origin = req.headers.get("origin");
    if (!origin) return true; // not a browser (bots, tools)
    try {
        return new URL(origin).host === req.headers.get("host");
    } catch {
        return false;
    }
}

// Devices report boot info and JavaScript errors here so phone problems show up in the server log.
const logPerIp = new RateLimiter(20 / 60, 20);
const logAll = { tokens: 200, at: Date.now() };
async function clientLog(req: Request, ip: string): Promise<Response> {
    if (!req.headers.get("origin") || !sameOrigin(req)) return new Response("Forbidden", { status: 403 });
    if (!logPerIp.allow(limitKey(ip)) || !allowMessage(logAll, Date.now(), 200 / 60, 200)) return new Response("slow down", { status: 429 });
    // Strip control characters and bidirectional overrides so nothing can mess with the log viewer.
    const body = (await req.text()).slice(0, 2000).replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ");
    console.log(`\x1b[33m[device ${ip}]\x1b[0m ${body}`);
    return new Response("ok");
}

/** Wrong group codes: 30 per 10 minutes per address, then lookups are refused. */
const badCodes = new Strikes(30, 10 * 60_000);
/** Right after a restart every open tab returns with an old code, so allow more then (but not unlimited). */
const badCodesAfterRestart = new Strikes(200, 10 * 60_000);
/** After a restart every open tab returns with a code we no longer know: don't count those. */
const STARTED = Date.now();
const GRACE_MS = 15 * 60_000;
/** Host sockets must ask for a group promptly. */
const HOST_OPEN_MS = 10_000;

const server = Bun.serve<SocketData>({
    port: PORT,
    hostname: BIND,
    development: DEV,
    routes: {
        "/": indexPage,
        "/host": hostPage,
        "/play": playPage,
        "/solo": soloPage,
    },
    fetch(req, srv) {
        const url = new URL(req.url);
        const who = visitor(req, srv.requestIP(req)?.address ?? "");
        if (url.pathname === "/ws") {
            if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
            const data: SocketData = {
                ...who,
                host: url.searchParams.get("role") === "host",
                want: normalizeCode(url.searchParams.get("room") ?? ""),
                bucket: newBucket(),
            };
            if (srv.upgrade(req, { data })) return undefined;
            return new Response("WebSocket upgrade failed", { status: 400 });
        }
        if (url.pathname === "/log" && req.method === "POST") return clientLog(req, who.ip);
        // Short join links: /KQMX → the join page for group KQMX.
        const m = new RegExp(`^/([A-Za-z]{${CODE_LENGTH}})/?$`).exec(url.pathname);
        if (m) return Response.redirect(`/play?room=${m[1]!.toUpperCase()}`, 302);
        return new Response("Not found", { status: 404 });
    },
    websocket: {
        // Compression shrinks the repetitive JSON game state a lot, which matters most on phones.
        perMessageDeflate: true,
        idleTimeout: 60,
        maxPayloadLength: 16 * 1024,
        // A client that stops reading is dropped instead of queueing data until memory runs out.
        backpressureLimit: 512 * 1024,
        closeOnBackpressureLimit: true,
        open(ws) {
            safe("ws open", () => {
                if (ws.data.host) {
                    // Must send {t:"host", cmd:"open"} soon, or it is hung up on.
                    setTimeout(() => safe("host timeout", () => !ws.data.room && ws.close(CLOSE.protocol, "no open")), HOST_OPEN_MS);
                    return;
                }
                const key = limitKey(ws.data.ip);
                const restarting = Date.now() - STARTED < GRACE_MS;
                const blocked = badCodes.blocked(key) || badCodesAfterRestart.blocked(key);
                const room = blocked ? undefined : lobby.get(ws.data.want);
                if (!room && !ws.data.local) {
                    if (restarting) badCodesAfterRestart.add(key);
                    else if (!lobby.wasRecent(ws.data.want)) badCodes.add(key);
                }
                if (!room) {
                    ws.send(JSON.stringify({ t: "noRoom" }));
                    ws.close(CLOSE.noRoom, "no such group");
                    return;
                }
                room.openPlayer(ws);
            });
        },
        close(ws) {
            safe("ws close", () => ws.data.room?.close(ws));
        },
        message(ws, raw) {
            safe("ws message", () => {
                const rate = rateCheck(ws.data.bucket);
                if (rate === "skip") return; // over the normal rate: ignore, don't punish
                const msg = rate === "ok" ? parseClientMsg(raw, ws.data.host) : undefined;
                const drop = (why: string) => {
                    const where = ws.data.room ? `[${ws.data.room.code}] ` : "";
                    console.log(`${where}dropped ${ws.data.host ? "host" : (ws.data.id ?? "player")} from ${ws.data.ip}: ${why}`);
                    ws.close(CLOSE.protocol, "protocol error");
                };
                if (rate === "flood") return drop("flooding (over 500 messages a second)");
                if (!msg) return drop(`bad message: ${excerpt(raw)}`);
                const room = ws.data.room;
                if (ws.data.host && !room) {
                    if (msg.t === "host" && msg.cmd === "open") lobby.openHost(ws, msg.code, msg.key).catch((err) => console.error("openHost:", err));
                    else if (msg.t === "ping") ws.send(JSON.stringify({ t: "pong", c: msg.c, now: Date.now() }));
                    return;
                }
                if (!room || (msg.t === "host" && msg.cmd === "open")) return; // already hosting
                if (msg.t === "host" && msg.cmd === "close") {
                    if (room.hosts.has(ws)) lobby.close(room, "group closed by host");
                    return;
                }
                if (!room.message(ws, msg)) drop(`view of no game: ${excerpt(raw)}`);
            });
        },
    },
});

const lobby = new Lobby({
    publish: (topic, msg) => {
        server.publish(topic, msg);
    },
    baseUrl: () => currentBase,
    addresses: () => (PUBLIC_URL ? [] : candidates().map((c) => c.address)),
    onAddress: (host) => {
        // Only accept addresses this machine actually has.
        if (PUBLIC_URL || (host && !candidates().some((c) => c.address === host))) return;
        override = host || undefined;
        refreshAddress(true);
    },
});

async function refreshAddress(force = false) {
    const base = PUBLIC_URL ?? joinUrl(pickAddress(override), PORT);
    if (base === currentBase && !force) return;
    currentBase = base;
    await lobby.updateAllJoins();
    console.log(`\n  Arcade at:  \x1b[1m${base}\x1b[0m`);
    if (!PUBLIC_URL) console.log(await qrTerminal(base));
    console.log(`  Listening on ${BIND}:${PORT}\n`);
}

await refreshAddress(true);
if (!PUBLIC_URL) setInterval(() => refreshAddress(), 5000);
