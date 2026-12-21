import { afterEach, expect, test } from "bun:test";
import { avatarKey, cleanAvatar, randomAvatar } from "../shared/avatar";
import { normalizeCode } from "../shared/protocol";
import { Lobby, MAX_ROOMS, MAX_ROOMS_PER_IP } from "../server/lobby";
import { newBucket } from "../server/validate";

/** Minimal stand-in for Bun's ServerWebSocket, recording what it was sent. */
function fakeWs(ip: string, host: boolean, want = "", local = false) {
    const ws = {
        data: { ip, local, host, want, bucket: newBucket() } as any,
        sent: [] as any[],
        topics: new Set<string>(),
        closed: 0,
        send(m: string) {
            ws.sent.push(JSON.parse(m));
        },
        subscribe(t: string) {
            ws.topics.add(t);
        },
        close(code: number) {
            ws.closed = code;
        },
        remoteAddress: ip,
    };
    return ws;
}

let lobby: Lobby;
const published: { topic: string; msg: any }[] = [];
function makeLobby(maxPlayers?: number) {
    published.length = 0;
    lobby = new Lobby({
        maxPlayers,
        publish: (topic, msg) => published.push({ topic, msg: JSON.parse(msg) }),
        baseUrl: () => "https://arcade.test/",
        addresses: () => [],
    });
    return lobby;
}
afterEach(() => lobby?.stop());

async function host(ip = "1.1.1.1") {
    const ws = fakeWs(ip, true);
    await lobby.openHost(ws as any);
    const hosting = ws.sent.find((m) => m.t === "hosting");
    return { ws, code: hosting?.code as string, key: hosting?.key as string };
}

function join(code: string, ip = "2.2.2.2") {
    const ws = fakeWs(ip, false, code);
    const room = lobby.get(code)!;
    room.openPlayer(ws as any);
    return { ws, room };
}

test("hosting creates a group with a code, a QR link and a secret key", async () => {
    makeLobby();
    const h = await host();
    expect(h.code).toMatch(/^[A-HJ-NP-Z]{4}$/);
    expect(h.key.length).toBeGreaterThan(20);
    const join = h.ws.sent.find((m) => m.t === "join");
    expect(join.url).toBe(`https://arcade.test/${h.code}`);
    expect(join.qrSvg).toContain("<svg");
});

test("a host screen reopens its own group only with the right key", async () => {
    makeLobby();
    const h = await host();
    const again = fakeWs("1.1.1.1", true);
    await lobby.openHost(again as any, h.code, h.key);
    expect(again.sent.find((m) => m.t === "hosting").code).toBe(h.code);
    const thief = fakeWs("9.9.9.9", true);
    await lobby.openHost(thief as any, h.code, "wrong");
    expect(thief.sent.find((m) => m.t === "hosting").code).not.toBe(h.code);
});

test("players pick unique badges", async () => {
    makeLobby();
    const h = await host();
    const a = join(h.code);
    expect(a.ws.sent[0]).toEqual({ t: "needAvatar", taken: [] });
    const av = { bg: 1, fg: 2, pat: 3 };
    a.room.message(a.ws as any, { t: "hello", av });
    expect(a.ws.sent.some((m) => m.t === "welcome")).toBe(true);
    const b = join(h.code, "3.3.3.3");
    expect(b.ws.sent[0].taken).toEqual([avatarKey(av)]);
    b.room.message(b.ws as any, { t: "hello", av });
    expect(b.ws.sent.at(-1).t).toBe("taken");
    b.room.message(b.ws as any, { t: "hello", av: { bg: 1, fg: 3, pat: 3 } });
    expect(b.ws.sent.some((m) => m.t === "welcome")).toBe(true);
});

