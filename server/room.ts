import type { ServerWebSocket } from "bun";
import { avatarColor, avatarKey, cleanAvatar, type Avatar } from "../shared/avatar";
import { games, getGame } from "../shared/games/index";
import {
    placementPoints,
    type ClientMsg,
    type HostCmd,
    type Phase,
    type PhaseInfo,
    type PlayerInfo,
    type ResultRow,
    type ServerMsg,
} from "../shared/protocol";
import { randomSeed } from "../shared/rng";
import type { ArenaGame, ArenaPlayer } from "../shared/types";
import { excerpt, limitKey, RateLimiter, type Bucket } from "./validate";
import { validSoloView } from "./views";

/** Identifies this server run. Pages compare it on reconnect, so after a deploy they reload into the new code. */
export const BUILD = Date.now().toString(36);

export interface SocketData {
    /** Visitor address (from nginx's X-Real-IP when proxied). */
    ip: string;
    /** Connected directly from the server machine itself, not through a proxy. */
    local: boolean;
    host: boolean;
    /** Group code a player socket asked for (from the URL). */
    want: string;
    room?: Room;
    id?: string;
    /** Message rate limiter. */
    bucket: Bucket;
}

type WS = ServerWebSocket<SocketData>;

interface Player {
    id: string;
    token: string;
    av: Avatar;
    color: string;
    total: number;
    score: number;
    connected: boolean;
    inRound: boolean;
    out: boolean;
    team?: number;
    ws?: WS;
    lastSolo: number;
    /** Logged a refused view for this player already (log once, not 12 times a second). */
    badView?: boolean;
    /** Course seed of the last view shown, and when it last changed (see solo()). */
    viewSeed?: number;
    viewSeedAt?: number;
}

export const TICK_MS = 50;
/** Host screens per group (a reload or a second window); older ones are closed. */
const MAX_HOSTS = 2;

/** Close codes the client understands (see client/net.ts). */
export const CLOSE = { kicked: 4001, full: 4002, protocol: 4003, noRoom: 4004, replaced: 4005, locked: 4006, slowDown: 4007, busy: 4008 } as const;

/** Run `fn`, logging instead of throwing: in Bun an uncaught throw in a socket handler or timer stops the whole server. */
export function safe(where: string, fn: () => void) {
    try {
        fn();
    } catch (err) {
        console.error(`${where}:`, err);
    }
}
const MAX_PLAYERS = 60;
/** 3, 2, 1: one second each, then GO. */
const COUNTDOWN_MS = 3000;
/** Games that send changes still send a whole view this often (ticks). */
const FULL_EVERY = 100;

export interface Publisher {
    publish(topic: string, msg: string): void;
}

/** One group: its players, host screen and current game. Created and ticked by Lobby. */
export class Room {
    players = new Map<string, Player>();
    phase: Phase = "lobby";
    gameId: string | null = null;
    seed = 0;
    round = 0;
    startAt = 0;
    endsAt = 0;
    participants: string[] = [];
    results: ResultRow[] = [];
    joinMsg = "";
    /** Host screens currently showing this room. */
    hosts = new Set<WS>();
    /** Last time a host or player was connected (ms). */
    lastSeen = Date.now();
    readonly created = Date.now();

    private arena: {
        game: ArenaGame;
        state: unknown;
        staticVer: number;
        staticData: unknown;
        /** Games with diff/patch: the last view sent (whole or as changes), its number, and ticks since a whole one. */
        last?: unknown;
        k: number;
        sinceFull: number;
    } | null = null;
    private nextId = 1;
    /** Latest solo view per player, so a reconnecting host screen fills in at once. */
    private lastTiles = new Map<string, unknown>();
    private rosterDirty = false;
    private timers: ReturnType<typeof setTimeout>[] = [];
    /** Host closed the group to new players (rejoining players still get back in). */
    locked = false;
    /**
     * New players per address. A whole troop shares one Wi-Fi address, so the burst covers
     * a full group; after that one every 2 s, so kicked bots can't flood straight back.
     * (Locking the group is the host's real defence.)
     */
    private joinLimit = new RateLimiter(0.5, MAX_PLAYERS);

