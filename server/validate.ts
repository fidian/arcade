import { cleanAvatar } from "../shared/avatar";
import type { ClientMsg, HostCmd } from "../shared/protocol";
import { SIZE, type Dir, type Input } from "../shared/types";

// Everything a client sends passes through parseClientMsg(). Anything that is not
// exactly what our own pages send returns undefined, and the server then drops that
// connection: one tampered or broken client must not be able to disturb the group.

/** Largest client message accepted; solo tile views are under 8 KB. */
export const MAX_MSG_BYTES = 12 * 1024;

const DIRS = new Set<unknown>(["up", "down", "left", "right"]);
const isDir = (d: unknown): d is Dir => DIRS.has(d);
const isNum = (n: unknown, lo: number, hi: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi;
const isStr = (s: unknown, max: number): s is string => typeof s === "string" && s.length <= max;
const keys = (o: object, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));
const EPS = 1e-6;

/** Rebuild an input from known fields only. */
export function cleanInput(e: unknown): Input | undefined {
    if (!e || typeof e !== "object" || Array.isArray(e)) return;
    const o = e as Record<string, unknown>;
    switch (o.k) {
        case "dir":
            if (!keys(o, ["k", "d", "src"]) || !isDir(o.d) || (o.src !== "key" && o.src !== "swipe")) return;
            return { k: "dir", d: o.d, src: o.src };
        case "dirUp":
        case "flick":
            return keys(o, ["k", "d"]) && isDir(o.d) ? { k: o.k, d: o.d } : undefined;
        case "act":
        case "act2":
            return keys(o, ["k"]) ? { k: o.k } : undefined;
        case "tap":
            return keys(o, ["k", "x", "y"]) && isNum(o.x, 0, SIZE) && isNum(o.y, 0, SIZE) ? { k: "tap", x: o.x, y: o.y } : undefined;
        case "stick":
            return keys(o, ["k", "a", "m"]) && isNum(o.a, -Math.PI - EPS, Math.PI + EPS) && isNum(o.m, 0, 1)
                ? { k: "stick", a: o.a, m: o.m }
                : undefined;
    }
}

function cleanHostCmd(o: Record<string, unknown>): HostCmd | undefined {
    switch (o.cmd) {
        case "select":
            // An unknown game id is well-formed (a page newer than the server can send one);
            // the room ignores it rather than the host being dropped.
            return keys(o, ["t", "cmd", "game"]) && isStr(o.game, 32) ? { cmd: "select", game: o.game } : undefined;
        case "demo":
        case "countdown":
        case "end":
        case "lobby":
        case "reset":
        case "close":
            return keys(o, ["t", "cmd"]) ? { cmd: o.cmd } : undefined;
        case "kick":
            return keys(o, ["t", "cmd", "id"]) && isStr(o.id, 16) ? { cmd: "kick", id: o.id } : undefined;
        case "team":
            return keys(o, ["t", "cmd", "id", "team"]) && isStr(o.id, 16) && (o.team === 0 || o.team === 1)
                ? { cmd: "team", id: o.id, team: o.team }
                : undefined;
        case "address":
            return keys(o, ["t", "cmd", "host"]) && isStr(o.host, 64) ? { cmd: "address", host: o.host } : undefined;
        case "lock":
            return keys(o, ["t", "cmd", "on"]) && typeof o.on === "boolean" ? { cmd: "lock", on: o.on } : undefined;
    }
}

/**
 * Parse and check one message. `host` says whether this socket is a host screen:
 * host commands from a player socket (and player messages from a host) are refused.
 */
export function parseClientMsg(raw: string | Buffer, host: boolean): ClientMsg | undefined {
    if (raw.length > MAX_MSG_BYTES) return;
    let o: unknown;
    try {
        o = JSON.parse(String(raw));
    } catch {
        return;
    }
    if (!o || typeof o !== "object" || Array.isArray(o)) return;
    const m = o as Record<string, unknown>;
    switch (m.t) {
        case "ping":
            return keys(m, ["t", "c"]) && isNum(m.c, 0, Number.MAX_SAFE_INTEGER) ? { t: "ping", c: m.c } : undefined;
        case "hello": {
            if (host || !keys(m, ["t", "token", "av"])) return;
            if (m.token !== undefined && !isStr(m.token, 64)) return;
            const av = cleanAvatar(m.av);
            return av ? { t: "hello", token: m.token as string | undefined, av } : undefined;
        }
        case "in": {
            if (host || !keys(m, ["t", "e"])) return;
            const e = cleanInput(m.e);
            return e ? { t: "in", e } : undefined;
        }
        case "solo": {
            if (host || !keys(m, ["t", "score", "over", "v"])) return;
            if (!isNum(m.score, 0, 1e9) || typeof m.over !== "boolean") return;
            if (m.v !== undefined && (m.v === null || typeof m.v !== "object")) return;
            return { t: "solo", score: m.score, over: m.over, v: m.v };
        }
        case "host": {
            if (!host) return;
            if (m.cmd === "open") {
                if (!keys(m, ["t", "cmd", "code", "key"])) return;
                if ((m.code !== undefined && !isStr(m.code, 8)) || (m.key !== undefined && !isStr(m.key, 64))) return;
                return { t: "host", cmd: "open", code: m.code as string | undefined, key: m.key as string | undefined };
            }
            const c = cleanHostCmd(m);
            return c ? ({ t: "host", ...c } as ClientMsg) : undefined;
        }
    }
}

