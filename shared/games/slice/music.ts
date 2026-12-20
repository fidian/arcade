// Background track for "slice": a bright, bouncy picnic tune in G major (original).
// Lead melody, a 16th-note chord sparkle, a hopping triangle bass and a light kit.
import type { Track } from "../../music";

const A =
    "G4:2 B4 D5 G5:4 E5:2 D5:4 | C5:2 E5 G5 E5 D5:4 B4:4 | A4:2 C5 E5 A5:3 G5:1 E5:2 D5:4 | D5:2 F#5 A5 F#5 G5:8 |";
const B =
    "B5:2 A5 G5 E5 D5:3 E5:1 G5:4 | E5:2 D5 B4 G4 A4:4 r:4 | C5:2 D5 E5 G5 A5:3 G5:1 E5:2 C5:2 | D5:3 D5:1 E5:2 F#5:2 G5:8 |";

// Bass: root, fifth, octave, fifth in 8ths.
const hop = (r: string, f: string, o: string) => `${r}:2 ${f} ${o} ${f} ${r} ${f} ${o} ${f} |`;
const bass = [
    hop("G2", "D3", "G3"),
    hop("C3", "G3", "C4"),
    hop("A2", "E3", "A3"),
    hop("D3", "A3", "D4"),
    hop("E2", "B2", "E3"),
    hop("A2", "E3", "A3"),
    hop("C3", "G3", "C4"),
    hop("D3", "A3", "D4"),
].join(" ");

// Sparkle: chord tones in 16ths, one chord a bar.
const arp = (a: string, b: string, c: string) => `[${a}:1 ${b} ${c} ${b}]x4 |`;
const sparkle = [
    arp("G4", "B4", "D5"),
    arp("G4", "C5", "E5"),
    arp("A4", "C5", "E5"),
    arp("F#4", "A4", "D5"),
    arp("G4", "B4", "E5"),
    arp("A4", "C5", "E5"),
    arp("G4", "C5", "E5"),
    arp("F#4", "A4", "D5"),
].join(" ");

const beat = "k:2 h s h k k s h |";
const fill = "k:2 h s h k:1 k s s s:2 s |";

export const track: Track = {
    bpm: 132,
    ch: [
        { wave: "pulse", duty: 0.25, vol: 0.07, gate: 0.8, seq: `${A} ${B} ${A} ${B}` },
        { wave: "pulse", duty: 0.125, vol: 0.035, gate: 0.5, env: "pluck", seq: sparkle },
        { wave: "tri", vol: 0.16, gate: 0.7, seq: bass },
        { wave: "noise", vol: 0.1, seq: `[${beat}]x3 ${fill}` },
    ],
};