    constructor(
        readonly code: string,
        readonly key: string,
        readonly creatorIp: string,
        private publisher: Publisher,
        private onAddress?: (host: string) => void,
        /** Can the server take one more connected player? (Server-wide limit, see lobby.ts.) */
        private hasSpace: () => boolean = () => true,
    ) {}

    /** Players with a live connection right now. */
    get connectedPlayers(): number {
        let n = 0;
        for (const p of this.players.values()) if (p.connected) n++;
        return n;
    }

    /** Room-scoped publish. */
    private pub = {
        publish: (topic: "all" | "host", msg: string) => this.publisher.publish(`${this.code}:${topic}`, msg),
    };

    /** Nobody is connected: no host screen and no players. */
    get idle(): boolean {
        return this.hosts.size === 0 && ![...this.players.values()].some((p) => p.connected);
    }

    dispose() {
        this.clearTimers();
        this.arena = null;
        for (const ws of this.hosts) ws.close(CLOSE.noRoom, "room closed");
        for (const p of this.players.values()) p.ws?.close(CLOSE.noRoom, "room closed");
    }

    // ---------------------------------------------------------------- sockets

    attachHost(ws: WS) {
        ws.data.room = this;
        ws.data.host = true;
        // Only a couple of host screens: an unread socket can hold a lot of queued data.
        while (this.hosts.size >= MAX_HOSTS) {
            const oldest = this.hosts.values().next().value!;
            this.hosts.delete(oldest);
            oldest.close(CLOSE.replaced, "opened elsewhere");
        }
        this.hosts.add(ws);
        ws.subscribe(`${this.code}:all`);
        ws.subscribe(`${this.code}:host`);
        this.send(ws, { t: "hosting", code: this.code, key: this.key });
        this.send(ws, { t: "welcome", id: "host", token: "", host: true, now: Date.now(), build: BUILD });
        this.sendSnapshot(ws);
        for (const [id, v] of this.lastTiles) this.send(ws, { t: "tile", id, v });
    }

    openPlayer(ws: WS) {
        ws.data.room = this;
        this.send(ws, { t: "needAvatar", taken: this.takenKeys() });
    }

    private takenKeys(except?: string): string[] {
        return [...this.players.values()].filter((p) => p.id !== except).map((p) => avatarKey(p.av));
    }

    close(ws: WS) {
        this.lastSeen = Date.now();
        if (ws.data.host) {
            this.hosts.delete(ws);
            return;
        }
        const p = ws.data.id ? this.players.get(ws.data.id) : undefined;
        if (p && p.ws === ws) {
            p.ws = undefined;
            p.connected = false;
            this.rosterDirty = true;
            this.checkSoloEnd();
            // Forget people who left without ever scoring (closed the tab, test bots).
            setTimeout(
                () =>
                    safe(`[${this.code}] prune`, () => {
                        if (!p.connected && p.total === 0 && !this.participants.includes(p.id) && this.players.get(p.id) === p) {
                            this.players.delete(p.id);
                            this.lastTiles.delete(p.id);
                            this.rosterDirty = true;
                            if (this.arena) this.arena.game.leave(this.arena.state, p.id);
                        }
                    }),
                60_000,
            );
        }
    }

    /** Handle one message that parseClientMsg() already checked. Returns false if the client must be dropped. */
    message(ws: WS, msg: ClientMsg): boolean {
        switch (msg.t) {
            case "ping":
                this.send(ws, { t: "pong", c: msg.c, now: Date.now() });
                break;
            case "hello":
                this.hello(ws, msg.token, msg.av);
                break;
            case "in": {
                const p = this.player(ws);
                if (!p || !this.arena) return true;
                if (this.phase === "demo" || (this.phase === "playing" && p.inRound)) {
                    try {
                        this.arena.game.input(this.arena.state, p.id, msg.e);
                    } catch (err) {
                        console.error(`[${this.code}] input error from ${p.id}:`, err);
                    }
                }
                break;
            }
            case "solo":
                return this.solo(ws, msg.score, msg.over, msg.v);
            case "host":
                if (ws.data.host && this.hosts.has(ws) && msg.cmd !== "open") this.hostCmd(ws, msg);
                break;
        }
        return true;
    }

