import { expect, test } from "bun:test";
import { allowMessage, cleanInput, excerpt, MAX_MSG_BYTES, newBucket, parseClientMsg, rateCheck, Strikes } from "../server/validate";

const p = (m: unknown, host = false) => parseClientMsg(JSON.stringify(m), host);

test("accepts exactly what our pages send", () => {
    expect(cleanInput({ k: "dir", d: "up", src: "swipe" })).toEqual({ k: "dir", d: "up", src: "swipe" });
    expect(cleanInput({ k: "act" })).toEqual({ k: "act" });
    expect(cleanInput({ k: "stick", a: -Math.PI, m: 0.5 })).toEqual({ k: "stick", a: -Math.PI, m: 0.5 });
    expect(cleanInput({ k: "tap", x: 0, y: 1000 })).toEqual({ k: "tap", x: 0, y: 1000 });
    expect(p({ t: "ping", c: 123 })).toEqual({ t: "ping", c: 123 });
    expect(p({ t: "hello", av: { bg: 1, fg: 2, pat: 3 } })).toEqual({ t: "hello", token: undefined, av: { bg: 1, fg: 2, pat: 3 } });
    expect(p({ t: "solo", score: 10, over: false, v: { b: "x" } })).toEqual({ t: "solo", score: 10, over: false, v: { b: "x" } });
    expect(p({ t: "host", cmd: "select", game: "blocks" }, true)).toEqual({ t: "host", cmd: "select", game: "blocks" });
    expect(p({ t: "host", cmd: "open" }, true)).toEqual({ t: "host", cmd: "open", code: undefined, key: undefined });
});

test("rejects tampered or malformed messages", () => {
    for (const m of [
        null,
        [],
        "hi",
        { t: "nope" },
        { t: "ping" },
        { t: "ping", c: "1" },
        { t: "in", e: { k: "dir", d: "sideways", src: "key" } },
        { t: "in", e: { k: "dir", d: "up", src: "key", extra: 1 } },
        { t: "in", e: { k: "stick", a: 7, m: 1 } },
        { t: "in", e: { k: "stick", a: 0, m: 2 } },
        { t: "in", e: { k: "tap", x: -1, y: 5 } },
        { t: "in", e: { k: "__proto__" } },
        { t: "hello", av: { bg: 99, fg: 0, pat: 0 } },
        { t: "hello", av: { bg: 1, fg: 1, pat: 2 } }, // invisible pattern
        { t: "hello", av: { bg: 1, fg: 2, pat: 1 }, name: "rude word" },
        { t: "hello", token: 5, av: { bg: 1, fg: 2, pat: 1 } },
        { t: "solo", score: -1, over: false },
        { t: "solo", score: 1e12, over: false },
        { t: "solo", score: 1, over: "yes" },
        { t: "host", cmd: "select", game: "blocks" }, // host command from a player
    ]) {
        expect(p(m)).toBeUndefined();
    }
    expect(p({ t: "hello", av: { bg: 1, fg: 2, pat: 1 } }, true)).toBeUndefined(); // player message from a host
    // An unknown game is well-formed (a page newer than the server); the room ignores it.
    expect(p({ t: "host", cmd: "select", game: "not-a-game" }, true)).toEqual({ t: "host", cmd: "select", game: "not-a-game" });
    expect(p({ t: "host", cmd: "team", id: "p1", team: 2 }, true)).toBeUndefined();
    expect(p({ t: "host", cmd: "rename", id: "p1", name: "x" }, true)).toBeUndefined();
    expect(parseClientMsg("{not json", false)).toBeUndefined();
    expect(parseClientMsg(JSON.stringify({ t: "solo", score: 1, over: false, v: { b: "x".repeat(MAX_MSG_BYTES) } }), false)).toBeUndefined();
});

test("rate limit allows bursts but stops floods", () => {
    const b = newBucket(0);
    let ok = 0;
    for (let i = 0; i < 500; i++) if (allowMessage(b, 0)) ok++;
    expect(ok).toBe(200);
    expect(allowMessage(b, 1000)).toBe(true); // refills over time
});

test("strikes block repeated wrong codes", () => {
    const s = new Strikes(3, 1000);
    for (let i = 0; i < 3; i++) s.add("1.2.3.4", 0);
    expect(s.blocked("1.2.3.4", 10)).toBe(true);
    expect(s.blocked("5.6.7.8", 10)).toBe(false);
    expect(s.blocked("1.2.3.4", 2000)).toBe(false);
});

test("a player sending too fast is ignored, not disconnected; only a real flood is", () => {
    // A laptop trackpad dragged hard for a whole minute: 150 messages a second.
    const b = newBucket(0);
    const seen = { ok: 0, skip: 0, flood: 0 };
    for (let i = 0; i < 150 * 60; i++) seen[rateCheck(b, (i * 1000) / 150)]++;
    expect(seen.flood).toBe(0);
    expect(seen.skip).toBeGreaterThan(0); // the excess is dropped
    expect(seen.ok).toBeGreaterThan(100 * 59);
    // A script blasting 5000 messages in one second is disconnected.
    const f = newBucket(0);
    let flooded = false;
    for (let i = 0; i < 5000; i++) if (rateCheck(f, i / 5) === "flood") flooded = true;
    expect(flooded).toBe(true);
});

test("refused messages are logged safely and briefly", () => {
    expect(excerpt('{"t":"x"}')).toBe('{"t":"x"}');
    expect(excerpt("a\u001b[31mb\u202ec")).toBe("a [31mb c");
    expect(excerpt("y".repeat(500))).toEndWith("… (500 bytes)");
    // Rejoin tokens and host keys never reach the log, even in a broken message.
    const hello = excerpt('{"t":"hello","token":"abc123secret","av":{"bg":99}}');
    expect(hello).not.toContain("abc123secret");
    expect(hello).toContain('"token":"[redacted]"');
    expect(excerpt('{"t":"host","cmd":"open","code":"ABCD","key" : "hostkey\\"x"}')).not.toContain("hostkey");
    expect(excerpt('{"t":"host","key":"cut-off-sec')).not.toContain("cut-off");
    expect(excerpt('{"t":"hello","token":12345}')).not.toContain("12345");
});