test("groups are isolated: each only publishes to its own topics", async () => {
    makeLobby();
    const h1 = await host("1.1.1.1");
    const h2 = await host("4.4.4.4");
    expect(h1.code).not.toBe(h2.code);
    const p1 = join(h1.code);
    p1.room.message(p1.ws as any, { t: "hello", av: { bg: 1, fg: 2, pat: 3 } });
    // Player subscribes only to its own group.
    expect([...p1.ws.topics]).toEqual([`${h1.code}:all`]);
    expect([...h2.ws.topics].every((t) => t.startsWith(h2.code))).toBe(true);
    published.length = 0;
    lobby.get(h1.code)!.message(h1.ws as any, { t: "host", cmd: "select", game: "snake" });
    for (let i = 0; i < 3; i++) for (const r of lobby.rooms.values()) r.tick();
    for (const r of lobby.rooms.values()) r.flushRoster();
    expect(published.length).toBeGreaterThan(0);
    expect(published.every((p) => p.topic.startsWith(`${h1.code}:`))).toBe(true);
    // Picking a game this server doesn't know (a newer page) is ignored; the host stays.
    lobby.get(h1.code)!.message(h1.ws as any, { t: "host", cmd: "select", game: "not-a-game" });
    expect(h1.ws.closed).toBeFalsy();
    expect(lobby.get(h1.code)!.gameId).toBe("snake");
    // A host socket of group 2 cannot command group 1.
    lobby.get(h1.code)!.message(h2.ws as any, { t: "host", cmd: "end" });
    expect(lobby.get(h1.code)!.phase).toBe("demo");
    // Join info (QR, addresses) never goes to players.
    expect(p1.ws.sent.some((m) => m.t === "join")).toBe(false);
});

test("room limits: per address and overall", async () => {
    makeLobby();
    for (let i = 0; i < MAX_ROOMS_PER_IP; i++) await host("5.5.5.5");
    const extra = fakeWs("5.5.5.5", true);
    await lobby.openHost(extra as any);
    expect(extra.sent.at(-1).t).toBe("error");
    for (let i = 0; lobby.rooms.size < MAX_ROOMS; i++) await host(`10.0.0.${i}`);
    const late = fakeWs("6.6.6.6", true);
    await lobby.openHost(late as any);
    expect(late.sent.at(-1).t).toBe("error");
    expect(lobby.rooms.size).toBe(MAX_ROOMS);
});

test("empty groups are closed after a while", async () => {
    makeLobby();
    const h = await host();
    lobby.get(h.code)!.close(h.ws as any);
    lobby.sweep(Date.now() + 60 * 60_000);
    expect(lobby.get(h.code)).toBeUndefined();
});

test("avatars and codes", () => {
    expect(normalizeCode(" kq-mx9 ")).toBe("KQMX");
    expect(cleanAvatar({ bg: 0, fg: 0, pat: 0 })).toEqual({ bg: 0, fg: 0, pat: 0 }); // solid ignores fg
    expect(avatarKey({ bg: 3, fg: 1, pat: 0 })).toBe(avatarKey({ bg: 3, fg: 7, pat: 0 }));
    const taken = new Set<string>();
    for (let i = 0; i < 300; i++) {
        const a = randomAvatar(taken);
        expect(cleanAvatar(a)).toEqual(a);
        taken.add(avatarKey(a));
    }
    expect(taken.size).toBe(300);
});

test("abandoned groups still count toward the per-address limit", async () => {
    makeLobby();
    for (let i = 0; i < 5; i++) {
        const ws = fakeWs("7.7.7.7", true);
        await lobby.openHost(ws as any);
        const r = ws.data.room;
        if (r) r.close(ws as any); // host disconnects right away
    }
    expect([...lobby.rooms.values()].filter((r) => r.creatorIp === "7.7.7.7").length).toBe(MAX_ROOMS_PER_IP);
});

test("at most two host screens per group; older ones are closed", async () => {
    makeLobby();
    const h = await host();
    const others = [];
    for (let i = 0; i < 4; i++) {
        const ws = fakeWs("1.1.1.1", true);
        await lobby.openHost(ws as any, h.code, h.key);
        others.push(ws);
    }
    expect(lobby.get(h.code)!.hosts.size).toBe(2);
    expect(h.ws.closed).toBe(4005);
});