    private player(ws: WS): Player | undefined {
        return ws.data.id ? this.players.get(ws.data.id) : undefined;
    }

    private hello(ws: WS, token: string | undefined, rawAv: unknown) {
        if (ws.data.host) return;
        const av = cleanAvatar(rawAv);
        if (!av) return;
        // A socket that already said hello keeps its player; repeat hellos only change the badge.
        let p = ws.data.id ? this.players.get(ws.data.id) : undefined;
        if (!p && typeof token === "string") p = [...this.players.values()].find((x) => x.token === token);
        const taken = this.takenKeys(p?.id);
        if (taken.includes(avatarKey(av))) {
            this.send(ws, { t: "taken", taken });
            return;
        }
        const isNew = !p;
        if (!p && this.locked) {
            ws.close(CLOSE.locked, "group locked");
            return;
        }
        if (!p && !this.joinLimit.allow(limitKey(ws.data.ip))) {
            console.log(`[${this.code}] too many new players from ${ws.data.ip}`);
            ws.close(CLOSE.slowDown, "too many new players");
            return;
        }
        if (!p && this.players.size >= MAX_PLAYERS) {
            console.log(`[${this.code}] refused a player: group full (${MAX_PLAYERS})`);
            try {
                ws.close(CLOSE.full, "full");
            } catch {}
            return;
        }
        // Returning players keep their seat; only brand-new players wait when the whole server is busy.
        if (!p && !this.hasSpace()) {
            console.log(`[${this.code}] refused a player: the arcade is at capacity`);
            try {
                ws.close(CLOSE.busy, "busy");
            } catch {}
            return;
        }
        if (p) {
            if (p.ws && p.ws !== ws) {
                try {
                    p.ws.close(CLOSE.replaced, "replaced");
                } catch {}
            }
        } else {
            const id = `p${this.nextId++}`;
            p = {
                id,
                token: crypto.randomUUID(),
                av,
                color: avatarColor(av),
                total: 0,
                score: 0,
                connected: true,
                inRound: false,
                out: false,
                lastSolo: 0,
            };
            this.players.set(id, p);
        }
        console.log(`[${this.code}] ${isNew ? "joined" : "rejoined"}: ${p.id} badge ${avatarKey(av)} from ${ws.data.ip}`);
        p.av = av;
        p.color = avatarColor(av);
        p.ws = ws;
        p.connected = true;
        this.lastSeen = Date.now();
        ws.data.id = p.id;
        ws.subscribe(`${this.code}:all`);
        const a = this.arena;
        if (isNew && a && this.phase === "demo") safe(`[${this.code}] join`, () => a.game.join(a.state, this.arenaPlayer(p!)));
        this.send(ws, { t: "welcome", id: p.id, token: p.token, host: false, now: Date.now(), build: BUILD });
        this.sendSnapshot(ws);
        this.rosterDirty = true;
    }

    /** Everything a fresh connection needs to catch up. */
    private sendSnapshot(ws: WS) {
        if (this.joinMsg && ws.data.host) ws.send(this.joinMsg);
        this.send(ws, { t: "phase", ...this.phaseInfo() });
        this.send(ws, { t: "roster", players: this.roster() });
        if (this.phase === "results") this.send(ws, { t: "results", rows: this.results });
        const a = this.arena;
        if (a) {
            // Games sending changes: give exactly the view the next change applies to.
            if (a.game.diff && a.last !== undefined) {
                this.send(ws, { t: "arena", v: a.last, k: a.k, s: a.staticData });
                return;
            }
            const v = a.game.view(a.state) as { static?: unknown };
            const { static: _s, ...rest } = v;
            this.send(ws, { t: "arena", v: rest, s: a.staticData });
        }
    }

    // ---------------------------------------------------------------- solo games