/**
 * Messages per second a socket may send on average. Messages over this are ignored, not
 * punished: a laptop mouse or trackpad dragged hard can briefly send more than our pages
 * normally do, and that is a player, not an attacker.
 */
const RATE = 100;
const BURST = 200;
/** Far beyond anything our pages send (they cap game inputs at ~40/s): only a real flood is disconnected. */
const FLOOD_RATE = 500;
const FLOOD_BURST = 1000;

export interface Bucket {
    tokens: number;
    at: number;
    /** The flood limit; sockets have one, other uses of allowMessage() don't need it. */
    hard?: { tokens: number; at: number };
}

export function newBucket(now = Date.now(), burst = BURST): Bucket {
    return { tokens: burst, at: now, hard: { tokens: FLOOD_BURST, at: now } };
}

/** "ok": handle it. "skip": over the normal rate, ignore it quietly. "flood": disconnect. */
export function rateCheck(b: Bucket, now = Date.now()): "ok" | "skip" | "flood" {
    if (b.hard && !allowMessage(b.hard, now, FLOOD_RATE, FLOOD_BURST)) return "flood";
    return allowMessage(b, now) ? "ok" : "skip";
}

/**
 * A short, log-safe excerpt of a message the server refused, so the log says what was wrong.
 * Secrets (a player's rejoin token, a host key) are blanked first, even in broken JSON.
 */
export function excerpt(raw: string | Buffer): string {
    const s = String(raw).replace(/("(?:token|key)"\s*:\s*)("(?:[^"\\]|\\.)*"?|[^,}\s]*)/g, '$1"[redacted]"');
    const cut = s.slice(0, 160).replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ");
    return `${cut}${s.length > 160 ? `… (${s.length} bytes)` : ""}`;
}

/** Token bucket. Returns false when the sender is over its rate. */
export function allowMessage(bucket: Bucket, now = Date.now(), rate = RATE, burst = BURST): boolean {
    bucket.tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 1000) * rate);
    bucket.at = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
}

/** Key for per-address limits. IPv6 users usually control a whole /64, so limit by that. */
export function limitKey(ip: string): string {
    if (!ip.includes(":") || ip.startsWith("::ffff:")) return ip.replace(/^::ffff:/, "");
    const full = ip.includes("::") ? expandV6(ip) : ip.split(":");
    return full.slice(0, 4).join(":") + "::/64";
}

function expandV6(ip: string): string[] {
    const [head, tail] = ip.split("::");
    const h = head ? head.split(":") : [];
    const t = tail ? tail.split(":") : [];
    return [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
}

/** A Map that forgets its oldest entries past `max`, so attackers can't grow it or reset it. */
class BoundedMap<V> extends Map<string, V> {
    constructor(private max: number) {
        super();
    }
    override set(k: string, v: V) {
        if (!this.has(k) && this.size >= this.max) this.delete(this.keys().next().value!);
        return super.set(k, v);
    }
}

/** Token-bucket limits per key (address), e.g. new players per address. */
export class RateLimiter {
    private map = new BoundedMap<Bucket>(20000);
    constructor(
        private rate: number,
        private burst: number,
    ) {}

    /** Would allow() succeed right now? Spends nothing. */
    peek(key: string, now = Date.now()): boolean {
        const b = this.map.get(key);
        return !b || Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.rate) >= 1;
    }

    allow(key: string, now = Date.now()): boolean {
        let b = this.map.get(key);
        if (!b) this.map.set(key, (b = newBucket(now, this.burst)));
        return allowMessage(b, now, this.rate, this.burst);
    }
}

/** Counts failed group-code lookups per address so codes can't be guessed by brute force. */
export class Strikes {
    private map = new BoundedMap<{ n: number; reset: number }>(20000);
    constructor(
        private limit: number,
        private windowMs: number,
    ) {}

    blocked(key: string, now = Date.now()): boolean {
        const s = this.map.get(key);
        return !!s && now < s.reset && s.n >= this.limit;
    }

    add(key: string, now = Date.now()) {
        const s = this.map.get(key);
        if (!s || now > s.reset) this.map.set(key, { n: 1, reset: now + this.windowMs });
        else s.n++;
    }
}
