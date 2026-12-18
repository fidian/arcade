// Players have no names (nothing to censor). Instead each player picks a badge:
// a background color, a pattern, and a pattern color. Badges are unique in a group.

export interface Avatar {
    /** Background color index into AVATAR_COLORS. Also the player's color inside arena games. */
    bg: number;
    /** Pattern color index into AVATAR_COLORS. */
    fg: number;
    /** Pattern index into PATTERNS. */
    pat: number;
}

export const AVATAR_COLORS = [
    "#ff4d4d", "#ff9f1a", "#ffd93d", "#6bdc4b", "#1dd3b0", "#27c4ff",
    "#4d7cff", "#9b5cff", "#e056fd", "#ff6fae", "#ffffff", "#3a3a4a",
];

export const PATTERNS = ["solid", "stripes", "dots", "checks", "ring", "cross", "diamond", "star"] as const;

export function avatarColor(a: Avatar): string {
    return AVATAR_COLORS[a.bg] ?? "#ffffff";
}

/** Identity used for uniqueness. A solid badge ignores its pattern color. */
export function avatarKey(a: Avatar): string {
    return a.pat === 0 ? `${a.bg}.0` : `${a.bg}.${a.pat}.${a.fg}`;
}

/** Validate a client-sent avatar. */
export function cleanAvatar(x: unknown): Avatar | undefined {
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    const ok = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < max;
    if (!ok(o.bg, AVATAR_COLORS.length) || !ok(o.fg, AVATAR_COLORS.length) || !ok(o.pat, PATTERNS.length)) return;
    const a = { bg: o.bg as number, fg: o.fg as number, pat: o.pat as number };
    if (a.pat !== 0 && a.fg === a.bg) return; // pattern would be invisible
    return a;
}

export function randomAvatar(taken: Set<string> = new Set()): Avatar {
    for (let i = 0; i < 200; i++) {
        const bg = Math.floor(Math.random() * AVATAR_COLORS.length);
        let fg = Math.floor(Math.random() * (AVATAR_COLORS.length - 1));
        if (fg >= bg) fg++;
        const a = { bg, fg, pat: 1 + Math.floor(Math.random() * (PATTERNS.length - 1)) };
        if (!taken.has(avatarKey(a))) return a;
    }
    return { bg: 0, fg: 10, pat: 1 };
}