    private solo(ws: WS, score: number, over: boolean, v: unknown): boolean {
        const p = this.player(ws);
        if (!p) return true;
        const g = this.gameId ? getGame(this.gameId) : undefined;
        if (v !== undefined) {
            if (g?.kind === "solo" && validSoloView(g.id, v)) {
                const now = Date.now();
                // Views that carry their course seed must be this round's: the host rebuilds the
                // course from it, so a made-up seed per update would make the host do needless work.
                // Practice restarts use the round seed plus up to 999, so those count too.
                // (A device still on last round's seed just isn't shown until it switches.)
                const sd = (v as { sd?: unknown }).sd;
                let thisRound = sd === undefined || (typeof sd === "number" && ((sd - this.seed) >>> 0) < 1000);
                // A seed may only change every 2 s (a real restart is slower than that), so a
                // tampered device can't make the host rebuild a long course on every update.
                if (thisRound && typeof sd === "number" && sd !== p.viewSeed) {
                    if (p.viewSeedAt !== undefined && now - p.viewSeedAt < 2000) thisRound = false;
                    else {
                        p.viewSeed = sd;
                        p.viewSeedAt = now;
                    }
                }
                if (thisRound && (this.phase === "demo" || this.phase === "countdown" || this.phase === "playing") && now - p.lastSolo > 60) {
                    p.lastSolo = now;
                    this.lastTiles.set(p.id, v);
                    if (this.hosts.size) this.pub.publish("host", JSON.stringify({ t: "tile", id: p.id, v }));
                }
            } else if (!p.badView && !games.some((x) => x.kind === "solo" && validSoloView(x.id, v))) {
                // Not the view of any solo game. It is never shown to the host, so there is
                // nothing to protect by dropping the player: a real device can get here through
                // a game bug or an old page after a deploy. Log it once so the bug can be found.
                p.badView = true;
                console.log(`[${this.code}] ignored a view from ${p.id} (${this.gameId ?? "no game"}): ${excerpt(JSON.stringify(v))}`);
            }
        }
        if (this.phase !== "playing" || !p.inRound || p.out || g?.kind !== "solo") return true;
        if (typeof score === "number" && Number.isFinite(score) && score >= p.score) {
            p.score = Math.min(Math.floor(score), 1e9);
        }
        if (over) {
            p.out = true;
            this.checkSoloEnd();
        }
        this.rosterDirty = true;
        return true;
    }

    private checkSoloEnd() {
        if (this.phase !== "playing") return;
        const g = this.gameId ? getGame(this.gameId) : undefined;
        if (!g || g.kind !== "solo") return;
        const stillPlaying = this.participants.some((id) => {
            const p = this.players.get(id);
            return p && p.connected && !p.out;
        });
        if (!stillPlaying) this.endRound();
    }

    // ---------------------------------------------------------------- host commands

    private hostCmd(ws: WS, c: HostCmd) {
        switch (c.cmd) {
            case "select":
                if (getGame(c.game) && this.phase !== "countdown" && this.phase !== "playing") this.startDemo(c.game);
                break;
            case "demo":
                if (this.gameId) this.startDemo(this.gameId);
                break;
            case "countdown":
                if (this.gameId && (this.phase === "demo" || this.phase === "results")) this.startCountdown();
                break;
            case "end":
                if (this.phase === "playing" || this.phase === "countdown") this.endRound();
                break;
            case "lobby":
                this.toLobby();
                break;
            case "kick": {
                const p = this.players.get(c.id);
                if (!p) return;
                if (p.ws) {
                    this.send(p.ws, { t: "kicked" });
                    try {
                        p.ws.close(4001, "kicked");
                    } catch {}
                }
                this.players.delete(p.id);
                this.lastTiles.delete(p.id);
                const a = this.arena;
                if (a) safe(`[${this.code}] leave`, () => a.game.leave(a.state, p.id));
                this.participants = this.participants.filter((x) => x !== p.id);
                this.rosterDirty = true;
                this.checkSoloEnd();
                break;
            }
            case "team": {
                const p = this.players.get(c.id);
                if (p) {
                    p.team = c.team ? 1 : 0;
                    this.rosterDirty = true;
                }
                break;
            }
            case "reset":
                for (const p of this.players.values()) {
                    p.total = 0;
                    p.score = 0;
                }
                this.round = 0;
                this.results = [];
                this.rosterDirty = true;
                break;
            case "lock":
                this.locked = c.on;
                this.broadcastPhase();
                break;
            case "address":
                // Only the person at the server machine may change the address everyone sees.
                if (ws.data.local) this.onAddress?.(String(c.host));
                break;
        }
    }

