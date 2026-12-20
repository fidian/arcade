// Desert run: an original chiptune in D "desert" mode (D Eb F# G A Bb C), a galloping
// triangle bass, a quiet open-fifth drone and a hand-drum style noise groove. 150 BPM, 16 bars.
import type { Track } from "../../music";

const up = (n: string) => n.replace(/\d$/, (d) => String(Number(d) + 1));

const lead = [
    // A
    "D5:2 Eb5 F#5 G5 A5:4 G5:2 F#5 |",
    "Eb5:2 F#5 Eb5 D5 C5:4 D5:4 |",
    "A4:2 Bb4 C5 D5 Eb5:4 D5:2 C5 |",
    "Bb4:2 A4 Bb4 C5 D5:8 |",
    // B
    "G5:3 F#5:1 G5:2 A5 Bb5:4 A5:2 G5 |",
    "F#5:3 Eb5:1 F#5:2 G5 A5:8 |",
    "Bb5:2 A5 G5 F#5 Eb5 F#5 G5 Eb5 |",
    "D5:4 r:4 D5:2 Eb5 F#5 r |",
    // A'
    "D6:2 C6 Bb5 A5 G5:4 A5:2 Bb5 |",
    "A5:2 G5 F#5 Eb5 D5:8 |",
    "Eb5:2 D5 C5 Bb4 A4:4 Bb4:2 C5 |",
    "D5:12 r:4 |",
    // C: a winding run down to the tonic
    "A4:1 Bb4 A4 G4 F#4:4 G4:2 A4 Bb4:4 |",
    "C5:1 D5 C5 Bb4 A4:4 Bb4:2 C5 D5:4 |",
    "Eb5:2 D5 C5 Bb4 A4 G4 F#4 Eb4 |",
    "D4:4 F#4 A4 D5 |",
].join(" ");

const gallop = (r: string) => `${r}:3 ${r}:1 ${up(r)}:2 ${r}:2 ${r}:3 ${r}:1 ${up(r)}:2 ${r}:2 |`;
const bass = ["D2", "D2", "C2", "D2", "G2", "D2", "Eb2", "D2", "G2", "D2", "C2", "D2", "G2", "C2", "Eb2", "D2"].map(gallop).join(" ");

const drone = "[D4:8 A3:8 |]x16";
const drum = "k:2 h:1 h t:2 k:2 s:3 h:1 t:2 s:2 |";
const fill = "k:2 h:1 h t:2 k:2 s:1 s s t:1 t m s:2 |";

export const track: Track = {
    bpm: 150,
    ch: [
        { wave: "pulse", duty: 0.25, vol: 0.07, gate: 0.85, seq: lead },
        { wave: "pulse", duty: 0.125, vol: 0.035, env: "pad", gate: 1, seq: drone },
        { wave: "tri", vol: 0.18, gate: 0.7, seq: bass },
        { wave: "noise", vol: 0.11, seq: `[${drum}]x7 ${fill}` },
    ],
};