test("broken solo views are ignored, never relayed; real ones reach the host", async () => {
    makeLobby();
    const h = await host();
    const p = join(h.code);
    p.room.message(p.ws as any, { t: "hello", av: { bg: 1, fg: 2, pat: 3 } });
    lobby.get(h.code)!.message(h.ws as any, { t: "host", cmd: "select", game: "blocks" });
    const { blocks } = await import("../shared/games/blocks/index");
    const good = JSON.parse(JSON.stringify(blocks.view(blocks.init(1))));
    published.length = 0;
    expect(p.room.message(p.ws as any, { t: "solo", score: 0, over: false, v: good })).toBe(true);
    expect(published.some((x) => x.msg.t === "tile")).toBe(true);
    published.length = 0;
    await Bun.sleep(80); // past the per-player relay limit
    // A view no game would make is not shown to the host, but the player stays connected.
    expect(p.room.message(p.ws as any, { t: "solo", score: 0, over: false, v: { ...good, s: "RUDE WORDS" } })).toBe(true);
    expect(published.some((x) => x.msg.t === "tile")).toBe(false);
    expect(p.ws.closed).toBeFalsy();
});

test("course views reach the host only with this round's seed", async () => {
    makeLobby();
    const h = await host();
    const p = join(h.code);
    p.room.message(p.ws as any, { t: "hello", av: { bg: 1, fg: 2, pat: 3 } });
    const room = lobby.get(h.code)!;
    room.message(h.ws as any, { t: "host", cmd: "select", game: "dash" });
    room.message(h.ws as any, { t: "host", cmd: "demo" });
    const { dash } = await import("../shared/games/dash/index");
    const seed = (room as any).seed >>> 0;
    const good = JSON.parse(JSON.stringify(dash.view(dash.init(seed))));
    expect(good.sd).toBe(seed);
    published.length = 0;
    expect(room.message(p.ws as any, { t: "solo", score: 0, over: false, v: good })).toBe(true);
    expect(published.some((x) => x.msg.t === "tile")).toBe(true);
    published.length = 0;
    await Bun.sleep(80); // past the per-player relay limit
    // Switching seed again right away is refused (a tampered device thrashing the host's course cache).
    expect(room.message(p.ws as any, { t: "solo", score: 0, over: false, v: { ...good, sd: (seed + 1) >>> 0 } })).toBe(true);
    expect(published.some((x) => x.msg.t === "tile")).toBe(false);
    expect(p.ws.closed).toBeFalsy();
    const backdate = () => { for (const pl of room.players.values()) pl.viewSeedAt = Date.now() - 5000; };
    backdate();
    await Bun.sleep(80);
    // Practice restarts use the round seed plus up to 999: still shown.
    expect(room.message(p.ws as any, { t: "solo", score: 0, over: false, v: { ...good, sd: (seed + 999) >>> 0 } })).toBe(true);
    expect(published.some((x) => x.msg.t === "tile")).toBe(true);
    published.length = 0;
    backdate();
    await Bun.sleep(80);
    // A made-up seed is a valid view (not tampering), but it isn't relayed.
    expect(room.message(p.ws as any, { t: "solo", score: 0, over: false, v: { ...good, sd: (seed + 5000) >>> 0 } })).toBe(true);
    expect(published.some((x) => x.msg.t === "tile")).toBe(false);
});

test("a locked group refuses new players but lets old ones back", async () => {
    makeLobby();
    const h = await host();
    const a = join(h.code);
    a.room.message(a.ws as any, { t: "hello", av: { bg: 1, fg: 2, pat: 3 } });
    const token = a.ws.sent.find((m) => m.t === "welcome").token;
    a.room.message(h.ws as any, { t: "host", cmd: "lock", on: true });
    const b = join(h.code, "8.8.8.8");
    b.room.message(b.ws as any, { t: "hello", av: { bg: 4, fg: 2, pat: 3 } });
    expect(b.ws.closed).toBe(4006);
    const back = join(h.code);
    back.room.message(back.ws as any, { t: "hello", token, av: { bg: 1, fg: 2, pat: 3 } });
    expect(back.ws.sent.some((m) => m.t === "welcome")).toBe(true);
});