    private clearTimers() {
        for (const t of this.timers) clearTimeout(t);
        this.timers = [];
    }

    private toLobby() {
        this.clearTimers();
        this.phase = "lobby";
        this.gameId = null;
        this.arena = null;
        for (const p of this.players.values()) {
            p.inRound = false;
            p.out = false;
        }
        this.participants = [];
        this.broadcastPhase();
    }

    private assignTeams(random = false) {
        const ps = [...this.players.values()].filter((p) => p.connected);
        if (random) {
            // Shuffle, then alternate: teams differ in size by at most one.
            for (let i = ps.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [ps[i], ps[j]] = [ps[j]!, ps[i]!];
            }
            const first = Math.random() < 0.5 ? 0 : 1;
            ps.forEach((p, i) => (p.team = (i + first) % 2));
            return;
        }
        // Keep host-assigned teams, balance the rest.
        const count = [0, 0];
        for (const p of ps) if (p.team !== undefined) count[p.team]!++;
        for (const p of ps) {
            if (p.team === undefined) {
                p.team = count[0]! <= count[1]! ? 0 : 1;
                count[p.team]!++;
            }
        }
    }

    private arenaPlayer(p: Player): ArenaPlayer {
        return { id: p.id, name: "", color: p.color, av: p.av, team: p.team };
    }

    private startDemo(gameId: string) {
        this.clearTimers();
        const g = getGame(gameId)!;
        this.gameId = gameId;
        this.lastTiles.clear();
        this.phase = "demo";
        this.seed = randomSeed();
        this.participants = [];
        for (const p of this.players.values()) {
            p.inRound = false;
            p.out = false;
            p.score = 0;
        }
        if (g.kind === "arena" && g.teams) this.assignTeams(!!g.randomTeams);
        this.setArena(g.kind === "arena" ? g : null, true);
        this.broadcastPhase();
        this.rosterDirty = true;
    }

    private setArena(g: ArenaGame | null, demo: boolean) {
        if (!g) {
            this.arena = null;
            return;
        }
        const ids = demo ? [...this.players.values()].filter((p) => p.connected).map((p) => p.id) : this.participants;
        const ps = ids.map((id) => this.arenaPlayer(this.players.get(id)!));
        try {
            this.arena = { game: g, state: g.init(this.seed, ps, demo), staticVer: -1, staticData: undefined, k: 0, sinceFull: 0 };
        } catch (err) {
            console.error(`[${this.code}] ${g.id} init failed:`, err);
            this.arena = null;
        }
    }

    private startCountdown() {
        this.clearTimers();
        const g = getGame(this.gameId!)!;
        this.round++;
        this.seed = randomSeed();
        this.participants = [...this.players.values()].filter((p) => p.connected).map((p) => p.id);
        for (const p of this.players.values()) {
            p.inRound = this.participants.includes(p.id);
            p.out = false;
            p.score = 0;
        }
        if (g.kind === "arena" && g.teams) this.assignTeams(!!g.randomTeams);
        this.setArena(g.kind === "arena" ? g : null, false);
        this.phase = "countdown";
        this.startAt = Date.now() + COUNTDOWN_MS;
        this.endsAt = this.startAt + g.timeLimitSec * 1000;
        this.broadcastPhase();
        this.rosterDirty = true;
        this.timers.push(
            setTimeout(
                () =>
                    safe(`[${this.code}] go`, () => {
                        this.phase = "playing";
                        this.broadcastPhase();
                    }),
                COUNTDOWN_MS,
            ),
        );
        this.timers.push(setTimeout(() => safe(`[${this.code}] end`, () => this.endRound()), this.endsAt - Date.now()));
    }

    private endRound() {
        if (this.phase !== "playing" && this.phase !== "countdown") return;
        this.clearTimers();
        if (this.arena) this.syncArenaScores();
        const rows = this.participants
            .map((id) => this.players.get(id))
            .filter((p): p is Player => !!p)
            .map((p) => ({ id: p.id, score: p.score }));
        const pts = placementPoints(rows);
        this.results = rows
            .map((r) => {
                const p = this.players.get(r.id)!;
                const { place, points } = pts.get(r.id)!;
                p.total += points;
                return { id: p.id, av: p.av, color: p.color, score: r.score, points, total: p.total, place };
            })
            .sort((a, b) => a.place - b.place);
        this.phase = "results";
        this.arena = null;
        this.broadcastPhase();
        this.pub.publish("all", JSON.stringify({ t: "results", rows: this.results } satisfies ServerMsg));
        this.rosterDirty = true;
    }

