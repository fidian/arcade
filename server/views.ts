// Solo games run on each player's device and send a small "view" of their screen so the
// host can draw a tile of it. A view comes from the client, so it is checked here against
// a strict schema before it is relayed: exact keys, finite numbers in tight ranges (render
// loops depend on some of them), strings limited to the characters the game uses, and
// short arrays. Nothing a player sends can become free text or a huge loop on the host.

import { MAZES } from "../shared/games/maze/index";

type Schema =
    | { k: "num"; lo: number; hi: number; int?: boolean }
    | { k: "str"; re: RegExp }
    | { k: "bool" }
    | { k: "arr"; of: Schema; max: number }
    | { k: "obj"; f: Record<string, Schema> }
    | { k: "null"; of: Schema };

const num = (lo: number, hi: number): Schema => ({ k: "num", lo, hi });
const int = (lo: number, hi: number): Schema => ({ k: "num", lo, hi, int: true });
const str = (re: RegExp): Schema => ({ k: "str", re });
const bool: Schema = { k: "bool" };
const arr = (of: Schema, max: number): Schema => ({ k: "arr", of, max });
const obj = (f: Record<string, Schema>): Schema => ({ k: "obj", f });
const orNull = (of: Schema): Schema => ({ k: "null", of });

const SCORE = int(0, 1e9);
const MS = num(-1, 1e9);
const LEVEL = int(0, 9999);

const SCHEMAS: Record<string, Schema> = {
    blocks: obj({
        b: str(/^[0-7]{200}$/),
        c: orNull(obj({ t: int(1, 7), r: int(0, 3), x: int(-4, 14), y: int(-4, 24) })),
        g: int(-4, 24),
        n: arr(int(1, 7), 7),
        h: int(-1, 7),
        s: SCORE,
        l: int(0, 1e7),
        lv: LEVEL,
        cl: arr(int(-2, 22), 4),
        o: bool,
    }),
    maze: obj({
        m: int(0, MAZES.length - 1),
        d: str(/^[0-2]{1,2000}$/),
        p: arr(num(-10, 100), 4),
        g: arr(arr(num(-10, 100), 5), 8),
        ft: MS,
        s: SCORE,
        lv: LEVEL,
        li: int(0, 9),
        ph: int(0, 4),
        pt: MS,
        b: int(-1, 20),
        pop: orNull(arr(num(-10, 1e6), 3)),
    }),
    runner: obj({
        d: num(0, 1e8),
        sp: num(0, 1000),
        lx: num(-5, 5),
        y: num(-50, 100),
        gy: num(-50, 100),
        r: MS,
        o: arr(num(-1e5, 1e5), 800),
        c: arr(num(-1e5, 1e5), 900),
        p: arr(num(-1e5, 1e5), 90),
        mg: MS,
        x2: MS,
        co: int(0, 1e8),
        s: SCORE,
        cr: MS,
        bu: MS,
        ov: bool,
    }),
    merge: obj({
        g: str(/^[0-9a-z]{16}$/),
        m: arr(int(0, 40), 48),
        mg: arr(int(0, 15), 16),
        n: int(-1, 15),
        a: MS,
        s: SCORE,
        b: int(0, 40),
        bt: MS,
        mv: int(0, 1e8),
        o: bool,
    }),
    memory: obj({
        w: int(1, 12),
        h: int(1, 12),
        c: str(/^[?A-Za-z]{1,144}$/),
        f: arr(num(0, 1e6), 432),
        cu: int(-1, 143),
        hp: int(0, 9),
        ht: MS,
        s: SCORE,
        lv: LEVEL,
        mt: arr(num(0, 1e6), 3),
        cb: int(-1, 1e8),
        o: bool,
    }),
    defense: obj({
        w: int(1, 9999),
        ph: int(0, 3),
        pt: MS,
        s: SCORE,
        c: int(0, 63),
        sp: int(0, 9),
        am: arr(int(-1, 10), 3),
        x: int(0, 1000),
        y: int(0, 1000),
        sb: int(-1, 2),
        e: arr(int(-200, 1200), 160),
        m: arr(int(-100, 1100), 50),
        b: arr(int(-100, 1100), 200),
        tb: arr(int(0, 1e8), 3),
    }),
    dash: obj({
        sd: int(0, 0xffffffff),
        x: int(0, 9900000),
        y: int(-300, 1100),
        r: int(0, 359),
        m: int(0, 1),
        f: bool,
        a: int(0, 1e6),
        b: int(0, 99000),
        s: SCORE,
        dt: int(0, 600),
        c: int(0, 99000),
        tr: arr(int(-300, 1100), 8),
        e: arr(int(-300, 9900000), 16),
    }),
};

function check(s: Schema, v: unknown): boolean {
    switch (s.k) {
        case "num":
            return typeof v === "number" && Number.isFinite(v) && v >= s.lo && v <= s.hi && (!s.int || Number.isInteger(v));
        case "str":
            return typeof v === "string" && s.re.test(v);
        case "bool":
            return typeof v === "boolean";
        case "arr":
            return Array.isArray(v) && v.length <= s.max && v.every((x) => check(s.of, x));
        case "null":
            return v === null || check(s.of, v);
        case "obj": {
            if (!v || typeof v !== "object" || Array.isArray(v)) return false;
            const o = v as Record<string, unknown>;
            const keys = Object.keys(o);
            return keys.length === Object.keys(s.f).length && keys.every((k) => Object.hasOwn(s.f, k) && check(s.f[k]!, o[k]));
        }
    }
}

/** True when `v` is exactly the shape the solo game `gameId` produces. */
export function validSoloView(gameId: string, v: unknown): boolean {
    const s = SCHEMAS[gameId];
    return !!s && check(s, v);
}

export const soloViewGames = Object.keys(SCHEMAS);
