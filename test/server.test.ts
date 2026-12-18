import { describe, expect, test } from "bun:test";
import { candidates, pickAddress } from "../server/address";
import { placementPoints } from "../shared/protocol";

// Interfaces seen on the instructor's laptop: Wi-Fi plus several Docker bridges.
const laptop = {
    lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    docker0: [{ address: "172.17.0.1", family: "IPv4", internal: false }],
    "br-1a2b3c": [{ address: "172.18.0.1", family: "IPv4", internal: false }],
    wlp0s20f3: [
        { address: "192.168.8.123", family: "IPv4", internal: false },
        { address: "fe80::1", family: "IPv6", internal: false },
    ],
};

describe("join address", () => {
    test("prefers the Wi-Fi address over Docker bridges", () => {
        expect(pickAddress(undefined, laptop)).toBe("192.168.8.123");
    });

    test("skips docker/bridge interfaces entirely", () => {
        expect(candidates(laptop).map((c) => c.address)).toEqual(["192.168.8.123"]);
    });

    test("override wins", () => {
        expect(pickAddress("10.0.0.5", laptop)).toBe("10.0.0.5");
    });

    test("falls back to localhost when there is no network", () => {
        expect(pickAddress(undefined, { lo: laptop.lo })).toBe("localhost");
    });

    test("ranks 10.x after 192.168.x and ignores link-local", () => {
        const c = candidates({
            eth0: [{ address: "10.1.1.2", family: "IPv4", internal: false }],
            wlan0: [{ address: "169.254.3.3", family: "IPv4", internal: false }],
            wlan1: [{ address: "192.168.0.9", family: 4, internal: false }],
        });
        expect(c.map((x) => x.address)).toEqual(["192.168.0.9", "10.1.1.2"]);
    });
});

describe("placement points", () => {
    test("first place earns the most, with a podium bonus", () => {
        const p = placementPoints([
            { id: "a", score: 10 },
            { id: "b", score: 30 },
            { id: "c", score: 20 },
            { id: "d", score: 0 },
        ]);
        expect(p.get("b")).toEqual({ place: 1, points: 4 + 5 });
        expect(p.get("c")).toEqual({ place: 2, points: 3 + 3 });
        expect(p.get("a")).toEqual({ place: 3, points: 2 + 1 });
        expect(p.get("d")).toEqual({ place: 4, points: 1 });
    });

    test("ties share the better place", () => {
        const p = placementPoints([
            { id: "a", score: 5 },
            { id: "b", score: 5 },
            { id: "c", score: 1 },
        ]);
        expect(p.get("a")!.place).toBe(1);
        expect(p.get("b")!.place).toBe(1);
        expect(p.get("c")!.place).toBe(3);
    });
});
