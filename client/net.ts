import type { ClientMsg, ServerMsg } from "../shared/protocol";

type Handler = (msg: ServerMsg) => void;

/** WebSocket with automatic reconnect and server clock sync. */
export class Net {
    ws: WebSocket | null = null;
    /** serverTime ≈ Date.now() + offset */
    offset = 0;
    connected = false;
    private samples: { rtt: number; off: number }[] = [];
    private handlers: Handler[] = [];
    private statusHandlers: ((up: boolean) => void)[] = [];
    private retry = 500;
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private endHandlers: ((code: number) => void)[] = [];
    /** Set when the server closed us for good (kicked, bad code, protocol error). */
    ended = 0;

    /** role "host" opens a host screen; otherwise `room` is the group code to join. */
    constructor(
        private role: "player" | "host",
        private room = "",
    ) {
        this.connect();
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible" && !this.connected) this.connect();
        });
    }

    on(h: Handler) {
        this.handlers.push(h);
    }

    onStatus(h: (up: boolean) => void) {
        this.statusHandlers.push(h);
    }

    /** Called when the server ends the connection for good (close codes 4001–4008, see connect()). */
    onEnd(h: (code: number) => void) {
        this.endHandlers.push(h);
    }

    serverNow(): number {
        return Date.now() + this.offset;
    }

    /** Convert a server timestamp to local Date.now() time. */
    toLocal(serverTime: number): number {
        return serverTime - this.offset;
    }

    private build: string | undefined;
    private drops: number[] = [];
    /** Count this protocol drop; returns how many happened in the last minute. */
    private protoDrops(now: number): number {
        this.drops = this.drops.filter((t) => now - t < 60_000);
        this.drops.push(now);
        return this.drops.length;
    }

    send(msg: ClientMsg) {
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    }

    private connect() {
        if (this.ended) return;
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
        const proto = location.protocol === "https:" ? "wss" : "ws";
        const q = this.role === "host" ? "role=host" : `room=${encodeURIComponent(this.room)}`;
        const url = `${proto}://${location.host}/ws?${q}`;
        const ws = new WebSocket(url);
        this.ws = ws;
        ws.onopen = () => {
            this.connected = true;
            this.retry = 500;
            this.samples = [];
            this.statusHandlers.forEach((h) => h(true));
            for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 150);
            if (this.pingTimer) clearInterval(this.pingTimer);
            this.pingTimer = setInterval(() => this.ping(), 10000);
        };
        ws.onmessage = (e) => {
            let msg: ServerMsg;
            try {
                msg = JSON.parse(e.data);
            } catch {
                return;
            }
            if (msg.t === "pong") {
                const now = Date.now();
                const rtt = now - msg.c;
                this.samples.push({ rtt, off: msg.now - (msg.c + rtt / 2) });
                if (this.samples.length > 12) this.samples.shift();
                // Use the sample with the lowest round trip: it's the most accurate.
                const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
                this.offset = best.off;
                return;
            }
            if (msg.t === "welcome") {
                this.offset = msg.now - Date.now();
                // The server was updated while this page was open: load the new page (the saved
                // token or host key rejoins the same seat) rather than run old code against it.
                if (msg.build && this.build && msg.build !== this.build) {
                    location.reload();
                    return;
                }
                this.build = msg.build ?? this.build;
            }
            this.handlers.forEach((h) => h(msg));
        };
        ws.onclose = (e) => {
            this.connected = false;
            this.statusHandlers.forEach((h) => h(false));
            if (this.pingTimer) clearInterval(this.pingTimer);
            // 4001 kicked, 4002 full, 4003 protocol error, 4004 no such group,
            // 4005 replaced by a newer connection, 4006 group locked, 4007 too many new players,
            // 4008 the whole arcade is at capacity (ends; the player tries again later by hand).
            if (e.code === 4003 && this.protoDrops(Date.now()) <= 3) {
                // The server refused a message (should never happen with our own pages). Rejoin
                // quietly: the saved token keeps this player's seat and score. Give up after a few.
                setTimeout(() => this.connect(), 1500);
                return;
            }
            if (e.code === 4007) {
                // Too many new players from this network at once: try again shortly.
                setTimeout(() => this.connect(), 2500 + Math.random() * 2000);
                return;
            }
            if ((e.code >= 4001 && e.code <= 4006) || e.code === 4008) {
                this.ended = e.code;
                this.endHandlers.forEach((h) => h(e.code));
                return;
            }
            setTimeout(() => this.connect(), this.retry);
            this.retry = Math.min(this.retry * 1.6, 4000);
        };
        ws.onerror = () => ws.close();
    }

    private ping() {
        this.send({ t: "ping", c: Date.now() });
    }
}
