// Fleet: a driving minor-key space march. E minor, 120 bpm, 16 bars (32 s).
// Original melody over a pulsing octave bass, an 8th-note arpeggio and a march beat.
import type { Track } from "../../music";

const lead1 =
    "E4:4 G4:2 B4:2 A4:4 G4:4 | F#4:2 G4:2 F#4:2 E4:2 B3:8 | C5:4 B4:2 A4:2 G4:4 E4:4 | D4:2 F#4:2 A4:2 D5:2 C5:4 A4:4 |" +
    " B4:4 E5:2 D5:2 B4:4 G4:4 | A4:2 B4:2 A4:2 G4:2 F#4:4 E4:4 |";
const leadA = `${lead1} A4:4 C5:2 E5:2 D5:4 C5:4 | B4:2 A4:2 G4:2 F#4:2 D#4:8 |`;
const leadB = `${lead1} A4:2 C5:2 E5:2 A5:2 G5:4 F#5:4 | E5:4 B4:4 E4:8 |`;

const chords: [string, string, string][] = [
    ["E4", "G4", "B4"],
    ["E4", "G4", "B4"],
    ["C4", "E4", "G4"],
    ["D4", "F#4", "A4"],
    ["E4", "G4", "B4"],
    ["E4", "G4", "B4"],
    ["A3", "C4", "E4"],
    ["B3", "D#4", "F#4"],
];
const arp = chords.map(([a, b, c]) => `${a}:2 ${b} ${c} ${b} ${a} ${b} ${c} ${b} |`).join(" ");

const roots: [string, string][] = [
    ["E2", "B2"],
    ["E2", "B2"],
    ["C2", "G2"],
    ["D2", "A2"],
    ["E2", "B2"],
    ["E2", "B2"],
    ["A1", "E2"],
    ["B1", "F#2"],
];
const bass = roots.map(([r, f]) => `${r}:2 r ${up(r)} r ${r} r ${f} ${up(r)} |`).join(" ");

function up(n: string) {
    return n.slice(0, -1) + (Number(n.slice(-1)) + 1);
}

const beat = "k:2 h s h k k s h |";
const fill = "k:2 h s h k s:1 s s:2 s |";

export const track: Track = {
    bpm: 120,
    ch: [
        { wave: "pulse", duty: 0.25, vol: 0.07, gate: 0.85, seq: `${leadA} ${leadB}` },
        { wave: "pulse", duty: 0.125, vol: 0.04, gate: 0.5, env: "pluck", seq: arp },
        { wave: "tri", vol: 0.16, gate: 0.8, seq: bass },
        { wave: "noise", vol: 0.1, seq: `[${beat}]x7 ${fill}` },
    ],
};
