import type { Avatar } from "./avatar";
// Contract shared by every game, the server, and the clients.
//
// All games draw into a square of SIZE x SIZE logical pixels. The client scales
// that square to fit the device; the host page scales it down for player tiles.

export const SIZE = 1000;

export type Dir = "up" | "down" | "left" | "right";

/**
 * Normalized player input. The client input layer turns keyboard, mouse, and
 * touch into these events; games pick the ones they care about.
 *
 * - dir:   discrete direction. From a key press (src "key") or from every ~30px of
 *          a swipe stroke (src "swipe"). Key auto-repeat is NOT sent; games that
 *          want repeat (e.g. sliding a piece) handle it with dirUp + time.
 * - dirUp: the key for that direction was released (keyboard only).
 * - flick: a fast swipe gesture ended in this direction (e.g. hard drop).
 * - act:   primary action (Space / Enter / tap).
 * - act2:  secondary action (Shift / X / two-finger tap).
 * - tap:   a tap at a logical position inside the square (0..SIZE). Always
 *          followed by an `act` event as well.
 * - stick: analog steering. Angle in radians (0 = right, PI/2 = down), magnitude
 *          0..1. From held keys or from dragging relative to where the finger went
 *          down (virtual joystick). m = 0 means released.
 * - trace: where the first finger / mouse button is, in logical units (may be a little
 *          outside 0..SIZE). s: 0 pressed (sent at once, unlike tap), 1 moved, 2 released.
 *          SOLO GAMES ONLY: it never leaves the device (arena games don't get it).
 */
export type Input =
    | { k: "dir"; d: Dir; src: "key" | "swipe" }
    | { k: "dirUp"; d: Dir }
    | { k: "flick"; d: Dir }
    | { k: "act" }
    | { k: "act2" }
    | { k: "tap"; x: number; y: number }
    | { k: "stick"; a: number; m: number }
    | { k: "trace"; x: number; y: number; s: 0 | 1 | 2 };

/** Sound effect request. Name is looked up in the game's `sounds` table. */
export interface Fx {
    /** Only play on this player's device (arena games). Omit to play for everyone. */
    p?: string;
    s: string;
}

/** A synthesized sound: a sequence of tones. See shared/audio.ts. */
export interface Tone {
    f: number; // start frequency Hz
    to?: number; // slide to this frequency
    d: number; // duration seconds
    w?: OscillatorType; // waveform, default "square"
    v?: number; // volume 0..1, default 0.2
    noise?: boolean; // white noise burst instead of oscillator
    at?: number; // start offset seconds from the beginning of the sound
}

export type SoundTable = Record<string, Tone[]>;

export interface RenderOpts {
    /** Milliseconds, for animation (blinking, pulsing). */
    t: number;
    /** The player whose screen this is (arena games center/highlight them). */
    me: string | null;
    /** True when drawn as a small tile on the host page; skip fine detail. */
    tile: boolean;
    /**
     * Badge of the player whose screen this is (solo games: use it for the player's
     * character; it is not part of the view). Absent in picker previews and solo mode
     * on the home page; fall back to the game's own look.
     */
    av?: Avatar;
}

interface GameBase<V> {
    id: string;
    /** Internal label for logs/code only. Never shown to players (use the preview). */
    label: string;
    /** Max seconds of a scored round. */
    timeLimitSec: number;
    /** Short instructions shown under the square during practice. */
    help: string;
    sounds: SoundTable;
    /** Draw a view into a SIZE x SIZE square. Must not depend on anything but `view`. */
    render(ctx: CanvasRenderingContext2D, view: V, opts: RenderOpts): void;
    /** A good-looking view used as the "screenshot" in the host's game picker. */
    preview(): V;
    /** Corner label in the host's picker. Default: SOLO / MULTI / TEAMS. */
    badge?: string;
}

/**
 * Solo games run entirely on each player's device. Every player gets the same seed,
 * so pieces / mazes / obstacles are identical for everyone.
 */
export interface SoloGame<S = any, V = any> extends GameBase<V> {
    kind: "solo";
    init(seed: number): S;
    input(state: S, ev: Input): void;
    /** Advance by dt milliseconds. Called every animation frame (dt capped at 50). */
    step(state: S, dt: number): void;
    /** Drain and return pending sound effects. */
    fx(state: S): Fx[];
    score(state: S): number;
    over(state: S): boolean;
    /** Small JSON-safe view. Rendered locally every frame and sent to the host ~5x/s. */
    view(state: S): V;
}

export interface ArenaPlayer {
    id: string;
    /** Always "" on the server: players have no names. Kept for older games. */
    name: string;
    /** Badge background color: the player's main color in games. */
    color: string;
    /** The player's badge (colors + pattern). Draw it with shared/avatar.ts. */
    av: Avatar;
    /** Team index for team games (0 or 1). */
    team?: number;
}

/**
 * Arena games run on the server (20 ticks/s). Clients send inputs and render the
 * broadcast view. One view is built per tick and sent to everybody; render() uses
 * opts.me to pick a camera / highlight.
 */
export interface ArenaGame<S = any, V = any> extends GameBase<V> {
    kind: "arena";
    teams?: boolean;
    /** Split players into two even teams at random for every practice and round (ignores host team picks). */
    randomTeams?: boolean;
    /** demo = practice mode: eliminated players respawn and nothing matters. */
    init(seed: number, players: ArenaPlayer[], demo: boolean): S;
    /** A player joined mid-practice (never called during a scored round). */
    join(state: S, p: ArenaPlayer): void;
    /** A player disconnected or was kicked. */
    leave(state: S, id: string): void;
    input(state: S, id: string, ev: Input): void;
    step(state: S, dt: number): void;
    fx(state: S): Fx[];
    /** Score per player id (higher is better). Team games include the team bonus. */
    scores(state: S): Record<string, number>;
    /** Player is still in play (false once eliminated in a scored round). */
    alive(state: S, id: string): boolean;
    /** Round finished early (e.g. one survivor, base destroyed). */
    over(state: S): boolean;
    /**
     * JSON-safe view for this tick. Keep it compact: it goes to ~30 devices 20x/s.
     * Large rarely-changing data (walls, maps, pellets) should go under `static`
     * with a version number; the server only resends it when the version changes.
     */
    view(state: S): V & { static?: { ver: number; data: unknown } };
    /**
     * Optional: send only what changed. When a game has both, the server sends a full view
     * now and then (round start, anyone joining, every few seconds) and otherwise only
     * diff(previous view, this view). Clients rebuild the view with patch(previous, d), which
     * must return exactly the view diff was given. Views here have no `static` or `fx`.
     * diff returns null when a full view would be simpler; the server then sends it whole.
     */
    diff?(prev: V, next: V): unknown | null;
    patch?(prev: V, d: unknown): V;
}

export type Game = SoloGame | ArenaGame;

/** The client merges `static` into the view it renders as `view.staticData`. */
export interface WithStatic<T> {
    staticData?: T;
}