test("new players per address are rate limited", async () => {
    makeLobby();
    const h = await host();
    let refused = 0;
    // A whole troop on one Wi-Fi fills the group (60); the 61st+ from that address wait.
    const r = lobby.get(h.code)!;
    (r as any).joinLimit.allow("9.9.9.9", 0); // prime the bucket
    let joined = 0;
    for (let i = 0; i < 70; i++) {
        const p = join(h.code, "9.9.9.9");
        p.room.message(p.ws as any, { t: "hello", av: { bg: i % 12, fg: (i + 1 + Math.floor(i / 12)) % 12 === i % 12 ? (i + 2) % 12 : (i + 1 + Math.floor(i / 12)) % 12, pat: 1 + (Math.floor(i / 12) % 7) } });
        if (p.ws.closed === 4007) refused++;
        else if (p.ws.sent.some((m) => m.t === "welcome")) joined++;
    }
    expect(joined).toBeGreaterThanOrEqual(59);
    expect(refused).toBeGreaterThan(0);
});

test("the whole arcade has a player limit; returning players keep their seat", async () => {
    makeLobby(3);
    const h1 = await host("1.1.1.1");
    const h2 = await host("3.3.3.3");
    const hello = (p: ReturnType<typeof join>, bg: number) => p.room.message(p.ws as any, { t: "hello", av: { bg, fg: 0, pat: 0 } });
    const a = join(h1.code, "2.2.2.1");
    hello(a, 1);
    const b = join(h1.code, "2.2.2.2");
    hello(b, 2);
    const c = join(h2.code, "2.2.2.3");
    hello(c, 3);
    expect(lobby.connectedPlayers()).toBe(3);
    // A fourth player, in either group, is turned away.
    const d = join(h2.code, "2.2.2.4");
    hello(d, 4);
    expect(d.ws.closed).toBe(4008);
    // A player whose phone slept comes back even though the server is full.
    const token = a.ws.sent.find((m) => m.t === "welcome").token;
    a.room.close(a.ws as any);
    const e = join(h2.code, "2.2.2.5");
    hello(e, 5);
    expect(e.ws.sent.some((m) => m.t === "welcome")).toBe(true);
    const back = join(h1.code, "2.2.2.1");
    back.room.message(back.ws as any, { t: "hello", token, av: { bg: 1, fg: 0, pat: 0 } });
    expect(back.ws.sent.some((m) => m.t === "welcome")).toBe(true);
});

test("arena changes: players joining mid-game stay in step with the server", async () => {
    const { ArenaSync } = await import("../client/arena");
    const { getGame } = await import("../shared/games/index");
    const g = getGame("snake")!;
    makeLobby();
    const h = await host();
    const r = lobby.get(h.code)!;
    const syncs: { sync: InstanceType<typeof ArenaSync>; ws: ReturnType<typeof fakeWs>; seen: number }[] = [];
    const addPlayer = (i: number) => {
        const p = join(h.code, `2.2.3.${i}`);
        p.room.message(p.ws as any, { t: "hello", av: { bg: i % 12, fg: (i + 1) % 12, pat: 1 } });
        const sync = new ArenaSync();
        syncs.push({ sync, ws: p.ws, seen: 0 });
    };
    addPlayer(0);
    r.message(h.ws as any, { t: "host", cmd: "select", game: "snake" });
    r.message(h.ws as any, { t: "host", cmd: "demo" });
    let pubSeen = 0;
    const feed = () => {
        // Messages sent straight to each socket (its snapshot), then everything published to the group.
        for (const s of syncs) {
            for (; s.seen < s.ws.sent.length; s.seen++) {
                const m = s.ws.sent[s.seen];
                if (m.t === "arena") s.sync.apply(m, g);
            }
        }
        for (; pubSeen < published.length; pubSeen++) {
            const { topic, msg } = published[pubSeen]!;
            if (topic === `${h.code}:all` && msg.t === "arena") for (const s of syncs) if ((s as any).subscribedAt <= pubSeen) s.sync.apply(msg, g);
        }
    };
    (syncs[0] as any).subscribedAt = 0;
    let changes = 0;
    for (let t = 0; t < 300; t++) {
        if (t % 50 === 25) {
            feed();
            addPlayer(syncs.length);
            (syncs[syncs.length - 1] as any).subscribedAt = published.length;
        }
        r.tick();
        const last = published[published.length - 1]!.msg;
        if (last.t === "arena" && last.d !== undefined) changes++;
        feed();
        const server = JSON.parse(JSON.stringify((r as any).arena.last));
        for (const s of syncs) expect(s.sync.view).toEqual(server);
    }
    expect(changes).toBeGreaterThan(250);
});
