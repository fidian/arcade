// Blast arena: original bouncy chiptune in G major, 16 bars at 140 bpm (~27 s loop).
// Arpeggio-driven lead, offbeat chord blips, octave-hopping triangle bass, busy drums.
import type { Track } from "../../music";

const up = (n: string) => n.replace(/\d$/, (d) => String(Number(d) + 1));

/** One bar per chord: two half-bar figures. */
const bars = (list: string, fn: (a: string, b: string) => string) =>
    list
        .trim()
        .split(/\s+/)
        .map((e) => {
            const [a = "", b = a] = e.split("/");
            return `${fn(a, b)} ${fn(a, b)} |`;
        })
        .join(" ");

const octave = (r: string) => `${r}:2 ${up(r)} ${r} ${up(r)}`;
const blip = (a: string, b: string) => `r:2 ${a}:1 r ${a} ${b} r:2`;

const lead =
    "G4:2 B4 D5 B4 G5:4 D5:4 | E5:2 D5 B4 G4 A4:4 r:4 | C5:2 E5 G5 E5 C5:3 D5:1 E5:4 | F#5:2 E5 D5 C5 B4:2 A4 F#4:4 |" +
    "G4:2 B4 D5 G5 B5:4 A5:2 G5 | E5:3 G5:1 B5:2 G5 E5:4 r:4 | A4:2 C5 E5 A5 G5:2 E5 C5:4 | D5:2 F#5 A5 F#5 D5:4 r:2 D5:2 |" +
    "E5:2 r:1 E5:1 G5:2 E5 C5:4 G4:4 | F#5:2 r:1 F#5:1 A5:2 F#5 D5:4 A4:4 | B4:2 D5 F#5 B5 A5:2 F#5 D5:4 | G5:2 F#5 E5 D5 E5:8 |" +
    "C5:2 E5 A5 E5 C6:4 B5:2 A5 | D6:2 C6 B5 A5 F#5:4 D5:4 | G5:2 r:1 G5:1 B5:2 D6 B5:2 G5 D5 B4 | G5:4 D5:2 B4 G4:4 r:4 |";

// Chords, one per bar.
const chords = "G G C D G Em Am D C D Bm Em Am D G G".split(" ");
const tones: Record<string, string> = {
    G: "B3/D4",
    C: "C4/E4",
    D: "A3/F#4",
    Em: "B3/E4",
    Am: "A3/C4",
    Bm: "B3/F#4",
};
const roots: Record<string, string> = { G: "G2", C: "C2", D: "D2", Em: "E2", Am: "A2", Bm: "B1" };

export const track: Track = {
    bpm: 140,
    ch: [
        { wave: "pulse", duty: 0.25, gate: 0.75, seq: lead },
        { wave: "pulse", duty: 0.5, vol: 0.045, gate: 0.6, seq: bars(chords.map((c) => tones[c]).join(" "), blip) },
        { wave: "tri", seq: bars(chords.map((c) => roots[c]).join(" "), (r) => octave(r)) },
        { wave: "noise", seq: "k:2 h s:1 h h:2 k:2 k:1 h s:2 h | k:2 h s:1 h h:2 k:2 k:1 s s:1 s s:2 |" },
    ],
};
