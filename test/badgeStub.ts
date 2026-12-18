// Helpers for arena-game tests: players with badges, and a fake DOM so avatarFill
// takes its pattern path (it returns the plain color when there is no document).
import type { Avatar } from "../shared/avatar";
import type { ArenaPlayer } from "../shared/types";
import { AVATAR_COLORS } from "../shared/avatar";
import { stubCtx } from "./stubCanvas";

export function testAv(i: number): Avatar {
    const bg = i % AVATAR_COLORS.length;
    return { bg, fg: (bg + 1 + (i % 5)) % AVATAR_COLORS.length, pat: i % 8 };
}

export function testPlayers(n: number, teams = false): ArenaPlayer[] {
    return Array.from({ length: n }, (_, i) => {
        const av = testAv(i);
        const p: ArenaPlayer = { id: `p${i}`, name: "", color: AVATAR_COLORS[av.bg]!, av };
        if (teams) p.team = i % 2;
        return p;
    });
}

export function testPlayer(id: string, i = 0, team?: number): ArenaPlayer {
    const av = testAv(i);
    return { id, name: "", color: AVATAR_COLORS[av.bg]!, av, ...(team === undefined ? {} : { team }) };
}

/** Run fn with a minimal `document` so avatarFill builds (stub) patterns. */
export function withFakeDom(fn: () => void) {
    const g = globalThis as any;
    const had = "document" in g;
    const old = g.document;
    g.document = {
        createElement: () => ({ width: 0, height: 0, getContext: () => stubCtx() }),
    };
    try {
        fn();
    } finally {
        if (had) g.document = old;
        else delete g.document;
    }
}

/** A stub context whose createPattern returns an object with setTransform, counting calls. */
export function patternCtx(): { ctx: CanvasRenderingContext2D; patterns: () => number } {
    const base = stubCtx() as any;
    let n = 0;
    const ctx = new Proxy(base, {
        get(t, prop) {
            if (prop === "createPattern") {
                return () => {
                    n++;
                    return { setTransform() {} };
                };
            }
            return t[prop];
        },
        set(t, prop, v) {
            t[prop] = v;
            return true;
        },
    }) as CanvasRenderingContext2D;
    return { ctx, patterns: () => n };
}

/**
 * Render a view every way it is shown: me null / set, tile on / off, with the plain
 * stub (no DOM: flat colors) and with a fake DOM (pattern fills).
 */
export function renderAllWays(game: { render(ctx: CanvasRenderingContext2D, v: any, o: any): void }, view: unknown, me: string | null, t = 1234) {
    const plain = stubCtx();
    for (const m of [null, me]) for (const tile of [false, true]) game.render(plain, view, { t, me: m, tile });
    withFakeDom(() => {
        const { ctx } = patternCtx();
        for (const m of [null, me]) for (const tile of [false, true]) game.render(ctx, view, { t, me: m, tile });
    });
}
