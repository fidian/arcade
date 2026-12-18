// Drawing helpers shared by the games. Everything draws in a SIZE x SIZE square.
import { SIZE } from "./types";

export const FONT = `"Press Start 2P", "Courier New", ui-monospace, monospace`;

export function clear(ctx: CanvasRenderingContext2D, color = "#000") {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, SIZE, SIZE);
}

export function text(
    ctx: CanvasRenderingContext2D,
    s: string,
    x: number,
    y: number,
    size: number,
    color = "#fff",
    align: CanvasTextAlign = "center",
    glow = 0,
) {
    ctx.save();
    ctx.font = `bold ${size}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    if (glow) {
        ctx.shadowColor = color;
        ctx.shadowBlur = glow;
    }
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
    ctx.restore();
}

/** Faint CRT scanlines over the whole square. Skip on tiles. */
export function scanlines(ctx: CanvasRenderingContext2D, alpha = 0.12) {
    ctx.save();
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    for (let y = 0; y < SIZE; y += 4) ctx.fillRect(0, y, SIZE, 2);
    ctx.restore();
}

/** Beveled arcade block. */
export function block(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, color: string, tile = false) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, s, s);
    if (tile) return;
    const b = Math.max(2, s * 0.14);
    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.fillRect(x, y, s, b);
    ctx.fillRect(x, y, b, s);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(x, y + s - b, s, b);
    ctx.fillRect(x + s - b, y, b, s);
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

export function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
}

export const DIRS = {
    up: [0, -1],
    down: [0, 1],
    left: [-1, 0],
    right: [1, 0],
} as const;

export const OPPOSITE = { up: "down", down: "up", left: "right", right: "left" } as const;

/** Convert a stick angle to the nearest of 4 directions. */
export function angleToDir(a: number): "up" | "down" | "left" | "right" {
    const c = Math.cos(a);
    const s = Math.sin(a);
    if (Math.abs(c) > Math.abs(s)) return c > 0 ? "right" : "left";
    return s > 0 ? "down" : "up";
}