/** Draw a round badge centered at (x, y) with radius r. */
export function drawAvatar(ctx: CanvasRenderingContext2D, a: Avatar, x: number, y: number, r: number) {
    const bg = AVATAR_COLORS[a.bg] ?? "#fff";
    const fg = AVATAR_COLORS[a.fg] ?? "#000";
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.clip();
    ctx.fillStyle = fg;
    ctx.strokeStyle = fg;
    const u = r / 4;
    switch (PATTERNS[a.pat]) {
        case "stripes":
            ctx.lineWidth = u * 0.9;
            for (let i = -4; i <= 4; i++) {
                ctx.beginPath();
                ctx.moveTo(x + i * u * 2 - r, y + r);
                ctx.lineTo(x + i * u * 2 + r, y - r);
                ctx.stroke();
            }
            break;
        case "dots":
            for (let i = -2; i <= 2; i++)
                for (let j = -2; j <= 2; j++) {
                    if ((i + j) % 2) continue;
                    ctx.beginPath();
                    ctx.arc(x + i * u * 1.6, y + j * u * 1.6, u * 0.55, 0, Math.PI * 2);
                    ctx.fill();
                }
            break;
        case "checks":
            for (let i = -4; i < 4; i++) for (let j = -4; j < 4; j++) if ((i + j) & 1) ctx.fillRect(x + i * u, y + j * u, u, u);
            break;
        case "ring":
            ctx.lineWidth = u * 0.9;
            ctx.beginPath();
            ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(x, y, r * 0.15, 0, Math.PI * 2);
            ctx.fill();
            break;
        case "cross":
            ctx.fillRect(x - u * 0.6, y - r, u * 1.2, r * 2);
            ctx.fillRect(x - r, y - u * 0.6, r * 2, u * 1.2);
            break;
        case "diamond":
            ctx.beginPath();
            ctx.moveTo(x, y - r * 0.7);
            ctx.lineTo(x + r * 0.7, y);
            ctx.lineTo(x, y + r * 0.7);
            ctx.lineTo(x - r * 0.7, y);
            ctx.closePath();
            ctx.fill();
            break;
        case "star":
            ctx.beginPath();
            for (let i = 0; i < 10; i++) {
                const ang = -Math.PI / 2 + (i * Math.PI) / 5;
                const rr = i % 2 ? r * 0.3 : r * 0.72;
                ctx.lineTo(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr);
            }
            ctx.closePath();
            ctx.fill();
            break;
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(x, y, r - Math.max(1, r * 0.06) / 2, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, r * 0.06);
    ctx.strokeStyle = "#000a";
    ctx.stroke();
}

const urlCache = new Map<string, string>();

/** Badge as an image URL for use in HTML (browser only). */
export function avatarUrl(a: Avatar, px = 64): string {
    const key = `${avatarKey(a)}.${a.fg}@${px}`;
    let url = urlCache.get(key);
    if (!url) {
        const c = document.createElement("canvas");
        c.width = c.height = px;
        drawAvatar(c.getContext("2d")!, a, px / 2, px / 2, px / 2);
        url = c.toDataURL();
        urlCache.set(key, url);
    }
    return url;
}

/** An <img> of the badge, sized by CSS class "av". */
export function avatarImg(a: Avatar, cls = "av"): HTMLImageElement {
    const img = document.createElement("img");
    img.className = cls;
    img.alt = "";
    img.src = avatarUrl(a);
    return img;
}

const patternCache = new Map<string, CanvasPattern | string>();

/**
 * A fill style that tiles the badge's pattern (background color + pattern color), for
 * filling any shape: a snake body, a blob, a frog. `cell` is the size of one pattern
 * repeat in canvas units. Solid badges (and environments without a DOM, like tests and
 * the server) get the plain background color.
 */
export function avatarFill(ctx: CanvasRenderingContext2D, a: Avatar, cell = 24): CanvasPattern | string {
    const bg = AVATAR_COLORS[a.bg] ?? "#fff";
    if (a.pat === 0 || typeof document === "undefined") return bg;
    const px = Math.max(6, Math.round(cell));
    const key = `${avatarKey(a)}@${px}`;
    let fill = patternCache.get(key);
    if (!fill) {
        const c = document.createElement("canvas");
        c.width = c.height = px;
        const g = c.getContext("2d")!;
        g.fillStyle = bg;
        g.fillRect(0, 0, px, px);
        // Draw the pattern on a square slightly larger than the cell so it tiles seamlessly enough.
        g.save();
        g.beginPath();
        g.rect(0, 0, px, px);
        g.clip();
        drawPatternSquare(g, a, px);
        g.restore();
        fill = ctx.createPattern(c, "repeat") ?? bg;
        if (patternCache.size > 500) patternCache.clear();
        patternCache.set(key, fill);
    }
    return fill;
}

/** The pattern of a badge on a square tile (for avatarFill). */
function drawPatternSquare(g: CanvasRenderingContext2D, a: Avatar, s: number) {
    const fg = AVATAR_COLORS[a.fg] ?? "#000";
    g.fillStyle = fg;
    g.strokeStyle = fg;
    const u = s / 4;
    switch (PATTERNS[a.pat]) {
        case "stripes":
            g.lineWidth = u * 0.9;
            for (let i = -1; i <= 1; i++) {
                g.beginPath();
                g.moveTo(i * s, s);
                g.lineTo(i * s + s, 0);
                g.stroke();
            }
            break;
        case "dots":
            g.beginPath();
            g.arc(s / 4, s / 4, u * 0.6, 0, Math.PI * 2);
            g.arc((s * 3) / 4, (s * 3) / 4, u * 0.6, 0, Math.PI * 2);
            g.fill();
            break;
        case "checks":
            g.fillRect(0, 0, s / 2, s / 2);
            g.fillRect(s / 2, s / 2, s / 2, s / 2);
            break;
        case "ring":
            g.lineWidth = u * 0.6;
            g.beginPath();
            g.arc(s / 2, s / 2, s * 0.3, 0, Math.PI * 2);
            g.stroke();
            break;
        case "cross":
            g.fillRect(s / 2 - u * 0.4, 0, u * 0.8, s);
            g.fillRect(0, s / 2 - u * 0.4, s, u * 0.8);
            break;
        case "diamond":
            g.beginPath();
            g.moveTo(s / 2, s * 0.15);
            g.lineTo(s * 0.85, s / 2);
            g.lineTo(s / 2, s * 0.85);
            g.lineTo(s * 0.15, s / 2);
            g.closePath();
            g.fill();
            break;
        case "star":
            g.beginPath();
            for (let i = 0; i < 10; i++) {
                const ang = -Math.PI / 2 + (i * Math.PI) / 5;
                const rr = i % 2 ? s * 0.13 : s * 0.36;
                g.lineTo(s / 2 + Math.cos(ang) * rr, s / 2 + Math.sin(ang) * rr);
            }
            g.closePath();
            g.fill();
            break;
    }
}

/** The pattern color (for outlines, trails, bullets). Solid badges use a darker shade of the background. */
export function avatarAccent(a: Avatar): string {
    return a.pat === 0 ? "#000000" : (AVATAR_COLORS[a.fg] ?? "#000000");
}
