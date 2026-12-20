// Boss-raid theme: an original driving minor-key battle tune. D minor, i-VI-VII-V
// (Dm Bb C A), 150 BPM, 16 bars (25.6 s): galloping bass, a 16th-note arpeggio and a
// heroic lead over a pounding beat.
import type { Track } from "../../music";

const up = (n: string) => n.replace(/\d$/, (d) => String(Number(d) + 1));

// One bar of driving 8th-note bass on root r with octave jumps.
const drive = (r: string) => `${r}:2 ${r} ${up(r)} ${r} ${r} ${up(r)} ${r} ${up(r)} |`;
const bassLine = ["D2", "Bb1", "C2", "A1"].map(drive).join(" ");

// One bar of 16th arpeggio over a chord.
const arpBar = (a: string, b: string, c: string) => `[${a}:1 ${b} ${c} ${b}]x4 |`;
const arps = [
    ["D4", "F4", "A4"],
    ["Bb3", "D4", "F4"],
    ["C4", "E4", "G4"],
    ["A3", "C#4", "E4"],
]
    .map(([a, b, c]) => arpBar(a!, b!, c!))
    .join(" ");

const leadA =
    "D5:2 r:1 D5 A4:2 D5 F5:4 E5:2 D5 | C5:2 r:1 C5 Bb4:2 C5 D5:4 F5 | E5:2 r:1 E5 C5:2 E5 G5:4 F5:2 E5 | A5:6 G5:2 F5 E5 C#5:4 |";
const leadB =
    "A5:3 G5:1 F5:2 E5 D5:4 A4 | Bb4:2 D5 F5 Bb5 A5:4 F5 | G5:3 F5:1 E5:2 C5 G5:4 E5 | A5:2 C#6 E6:4 D6:2 C#6 A5:4 |";
const leadB2 =
    "A5:3 G5:1 F5:2 E5 D5:4 A4 | Bb4:2 D5 F5 Bb5 A5:4 F5 | G5:3 F5:1 E5:2 C5 G5:4 E5 | A5:2 C#6 E6 C#6 D6:8 |";

const beat = "k:2 h s h k k s h |";
const fill = "k:2 h s h k s:1 s s:2 s:1 s |";

export const track: Track = {
    bpm: 150,
    ch: [
        { wave: "pulse", duty: 0.25, gate: 0.85, seq: `${leadA} ${leadB} ${leadA} ${leadB2}` },
        { wave: "pulse", duty: 0.125, vol: 0.045, gate: 0.6, env: "pluck", seq: arps },
        { wave: "bass", vol: 0.13, gate: 0.7, seq: bassLine },
        { wave: "noise", vol: 0.12, seq: `${beat} ${beat} ${beat} ${fill}` },
    ],
};
