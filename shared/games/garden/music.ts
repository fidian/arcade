// Garden: a bouncy, cheerful "backyard march" in F major. Plucky lead, a soft offbeat
// pad, an oom-pah triangle bass and a light shuffle on the hats. 16 bars at 120 BPM = 32 s.
import type { Track } from "../../music";

const A =
    "F5:2 A5 C6:4 A5:2 F5 G5 A5 | Bb5:4 G5 E5 C5 | E5:2 G5 C6:4 Bb5:2 G5 E5 G5 | A5:4 F5 C5 r |" +
    "D5:2 F5 Bb5:4 A5:2 G5 F5 D5 | C5:2 E5 G5:4 F5:2 E5 D5 E5 | F5:2 A5 C6 D6 C6 A5 F5 G5 | F5:8 r:8 |";
const B =
    "A5:3 Bb5:1 C6:4 A5:2 F5 r:4 | Bb5:3 A5:1 G5:4 E5:2 C5 r:4 | A5:3 Bb5:1 C6:4 D6:2 C6 Bb5 A5 | G5:8 C5 |" +
    "D5:2 E5 F5 G5 A5:4 F5 | Bb5:2 A5 G5 F5 E5:4 C5 | F5:2 G5 A5 Bb5 C6 A5 G5 E5 | F5:12 r:4 |";

// Oom-pah: root on the beat, fifth on the "pah".
const oom = (r: string, f: string) => `${r}:4 ${f} ${r} ${f} |`;
const BASS =
    [
        ["F2", "C3"], ["C2", "G2"], ["C2", "G2"], ["F2", "C3"],
        ["Bb1", "F2"], ["C2", "G2"], ["F2", "C3"], ["F2", "C3"],
        ["F2", "C3"], ["C2", "G2"], ["F2", "C3"], ["C2", "G2"],
        ["Bb1", "F2"], ["C2", "G2"], ["F2", "C3"], ["F2", "C3"],
    ]
        .map(([r, f]) => oom(r!, f!))
        .join(" ");

// Offbeat chord dabs, two notes per bar.
const dab = (a: string, b: string) => `r:2 ${a}:2 r:2 ${b}:2 r:2 ${a}:2 r:2 ${b}:2 |`;
const PAD = [
    ["A4", "C5"], ["G4", "Bb4"], ["G4", "C5"], ["A4", "C5"],
    ["Bb4", "D5"], ["G4", "C5"], ["A4", "C5"], ["A4", "F4"],
    ["A4", "C5"], ["G4", "Bb4"], ["A4", "C5"], ["G4", "E4"],
    ["Bb4", "D5"], ["G4", "C5"], ["A4", "C5"], ["A4", "F4"],
]
    .map(([a, b]) => dab(a!, b!))
    .join(" ");

const BEAT = "k:2 h:1 h s:2 h:1 h k:2 k:1 h s:2 h:1 h |";

export const track: Track = {
    bpm: 120,
    ch: [
        { wave: "pulse", duty: 0.25, vol: 0.07, env: "pluck", gate: 0.85, seq: A + B },
        { wave: "pulse", duty: 0.5, vol: 0.035, gate: 0.6, seq: PAD },
        { wave: "tri", vol: 0.16, gate: 0.7, seq: BASS },
        { wave: "noise", vol: 0.09, seq: `[${BEAT}]x4` },
    ],
};
