// Background music for "flap": an original, breezy chiptune in F major at 150 BPM.
// Lead melody over a bouncy two-octave bass, a quick 16th-note arpeggio, and light drums.
// 16 bars, about 25.6 s per loop. Notation: see shared/music.ts.
import type { Track } from "../../music";

const up = (n: string) => n.replace(/\d$/, (d) => String(Number(d) + 1));

const lead = [
    // A
    "A4:2 C5 F5:4 E5:2 F5 G5:4 |",
    "E5:2 D5 C5:4 G4:8 |",
    "F5:2 E5 D5:4 A4:2 D5 F5:4 |",
    "D5:4 C5:2 Bb4 C5:8 |",
    // A'
    "A4:2 C5 F5:4 A5:2 G5 F5:4 |",
    "G5:2 E5 C5:4 E5:2 G5 C6:4 |",
    "Bb5:3 A5:1 G5:2 F5 D5:4 F5:4 |",
    "E5:2 F5 G5:4 r:8 |",
    // B
    "D5:2 F5 A5:4 G5:2 F5 E5:4 |",
    "F5:2 D5 Bb4:4 D5:2 F5 Bb5:4 |",
    "A5:2 G5 F5:4 C5:2 F5 A5:4 |",
    "G5:6 F5:2 E5:4 C5:4 |",
    // ending
    "Bb4:2 D5 G5:4 F5:2 E5 D5:4 |",
    "C5:2 E5 G5:4 Bb5:4 A5:2 G5 |",
    "F5:4 C5:2 A4 F4:4 A4:2 C5 |",
    "F5:8 r:8 |",
].join(" ");

// One chord per bar: [bass root, three arpeggio notes].
const CHORDS: [string, string, string, string][] = [
    ["F2", "F4", "A4", "C5"], ["C2", "E4", "G4", "C5"], ["D2", "D4", "F4", "A4"], ["Bb1", "D4", "F4", "Bb4"],
    ["F2", "F4", "A4", "C5"], ["C2", "E4", "G4", "C5"], ["Bb1", "D4", "F4", "Bb4"], ["C2", "E4", "G4", "C5"],
    ["D2", "D4", "F4", "A4"], ["Bb1", "D4", "F4", "Bb4"], ["F2", "F4", "A4", "C5"], ["C2", "E4", "G4", "C5"],
    ["G2", "D4", "G4", "Bb4"], ["C2", "E4", "G4", "C5"], ["F2", "F4", "A4", "C5"], ["F2", "F4", "A4", "C5"],
];

const bass = CHORDS.map(([r]) => `${r}:2 r ${up(r)} r ${r} ${r} ${up(r)} r |`).join(" ");
const arp = CHORDS.map(([, a, b, c]) => `[${a}:1 ${b} ${c} ${b}]x4 |`).join(" ");
const beat = "k:2 h s h k k s h |";
const fill = "k:2 h s h k s:1 s s:2 s:1 s |";

export const track: Track = {
    bpm: 150,
    ch: [
        { wave: "pulse", duty: 0.25, gate: 0.85, seq: lead },
        { wave: "pulse", duty: 0.125, vol: 0.04, gate: 0.6, env: "pluck", seq: arp },
        { wave: "tri", vol: 0.16, gate: 0.7, seq: bass },
        { wave: "noise", vol: 0.1, seq: `[${beat}]x3 ${fill}` },
    ],
};
