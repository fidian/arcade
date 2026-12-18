import type { ServerWebSocket } from "bun";
import { CODE_LENGTH, CODE_LETTERS, normalizeCode, type ServerMsg } from "../shared/protocol";
import { qrSvg } from "./address";
import { CLOSE, Room, safe, TICK_MS, type SocketData } from "./room";
import { limitKey, RateLimiter } from "./validate";

type WS = ServerWebSocket<SocketData>;

/** Most groups the server will run at once. */
export const MAX_ROOMS = 20;
/**
 * Most connected players across all groups. Measured on a Raspberry Pi 4 with every group
 * running an arena game: 400 players kept the game thread at about 85% and every player at
 * the full 20 updates a second; 600 saturated it and slowed every group by a quarter.
 */
export const MAX_TOTAL_PLAYERS = 400;
/** Most live groups one visitor address may create. */
export const MAX_ROOMS_PER_IP = 2;
/** A group with nobody connected is closed after this long. */
export const IDLE_MS = 15 * 60_000;
/** When the server is full, a group idle this long may be closed to make room. */
export const EVICT_IDLE_MS = 60_000;
/** Codes of closed groups are remembered this long, so players returning to them aren't treated as guessing. */
const RECENT_MS = 2 * 60 * 60_000;
/** Groups never live longer than this. */
export const MAX_AGE_MS = 12 * 60 * 60_000;

export interface LobbyOptions {
    publish(topic: string, msg: string): void;
    /** Base URL players visit, ending in "/". */
    baseUrl(): string;
    /** LAN addresses a local host may choose between (empty when public). */
    addresses(): string[];
    /** A local host picked a different LAN address. */
    onAddress?(host: string): void;
    /** Override MAX_TOTAL_PLAYERS (tests). */
    maxPlayers?: number;
}

function randomCode(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
    return [...bytes].map((b) => CODE_LETTERS[b % CODE_LETTERS.length]).join("");
}

/** All running groups, keyed by code. */
export class Lobby {
    rooms = new Map<string, Room>();
    /** Recently closed codes → when they closed. */
    private recent = new Map<string, number>();
    /** New groups per address: 3 at once, then one every 5 minutes. */
    private createLimit = new RateLimiter(1 / 300, 3);
    private timers: ReturnType<typeof setInterval>[] = [];

    constructor(private opts: LobbyOptions) {
        this.timers.push(
            setInterval(() => {
                for (const r of this.rooms.values()) r.tick();
            }, TICK_MS),
            setInterval(() => {
                for (const r of this.rooms.values()) safe(`[${r.code}] roster`, () => r.flushRoster());
            }, 250),
            setInterval(() => safe("sweep", () => this.sweep()), 60_000),
        );
    }

    stop() {
        for (const t of this.timers) clearInterval(t);
        for (const r of this.rooms.values()) r.dispose();
        this.rooms.clear();
    }

    get(code: string): Room | undefined {
        return this.rooms.get(normalizeCode(code));
    }

    /** A host screen asks to open its group again (code + key) or to start a new one. */
    /** Was this code in use recently (closed group, or before a restart)? */
    wasRecent(code: string, now = Date.now()): boolean {
        const t = this.recent.get(code);
        return t !== undefined && now - t < RECENT_MS;
    }

    async openHost(ws: WS, code?: unknown, key?: unknown) {
        let room = typeof code === "string" ? this.get(code) : undefined;
        if (room && room.key !== key) room = undefined;
        if (!room) {
            const ip = limitKey(ws.data.ip);
            // Every live group counts, connected or not, so one address can't fill the server.
            const mine = [...this.rooms.values()].filter((r) => r.creatorIp === ip).length;
            if (!ws.data.local && mine >= MAX_ROOMS_PER_IP) {
                this.refuse(ws, `You already have ${mine} groups open. Close one (New group) or wait for it to time out.`);
                return;
            }
            if (!ws.data.local && !this.createLimit.peek(ip)) {
                this.refuse(ws, "Too many new groups from your network. Try again in a few minutes.");
                return;
            }
            if (this.rooms.size >= MAX_ROOMS) this.evictIdle();
            if (this.rooms.size >= MAX_ROOMS) {
                this.refuse(ws, "The arcade is full right now. Try again in a few minutes.");
                return;
            }
            if (!ws.data.local) this.createLimit.allow(ip); // spent only when a group is really made
            let c = randomCode();
            while (this.rooms.has(c)) c = randomCode();
            room = new Room(c, crypto.randomUUID(), ip, { publish: this.opts.publish }, this.opts.onAddress, () => this.hasSpace());
            this.recent.delete(c);
            this.rooms.set(c, room);
            await this.updateJoin(room);
            console.log(`[${c}] group created from ${ip} (${this.rooms.size} running)`);
        }
        room.attachHost(ws);
    }

    async updateJoin(room: Room) {
        const url = `${this.opts.baseUrl()}${room.code}`;
        const msg: ServerMsg = { t: "join", code: room.code, url, qrSvg: await qrSvg(url), addresses: this.opts.addresses() };
        room.setJoinInfo(JSON.stringify(msg));
    }

    async updateAllJoins() {
        for (const r of this.rooms.values()) await this.updateJoin(r);
    }

    /** Close groups nobody has used for a while. */
    sweep(now = Date.now()) {
        for (const [code, r] of this.rooms) {
            if ((r.idle && now - r.lastSeen > IDLE_MS) || now - r.created > MAX_AGE_MS) this.close(r, "group closed");
        }
        for (const [c, t] of this.recent) if (now - t > RECENT_MS) this.recent.delete(c);
    }

    /** Close a group (also used by "New group" when the host leaves one behind). */
    close(r: Room, why: string) {
        r.dispose();
        this.rooms.delete(r.code);
        this.recent.set(r.code, Date.now());
        console.log(`[${r.code}] ${why} (${this.rooms.size} running)`);
    }

    /** Players connected across every group. */
    connectedPlayers(): number {
        let n = 0;
        for (const r of this.rooms.values()) n += r.connectedPlayers;
        return n;
    }

    /** Is there room on the server for one more connected player? */
    hasSpace(): boolean {
        return this.connectedPlayers() < (this.opts.maxPlayers ?? MAX_TOTAL_PLAYERS);
    }

    /** Tell a host screen why it can't have a group, then hang up (it holds no group). */
    private refuse(ws: WS, msg: string) {
        this.send(ws, { t: "error", msg });
        ws.close(CLOSE.full, "no group");
    }

    /** Close the group that has sat empty the longest, if any has for a minute. */
    private evictIdle(now = Date.now()) {
        let oldest: Room | undefined;
        for (const r of this.rooms.values()) if (r.idle && now - r.lastSeen > EVICT_IDLE_MS && (!oldest || r.lastSeen < oldest.lastSeen)) oldest = r;
        if (oldest) this.close(oldest, "idle group closed to make room");
    }

    private send(ws: WS, msg: ServerMsg) {
        ws.send(JSON.stringify(msg));
    }
}