    // ---------------------------------------------------------------- arena loop

    private syncArenaScores() {
        const a = this.arena!;
        const scores = a.game.scores(a.state);
        for (const id of this.participants) {
            const p = this.players.get(id);
            if (!p) continue;
            const s = Math.floor(scores[id] ?? 0);
            const out = !a.game.alive(a.state, id);
            if (s !== p.score || out !== p.out) {
                p.score = s;
                p.out = out;
                this.rosterDirty = true;
            }
        }
    }

    tick() {
        try {
            this.tickInner();
        } catch (err) {
            // Keep the loop alive; a bad frame should not freeze the round for everyone.
            console.error(`[${this.code}] arena tick error:`, err);
        }
    }

    /**
     * Send a view as changes from the last one when the game can, whole otherwise. A whole
     * view also goes out every FULL_EVERY ticks, so any client that somehow fell out of step
     * is back within a few seconds.
     */
    private publishChanges(a: NonNullable<Room["arena"]>, view: unknown, s: unknown, fx: unknown[]) {
        const k = ++a.k;
        let d: unknown = null;
        if (a.last !== undefined && a.sinceFull < FULL_EVERY) d = a.game.diff!(a.last, view);
        a.last = view;
        if (d === null) {
            a.sinceFull = 0;
            this.pub.publish("all", JSON.stringify({ t: "arena", v: fx.length ? { ...(view as object), fx } : view, k, s }));
        } else {
            a.sinceFull++;
            this.pub.publish("all", JSON.stringify({ t: "arena", d, k, s, fx: fx.length ? fx : undefined }));
        }
    }

    private tickInner() {
        const a = this.arena;
        if (!a) return;
        if (this.phase === "demo" || this.phase === "playing") a.game.step(a.state, TICK_MS);
        const view = a.game.view(a.state) as { static?: { ver: number; data: unknown } };
        const { static: st, ...rest } = view;
        let s: unknown;
        if (st && st.ver !== a.staticVer) {
            a.staticVer = st.ver;
            a.staticData = st.data;
            s = st.data;
        }
        const fx = a.game.fx(a.state);
        if (a.game.diff && a.game.patch) this.publishChanges(a, rest, s, fx);
        else this.pub.publish("all", JSON.stringify({ t: "arena", v: fx.length ? { ...rest, fx } : rest, s }));

        if (this.phase === "playing") {
            this.syncArenaScores();
            const anyAlive = this.participants.some((id) => a.game.alive(a.state, id));
            if (a.game.over(a.state) || !anyAlive) this.endRound();
        }
    }

    // ---------------------------------------------------------------- broadcast helpers

    private send(ws: WS, msg: ServerMsg) {
        ws.send(JSON.stringify(msg));
    }

    phaseInfo(): PhaseInfo {
        return {
            phase: this.phase,
            gameId: this.gameId,
            seed: this.seed,
            round: this.round,
            startAt: this.startAt,
            endsAt: this.endsAt,
            participants: this.participants,
            locked: this.locked,
        };
    }

    private broadcastPhase() {
        this.pub.publish("all", JSON.stringify({ t: "phase", ...this.phaseInfo() } satisfies ServerMsg));
    }

    roster(): PlayerInfo[] {
        return [...this.players.values()].map((p) => ({
            id: p.id,
            av: p.av,
            color: p.color,
            total: p.total,
            score: p.score,
            connected: p.connected,
            inRound: p.inRound,
            out: p.out,
            team: p.team,
        }));
    }

    flushRoster() {
        if (!this.rosterDirty) return;
        this.rosterDirty = false;
        this.pub.publish("all", JSON.stringify({ t: "roster", players: this.roster() } satisfies ServerMsg));
    }

    setJoinInfo(msg: string) {
        this.joinMsg = msg;
        this.pub.publish("host", msg);
    }

    get gameList() {
        return games.map((g) => g.id);
    }
}
