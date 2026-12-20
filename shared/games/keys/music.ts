// Quiet backing for "keys": bass, offbeat chord stabs and light drums at the tempo of the
// first song (Ode to Joy, Beethoven 1824, public domain; 120 bpm). The melody itself is
// played by the players' hits. Chords follow that song's 16 bars; arrangement is our own.
import type { Track } from "../../music";

/** Chord per bar (or two per bar as "X/Y"), over the 16 bars of the first song. */
const CHORDS = "C G C G C G C G/C G C G C/G C G C G/C".split(" ");
const BASS: Record<string, [string, string]> = { C: ["C3", "G2"], G: ["G2", "D3"] };
const STAB: Record<string, [string, string]> = { C: ["E4", "G4"], G: ["D4", "B3"] };

function bar(spec: string, fn: (c: string) => string): string {
    const [a = "C", b = a] = spec.split("/");
    return `${fn(a)} ${fn(b)} |`;
}

const bass = CHORDS.map((c) => bar(c, (x) => `${BASS[x]![0]}:4 ${BASS[x]![1]}:4`)).join(" ");
const stabs = CHORDS.map((c) => bar(c, (x) => `r:2 ${STAB[x]![0]}:2 r:2 ${STAB[x]![1]}:2`)).join(" ");
const beat = "k:2 h h h s h h h | k:2 h k h s h h o |";

export const track: Track = {
    bpm: 120,
    ch: [
        { wave: "tri", vol: 0.12, gate: 0.8, seq: bass },
        { wave: "pulse", duty: 0.25, vol: 0.035, gate: 0.5, env: "pluck", seq: stabs },
        { wave: "noise", vol: 0.06, seq: beat },
    ],
};
