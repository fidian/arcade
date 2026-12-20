// Kart racer theme: a bright, driving chiptune in E minor at 150 BPM. Original melody.
// Lead on a pulse, a fast chord arpeggio, an octave-jumping triangle bass and a rock beat.
import type { Track } from "../../music";

const up = (n: string) => n.replace(/\d$/, (d) => String(Number(d) + 1));

const leadA = [
    "E5:2 G5 B5:4 A5:2 G5 F#5:4 |",
    "E5:2 G5 C6:4 B5:2 A5 G5:4 |",
    "D5:2 G5 B5:4 D6:2 B5 G5:4 |",
    "F#5:4 A5:4 D6:6 r:2 |",
    "E5:2 G5 B5:4 A5:2 G5 E6:4 |",
    "E6:2 D6 C6:4 B5:2 A5 G5:4 |",
    "A5:2 C6 E6:4 D6:2 C6 A5:4 |",
    "B5:4 D#6:4 F#6:6 r:2 |",
].join(" ");

const leadB = [
    "G5:2 G5 E5 G5 C6:4 B5:2 A5 |",
    "A5:2 A5 F#5 A5 D6:4 C6:2 B5 |",
    "B5:6 G5:2 E5:4 G5:4 |",
    "B5:2 C6 B5 A5 G5:4 F#5:4 |",
    "E5:2 G5 C6 E6 D6:4 C6:4 |",
    "D6:2 C6 B5 A5 F#5:4 A5:4 |",
    "B5:8 A5:4 F#5:4 |",
    "D#5:4 F#5:4 B5:8 |",
].join(" ");

// Chords, one per bar: root for the bass and three tones for the arpeggio.
const chords: [string, string, string, string][] = [
    ["E2", "E4", "G4", "B4"],
    ["C2", "E4", "G4", "C5"],
    ["G2", "D4", "G4", "B4"],
    ["D2", "D4", "F#4", "A4"],
    ["E2", "E4", "G4", "B4"],
    ["C2", "E4", "G4", "C5"],
    ["A2", "E4", "A4", "C5"],
    ["B1", "D#4", "F#4", "B4"],
    ["C2", "E4", "G4", "C5"],
    ["D2", "D4", "F#4", "A4"],
    ["E2", "E4", "G4", "B4"],
    ["E2", "E4", "G4", "B4"],
    ["C2", "E4", "G4", "C5"],
    ["D2", "D4", "F#4", "A4"],
    ["B1", "D#4", "F#4", "B4"],
    ["B1", "D#4", "F#4", "B4"],
];

const bass = chords.map(([r]) => `[${r}:2 ${up(r)}]x4 |`).join(" ");
const arp = chords.map(([, a, b, c]) => `[${a}:1 ${b} ${c} ${b}]x4 |`).join(" ");
const beat = "k:2 h s h k k s h |";
const fill = "k:2 h s h k:1 k s s s s s s |";

export const track: Track = {
    bpm: 150,
    ch: [
        { wave: "pulse", duty: 0.25, vol: 0.07, gate: 0.85, seq: `${leadA} ${leadB}` },
        { wave: "pulse", duty: 0.125, vol: 0.035, gate: 0.6, env: "pluck", seq: arp },
        { wave: "tri", vol: 0.17, gate: 0.7, seq: bass },
        { wave: "noise", vol: 0.11, seq: `[${beat}]x7 ${fill}` },
    ],
};
