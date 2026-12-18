import { SIZE } from "../shared/types";

/**
 * Keeps the game square as large as possible. Portrait puts the info bar below
 * the square, landscape puts it to the right.
 */
export function fitSquare(stage: HTMLElement, square: HTMLElement, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
    const resize = () => {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const landscape = w > h * 1.15;
        stage.classList.toggle("landscape", landscape);
        const side = Math.floor(landscape ? Math.min(h, w - 240) : Math.min(w, h - 150));
        square.style.width = square.style.height = `${side}px`;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = canvas.height = Math.round(side * dpr);
        canvas.style.width = canvas.style.height = `${side}px`;
        ctx.setTransform(canvas.width / SIZE, 0, 0, canvas.height / SIZE, 0, 0);
    };
    addEventListener("resize", resize);
    addEventListener("orientationchange", () => setTimeout(resize, 200));
    resize();
    return resize;
}

/** Fixed-size canvas (host tiles / picker previews). */
export function sizeCanvas(canvas: HTMLCanvasElement, px: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.height = Math.round(px * dpr);
    canvas.style.width = canvas.style.height = `${px}px`;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(canvas.width / SIZE, 0, 0, canvas.height / SIZE, 0, 0);
    return ctx;
}
