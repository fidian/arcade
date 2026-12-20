// Keeps the latest arena view from the server's "arena" messages: whole views, or changes
// from the previous view for games with diff/patch (see ArenaGame in shared/types.ts).
import type { ServerMsg } from "../shared/protocol";
import type { ArenaGame, Fx, Game } from "../shared/types";

type ArenaMsg = Extract<ServerMsg, { t: "arena" }>;

export class ArenaSync {
    /** Latest view (without staticData), or null before the first one. */
    view: any = null;
    /** Rarely-changing data the server sends separately. */
    staticData: unknown = undefined;
    /** Number of the latest view, for games that send changes. */
    private k: number | undefined;

    reset() {
        this.view = null;
        this.staticData = undefined;
        this.k = undefined;
    }

    /** Apply one message. Returns its sounds, and whether the view changed. */
    apply(msg: ArenaMsg, game: Game | undefined): { fx: Fx[]; changed: boolean } {
        if (msg.s !== undefined) this.staticData = msg.s;
        if (msg.v !== undefined) {
            const { fx, ...view } = msg.v as { fx?: Fx[] };
            this.view = view;
            this.k = msg.k;
            return { fx: fx ?? [], changed: true };
        }
        const fx = (msg.fx as Fx[] | undefined) ?? [];
        const g = game?.kind === "arena" ? (game as ArenaGame) : undefined;
        // Changes only apply to the view right before them; otherwise wait for the next whole view.
        if (msg.d === undefined || !g?.patch || this.view === null || this.k === undefined || msg.k !== this.k + 1) {
            return { fx, changed: false };
        }
        try {
            this.view = g.patch(this.view, msg.d);
            this.k = msg.k;
            return { fx, changed: true };
        } catch (err) {
            console.error("arena patch failed; waiting for a whole view", err);
            this.k = undefined;
            return { fx, changed: false };
        }
    }
}
