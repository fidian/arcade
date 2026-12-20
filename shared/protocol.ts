import type { Avatar } from "./avatar";
import type { Input } from "./types";

export type Phase = "lobby" | "demo" | "countdown" | "playing" | "results";

export interface PlayerInfo {
    id: string;
    av: Avatar;
    /** Background color of the badge; the player's color in arena games. */
    color: string;
    /** Total points across all rounds. */
    total: number;
    /** Raw score in the current/last round. */
    score: number;
    connected: boolean;
    /** Playing in the current round. */
    inRound: boolean;
    /** Eliminated / game over in the current round. */
    out: boolean;
    team?: number;
}

export interface PhaseInfo {
    phase: Phase;
    gameId: string | null;
    seed: number;
    round: number;
    /** Server time (ms) when the countdown hits GO. */
    startAt: number;
    /** Server time (ms) when the round is forced to end. */
    endsAt: number;
    /** Players taking part in the scored round. */
    participants: string[];
    /** Host closed the group to new players. */
    locked: boolean;
}

export interface ResultRow {
    id: string;
    av: Avatar;
    color: string;
    score: number;
    points: number;
    total: number;
    place: number;
}

export interface JoinInfo {
    /** Group code players type in, e.g. "KQMX". */
    code: string;
    /** Full join link (with the code) shown as text and QR. */
    url: string;
    qrSvg: string;
    /** LAN addresses the host may switch between. Only offered to a host on the server machine itself. */
    addresses: string[];
}

export type HostCmd =
    | { cmd: "select"; game: string }
    | { cmd: "demo" }
    | { cmd: "countdown" }
    | { cmd: "end" }
    | { cmd: "lobby" }
    | { cmd: "kick"; id: string }
    | { cmd: "team"; id: string; team: number }
    | { cmd: "reset" }
    | { cmd: "address"; host: string }
    | { cmd: "lock"; on: boolean }
    | { cmd: "close" };

export type ClientMsg =
    | { t: "host"; cmd: "open"; code?: string; key?: string }
    | { t: "hello"; token?: string; av: Avatar }
    | { t: "ping"; c: number }
    | { t: "in"; e: Input }
    | { t: "solo"; score: number; over: boolean; v?: unknown }
    | ({ t: "host" } & HostCmd);

export type ServerMsg =
    /** build: changes on every server restart (deploy); a page from an older build reloads itself. */
    | { t: "welcome"; id: string; token: string; host: boolean; now: number; build?: string }
    | { t: "pong"; c: number; now: number }
    | { t: "hosting"; code: string; key: string }
    | { t: "needAvatar"; taken: string[] }
    | { t: "taken"; taken: string[] }
    | { t: "noRoom" }
    | ({ t: "phase" } & PhaseInfo)
    | { t: "roster"; players: PlayerInfo[] }
    | ({ t: "join" } & JoinInfo)
    /**
     * Arena view for tick k: whole (v) or as changes (d) from view k-1, for games with
     * diff/patch. Sounds ride inside v (v.fx) or, with d, as fx.
     */
    | { t: "arena"; v?: unknown; d?: unknown; k?: number; s?: unknown; fx?: unknown[] }
    | { t: "tile"; id: string; v: unknown }
    | { t: "results"; rows: ResultRow[] }
    | { t: "kicked" }
    | { t: "error"; msg: string };

/** Placement points: last place gets 1, each place above +1, plus a podium bonus. */
export function placementPoints(scores: { id: string; score: number }[]): Map<string, { place: number; points: number }> {
    const sorted = [...scores].sort((a, b) => b.score - a.score);
    const n = sorted.length;
    const bonus = [5, 3, 1];
    const out = new Map<string, { place: number; points: number }>();
    let place = 0;
    for (let i = 0; i < n; i++) {
        // Ties share the better place.
        if (i === 0 || sorted[i]!.score !== sorted[i - 1]!.score) place = i;
        const points = n - place + (bonus[place] ?? 0);
        out.set(sorted[i]!.id, { place: place + 1, points });
    }
    return out;
}

/** Group codes avoid letters that look alike (I/1, O/0). */
export const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
export const CODE_LENGTH = 4;

export function normalizeCode(s: string): string {
    return String(s ?? "")
        .toUpperCase()
        .replace(/[^A-Z]/g, "")
        .slice(0, CODE_LENGTH);
}
