// Turns keyboard, mouse, and touch into normalized game Input events.
import { SIZE, type Dir, type Input } from "../shared/types";

const KEYS: Record<string, Dir> = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    KeyW: "up",
    KeyS: "down",
    KeyA: "left",
    KeyD: "right",
};

const SWIPE_STEP = 30; // px of drag per direction event
const STICK_DEAD = 10; // px before the virtual joystick engages
const STICK_FULL = 70; // px for full stick magnitude
const STICK_MS = 40; // at most 25 joystick updates a second
const TAP_MS = 300;
const FLICK_SPEED = 1.1; // px per ms

function dominant(dx: number, dy: number): Dir {
    if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "right" : "left";
    return dy > 0 ? "down" : "up";
}

export class InputLayer {
    private handler: (e: Input) => void = () => {};
    private heldKeys = new Set<Dir>();
    private pointers = new Map<number, { ox: number; oy: number; ax: number; ay: number; t0: number; moved: boolean; trail: { x: number; y: number; t: number }[] }>();
    private multi = false;
    /** The pointer that produces "trace" events (the first one down). */
    private tracing: number | null = null;
    private lastStick = "";
    enabled = true;

    constructor(private canvas: HTMLCanvasElement) {
        window.addEventListener("keydown", (e) => this.keyDown(e));
        window.addEventListener("keyup", (e) => this.keyUp(e));
        window.addEventListener("blur", () => this.releaseAll());
        const opts = { passive: false } as AddEventListenerOptions;
        document.addEventListener("pointerdown", (e) => this.down(e), opts);
        document.addEventListener("pointermove", (e) => this.move(e), opts);
        document.addEventListener("pointerup", (e) => this.up(e), opts);
        document.addEventListener("pointercancel", (e) => this.up(e, true), opts);
        // Stop iOS from scrolling / zooming while playing.
        document.addEventListener("touchmove", (e) => {
            if (this.enabled && !this.isUi(e.target)) e.preventDefault();
        }, opts);
    }

    onInput(h: (e: Input) => void) {
        this.handler = h;
    }

    private emit(e: Input) {
        if (this.enabled) this.handler(e);
    }

    private trace(e: PointerEvent, s: 0 | 1 | 2) {
        const r = this.canvas.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const x = ((e.clientX - r.left) / r.width) * SIZE;
        const y = ((e.clientY - r.top) / r.height) * SIZE;
        if (Number.isFinite(x) && Number.isFinite(y)) this.emit({ k: "trace", x, y, s });
    }

    private isUi(target: EventTarget | null) {
        return target instanceof Element && !!target.closest("button, input, select, a, .ui");
    }

    // ---------------------------------------------------------------- keyboard

    private keyDown(e: KeyboardEvent) {
        if (this.isUi(e.target) && e.target instanceof HTMLInputElement) return;
        const d = KEYS[e.code];
        if (d) {
            e.preventDefault();
            if (e.repeat) return;
            this.heldKeys.add(d);
            this.emit({ k: "dir", d, src: "key" });
            this.keyStick();
            return;
        }
        if (e.code === "Space" || e.code === "Enter") {
            e.preventDefault();
            if (!e.repeat) this.emit({ k: "act" });
        } else if (e.code === "ShiftLeft" || e.code === "ShiftRight" || e.code === "KeyX" || e.code === "KeyC") {
            e.preventDefault();
            if (!e.repeat) this.emit({ k: "act2" });
        }
    }

    private keyUp(e: KeyboardEvent) {
        const d = KEYS[e.code];
        if (!d) return;
        this.heldKeys.delete(d);
        this.emit({ k: "dirUp", d });
        this.keyStick();
    }

    private releaseAll() {
        for (const d of this.heldKeys) this.emit({ k: "dirUp", d });
        this.heldKeys.clear();
        this.keyStick();
    }

    private keyStick() {
        let x = 0;
        let y = 0;
        if (this.heldKeys.has("left")) x--;
        if (this.heldKeys.has("right")) x++;
        if (this.heldKeys.has("up")) y--;
        if (this.heldKeys.has("down")) y++;
        this.stick(x || y ? Math.atan2(y, x) : 0, x || y ? 1 : 0);
    }

    private stickAt = 0;
    private stickTimer: ReturnType<typeof setTimeout> | null = null;
    private stickNext: Input | null = null;

