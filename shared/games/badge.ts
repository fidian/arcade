// Badge helpers shared by the arena games: a compact badge encoding for `static`
// roster data, and a pattern fill that stays anchored and scaled to world space.
import { AVATAR_COLORS, avatarAccent, avatarFill, type Avatar } from "../avatar";

/** Compact badge for views: [bg, fg, pat] (indices, see shared/avatar.ts). */
export type Badge = [number, number, number];

export function toBadge(a: Avatar): Badge {
    return [a.bg, a.fg, a.pat];
}

export function badgeAv(b: Badge | undefined): Avatar {
    return b ? { bg: b[0], fg: b[1], pat: b[2] } : { bg: 10, fg: 11, pat: 0 };
}

/** Badge background color (the player's main color). */
export function badgeColor(b: Badge | undefined): string {
    return (b && AVATAR_COLORS[b[0]]) || "#ffffff";
}

/** Pattern color (outlines, trails, stripes). */
export function badgeAccent(b: Badge | undefined): string {
    return avatarAccent(badgeAv(b));
}

/** Pixel size of the cached pattern tile; scaled with setTransform, so one canvas per badge. */
const BASE = 32;

/**
 * Fill style tiling the badge pattern with one repeat every `cell` canvas units, with the
 * pattern grid anchored at (ox, oy) so it moves with the world instead of sliding under a
 * moving camera. Falls back to the plain background color for solid badges / no DOM.
 * Set the returned style right before filling (the cached pattern is shared).
 */
export function badgeFill(ctx: CanvasRenderingContext2D, b: Badge | undefined, cell: number, ox = 0, oy = 0): string | CanvasPattern {
    const fill = avatarFill(ctx, badgeAv(b), BASE);
    if (typeof fill === "string") return fill;
    const k = cell / BASE;
    fill.setTransform?.({ a: k, b: 0, c: 0, d: k, e: ox, f: oy });
    return fill;
}

/**
 * Replace roster entry `i` ([id, badge]) if the player's badge changed (a rejoin with a
 * new badge). Returns the new roster, or null when nothing changed.
 */
export function rosterWithBadge<T extends [string, Badge]>(roster: T[], i: number, a: Avatar): T[] | null {
    const e = roster[i];
    const b = toBadge(a);
    if (!e || (e[1][0] === b[0] && e[1][1] === b[1] && e[1][2] === b[2])) return null;
    return roster.map((x, k) => (k === i ? ([x[0], b] as T) : x));
}
