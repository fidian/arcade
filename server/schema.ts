// Building blocks for solo-game view checks (see server/views.ts). A view comes from a
// player's device, so each solo game describes its exact shape: exact keys, finite numbers
// in tight ranges, strings limited to the characters the game uses, and short arrays.

export type Schema =
    | { k: "num"; lo: number; hi: number; int?: boolean }
    | { k: "str"; re: RegExp }
    | { k: "bool" }
    | { k: "arr"; of: Schema; max: number }
    | { k: "obj"; f: Record<string, Schema> }
    | { k: "null"; of: Schema };

export const num = (lo: number, hi: number): Schema => ({ k: "num", lo, hi });
export const int = (lo: number, hi: number): Schema => ({ k: "num", lo, hi, int: true });
export const str = (re: RegExp): Schema => ({ k: "str", re });
export const bool: Schema = { k: "bool" };
export const arr = (of: Schema, max: number): Schema => ({ k: "arr", of, max });
export const obj = (f: Record<string, Schema>): Schema => ({ k: "obj", f });
export const orNull = (of: Schema): Schema => ({ k: "null", of });

export const SCORE = int(0, 1e9);
export const MS = num(-1, 1e9);
export const LEVEL = int(0, 9999);

/** True when `v` has exactly the shape `s` describes. */
export function matches(s: Schema, v: unknown): boolean {
    switch (s.k) {
        case "num":
            return typeof v === "number" && Number.isFinite(v) && v >= s.lo && v <= s.hi && (!s.int || Number.isInteger(v));
        case "str":
            return typeof v === "string" && s.re.test(v);
        case "bool":
            return typeof v === "boolean";
        case "arr":
            return Array.isArray(v) && v.length <= s.max && v.every((x) => matches(s.of, x));
        case "null":
            return v === null || matches(s.of, v);
        case "obj": {
            if (!v || typeof v !== "object" || Array.isArray(v)) return false;
            const o = v as Record<string, unknown>;
            const keys = Object.keys(o);
            return keys.length === Object.keys(s.f).length && keys.every((k) => Object.hasOwn(s.f, k) && matches(s.f[k]!, o[k]));
        }
    }
}