    /**
     * Joystick updates: at most one every STICK_MS (the latest wins), so fast touch
     * screens (120 Hz) don't exceed the server's message rate. Releasing is sent at once.
     */
    private stick(a: number, m: number) {
        const key = m ? `${a.toFixed(2)}:${m.toFixed(1)}` : "0";
        if (key === this.lastStick) return;
        this.lastStick = key;
        const e: Input = { k: "stick", a, m };
        const now = performance.now();
        if (m === 0 || now - this.stickAt >= STICK_MS) {
            if (this.stickTimer) clearTimeout(this.stickTimer);
            this.stickTimer = null;
            this.stickNext = null;
            this.stickAt = now;
            this.emit(e);
            return;
        }
        this.stickNext = e;
        this.stickTimer ??= setTimeout(() => {
            this.stickTimer = null;
            if (!this.stickNext) return;
            this.stickAt = performance.now();
            const next = this.stickNext;
            this.stickNext = null;
            this.emit(next);
        }, STICK_MS - (now - this.stickAt));
    }

    // ---------------------------------------------------------------- pointer

    private down(e: PointerEvent) {
        if (!this.enabled || this.isUi(e.target)) return;
        e.preventDefault();
        if (this.pointers.size >= 1) {
            // Second finger: secondary action.
            this.multi = true;
            this.emit({ k: "act2" });
        }
        this.pointers.set(e.pointerId, {
            ox: e.clientX,
            oy: e.clientY,
            ax: e.clientX,
            ay: e.clientY,
            t0: performance.now(),
            moved: false,
            trail: [{ x: e.clientX, y: e.clientY, t: performance.now() }],
        });
        if (this.tracing === null) {
            this.tracing = e.pointerId;
            this.trace(e, 0);
        }
    }

    private move(e: PointerEvent) {
        const p = this.pointers.get(e.pointerId);
        if (!p) return;
        e.preventDefault();
        if (this.tracing === e.pointerId) this.trace(e, 1);
        const now = performance.now();
        p.trail.push({ x: e.clientX, y: e.clientY, t: now });
        while (p.trail.length > 2 && now - p.trail[0]!.t > 100) p.trail.shift();

        // Virtual joystick relative to where the finger went down.
        const sx = e.clientX - p.ox;
        const sy = e.clientY - p.oy;
        const dist = Math.hypot(sx, sy);
        if (dist > STICK_DEAD && !this.multi) this.stick(Math.atan2(sy, sx), Math.min(1, dist / STICK_FULL));

        // "Draw a direction": one dir event per SWIPE_STEP of travel.
        const dx = e.clientX - p.ax;
        const dy = e.clientY - p.ay;
        if (Math.hypot(dx, dy) >= SWIPE_STEP && !this.multi) {
            p.moved = true;
            this.emit({ k: "dir", d: dominant(dx, dy), src: "swipe" });
            p.ax = e.clientX;
            p.ay = e.clientY;
        }
    }

    private up(e: PointerEvent, cancel = false) {
        const p = this.pointers.get(e.pointerId);
        if (!p) return;
        this.pointers.delete(e.pointerId);
        if (this.tracing === e.pointerId) {
            this.trace(e, 2);
            this.tracing = null;
        }
        const now = performance.now();
        if (!cancel && !this.multi) {
            const total = Math.hypot(e.clientX - p.ox, e.clientY - p.oy);
            if (!p.moved && total < SWIPE_STEP && now - p.t0 < TAP_MS) {
                const r = this.canvas.getBoundingClientRect();
                const x = ((e.clientX - r.left) / r.width) * SIZE;
                const y = ((e.clientY - r.top) / r.height) * SIZE;
                if (x >= 0 && y >= 0 && x <= SIZE && y <= SIZE) this.emit({ k: "tap", x, y });
                this.emit({ k: "act" });
            } else {
                const first = p.trail[0]!;
                const dt = Math.max(1, now - first.t);
                const vx = (e.clientX - first.x) / dt;
                const vy = (e.clientY - first.y) / dt;
                if (Math.hypot(vx, vy) > FLICK_SPEED) this.emit({ k: "flick", d: dominant(vx, vy) });
            }
        }
        if (this.pointers.size === 0) {
            this.multi = false;
            this.stick(0, 0);
        }
    }
}
