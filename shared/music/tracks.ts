// Background music, one track per game id. Notation: see shared/music.ts.
//
// Every track is an ORIGINAL composition written for this arcade, in the general style of
// its game's genre (tempo, chip voices, mood), except:
//   - blocks: melody of "Korobeiniki", a Russian folk song (1861 poem by Nikolay Nekrasov,
//     traditional tune), which is public domain. The bass, harmony and drums here are our own
//     folk-style (oom-pah polka) arrangement.
//
// To add a track: add an entry keyed by the game's id with a bpm and up to four channels
// (usually two pulse, one triangle bass, one noise drums). Keep it 15-40 s long, keep the
// default volumes, and run `bun test test/music.test.ts`, which checks bar lengths.
//
// The small helpers below turn a list of chord roots / tones into accompaniment patterns.
// Each helper makes HALF a bar (8 steps) and `halves` adds the bar lines.
import type { Track } from "../music";
import { track as blastTrack } from "../games/blast/music";
import { track as desertTrack } from "../games/desert/music";
import { track as flapTrack } from "../games/flap/music";
import { track as fleetTrack } from "../games/fleet/music";
import { track as gardenTrack } from "../games/garden/music";
import { track as keysTrack } from "../games/keys/music";
import { track as racerTrack } from "../games/racer/music";
import { track as raidTrack } from "../games/raid/music";
import { track as sliceTrack } from "../games/slice/music";

/** Same note one octave up: "A2" -> "A3". */
const up = (n: string) => n.replace(/\d$/, (d) => String(Number(d) + 1));

/** Run fn on each half-bar entry ("A2" or "C4/E4"), adding a bar line after every two. */
function halves(list: string, fn: (a: string, b: string) => string): string {
    return list
        .trim()
        .split(/\s+/)
        .map((e, i) => {
            const [a = "", b = a] = e.split("/");
            return fn(a, b) + (i % 2 ? " |" : "");
        })
        .join(" ");
}

// Bass (triangle) half-bar figures.
const drive = (r: string) => `${r}:2 ${r} ${r} ${r}`;
const octave = (r: string) => `${r}:2 ${up(r)} ${r} ${up(r)}`;
const oompah = (r: string, f: string) => `${r}:2 r ${f} r`;
const gallop = (r: string) => `${r}:1 r ${r} ${r} ${r} r ${r} ${r}`;
const offbeat = (r: string) => `r:2 ${r} r ${r}`;
// Comping (pulse) half-bar figures.
const stab = (a: string, b: string) => `r:2 ${a} r ${b}`;
const alt = (a: string, b: string) => `${a}:2 ${b} ${a} ${b}`;
const blip = (a: string, b: string) => `r:2 ${a}:1 r ${a} ${b} r:2`;
const pad = (a: string) => `${a}:8`;

export const tracks: Record<string, Track> = {
    // Falling blocks: public-domain folk melody (see top), our own polka arrangement.
    blocks: ((): Track => {
        const tune =
            "E5:4 B4:2 C5 D5:4 C5:2 B4 | A4:4 A4:2 C5 E5:4 D5:2 C5 | B4:6 C5:2 D5:4 E5 | C5 A4 A4 r |" +
            "r:2 D5:4 F5:2 A5:4 G5:2 F5 | E5:6 C5:2 E5:4 D5:2 C5 | B4:4 B4:2 C5 D5:4 E5 | C5 A4 A4 r |";
        const chords = "Am Am Am Am E E Am Am Dm Dm C C E E Am Am";
        const tones: Record<string, string> = { Am: "C4/E4", E: "G#3/B3", Dm: "D4/F4", C: "C4/E4" };
        const roots: Record<string, string> = { Am: "A2/E3", E: "E2/B2", Dm: "D3/A2", C: "C3/G2" };
        const map = (t: Record<string, string>) => chords.split(" ").map((c) => t[c]).join(" ");
        return {
            bpm: 150,
            ch: [
                { wave: "pulse", duty: 0.25, seq: `${tune} ${tune}` },
                {
                    wave: "pulse",
                    duty: 0.5,
                    vol: 0.045,
                    seq:
                        halves(map(tones), stab) +
                        " E4:16 | C4:8 E4 | D4 G#4 | E4:16 | F4:16 | E4:8 G4 | G#4 B4 | A4:12 r:4 |",
                },
                { wave: "tri", seq: halves(map(roots), oompah) },
                { wave: "noise", seq: "k:2 h s h k h s h | k:2 h s h k s:1 s s:2 s |" },
            ],
        };
    })(),

    // Maze chase: original bouncy staccato chase tune in C.
    maze: {
        bpm: 140,
        ch: [
            {
                wave: "pulse",
                duty: 0.125,
                gate: 0.55,
                seq:
                    "C5:2 E5 G5 E5 C6 G5 E5 G5 | A5:2 r A5:1 G#5 A5:2 E5 C5 E5 A4 | F5:2 A5 C6 A5 F5 E5:1 F5 G5:2 A5 |" +
                    "G5:3 F5:1 E5:2 D5 B4 D5 G5:4 | C5:2 E5 G5 C6 B5:1 C6 B5:2 G5 E5 | A5:2 C6 E6 C6 A5 G5 E5:4 |" +
                    "D5:2 F5 A5 F5 G5 B5 D6 B5 | C6:4 G5:2 E5 C5:4 r |" +
                    "A5:2 r:1 A5 G5:2 F5 C5 F5 A5 C6 | B5:2 r:1 B5 A5:2 G5 D5 G5 B5 D6 | E6:2 D6 B5 G5 E5 G5 B5 G5 |" +
                    "A5:2 E5 C5 E5 A5:4 r | F5:1 G5 A5:2 C6 A5 F5:1 G5 A5:2 C6:4 | G5:1 A5 B5:2 D6 B5 G5:1 A5 B5:2 D6:4 |" +
                    "Ab5:2 C6 Eb6 C6 Bb5 D6 F6 D6 | C6:2 r G5 r C6:4 r |",
            },
            {
                wave: "pulse",
                duty: 0.25,
                vol: 0.045,
                seq: halves(
                    "E4/G4 E4/G4 C4/E4 C4/E4 F4/A4 F4/A4 D4/G4 D4/G4 E4/G4 E4/G4 C4/E4 C4/E4 D4/F4 D4/G4 E4/G4 E4/G4 " +
                        "F4/A4 F4/A4 D4/G4 D4/G4 E4/G4 E4/B4 C4/E4 C4/E4 F4/A4 F4/A4 D4/G4 D4/G4 C4/Eb4 D4/F4 E4/G4 E4/G4",
                    blip,
                ),
            },
            { wave: "tri", seq: halves("C2 C2 A1 A1 F1 F1 G1 G1 C2 C2 A1 A1 D2 G1 C2 C2 F1 F1 G1 G1 E2 E2 A1 A1 F1 F1 G1 G1 Ab1 Bb1 C2 C2", octave) },
            { wave: "noise", seq: "k:2 h s h k k s h |" },
        ],
    },

    // Lane runner: original upbeat syncopated tune in G.
    runner: {
        bpm: 150,
        ch: [
            {
                wave: "pulse",
                duty: 0.25,
                seq:
                    "B4:3 D5 G5:2 F#5 G5 A5 B5 | A5:3 F#5 D5:2 r D5 E5 F#5 | G5:3 E5 B4:2 r B4 C5 D5 | E5:3 D5 C5:2 D5:4 r |" +
                    "B4:3 D5 G5:2 B5 A5 G5 D5 | F#5:3 A5 D6:2 C6 B5 A5:4 | G5:3 F#5 E5:2 D5 E5 F#5 A5 | G5:6 r:2 D5 E5 F#5 A5 |" +
                    "E5:2 G5 C6:4 B5:2 A5 G5:4 | F#5:2 A5 D6:4 C6:2 B5 A5:4 | B5:2 G5 D5 G5 B5 D6 B5 G5 | E5:4 G5:2 B5 E6:4 D6 |" +
                    "C6:2 B5 A5 G5 E5 G5 C6:4 | D6:2 C6 B5 A5 F#5 A5 D6:4 | B5:3 A5 G5:2 D5:3 E5 G5:2 | G5:8 r:4 D5:2 F#5 |",
            },
            {
                wave: "pulse",
                duty: 0.5,
                vol: 0.04,
                gate: 0.6,
                seq: halves(
                    "B3/D4 B3/D4 A3/D4 A3/D4 B3/E4 B3/E4 C4/E4 C4/E4 B3/D4 B3/D4 A3/D4 A3/D4 B3/E4 B3/E4 C4/E4 A3/D4 " +
                        "C4/E4 C4/E4 A3/D4 A3/D4 B3/D4 B3/D4 B3/E4 B3/E4 C4/E4 C4/E4 A3/D4 A3/D4 B3/D4 B3/D4 B3/D4 B3/D4",
                    alt,
                ),
            },
            { wave: "tri", seq: halves("G2 G2 D2 D2 E2 E2 C2 C2 G2 G2 D2 D2 E2 E2 C2 D2 C2 C2 D2 D2 G2 G2 E2 E2 C2 C2 D2 D2 G2 G2 G2 G2", drive) },
            { wave: "noise", seq: "k:2 h s h k:1 k h:2 s h |" },
        ],
    },

    // Sliding tiles: original calm, slow tune over soft arpeggios in F.
    merge: {
        bpm: 92,
        ch: [
            {
                wave: "pulse",
                duty: 0.5,
                vol: 0.05,
                env: "pad",
                seq:
                    "A4:4 C5 E5:6 D5:2 | C5:4 A4 F4:8 | D5:4 F5 A5:6 G5:2 | E5:12 r:4 |" +
                    "A4:4 C5 G5:6 F5:2 | E5:4 C5 A4:8 | Bb4:4 D5 F5 A5 | G5:8 F5:4 r |",
            },
            {
                wave: "pulse",
                duty: 0.125,
                vol: 0.035,
                env: "pluck",
                seq:
                    "F3:2 A3 C4 E4 C4 A3 F3 A3 | D3:2 F3 A3 C4 A3 F3 D3 F3 | Bb2:2 D3 F3 A3 F3 D3 Bb2 D3 | C3:2 E3 G3 C4 G3 E3 C3 E3 |" +
                    "F3:2 A3 C4 E4 C4 A3 F3 A3 | A2:2 C3 E3 G3 E3 C3 A2 C3 | Bb2:2 D3 F3 A3 F3 D3 Bb2 D3 | C3:2 F3 G3 C4 G3 E3 C3 E3 |",
            },
            { wave: "tri", vol: 0.14, seq: "F2:8 C3 | D2 A2 | Bb1 F2 | C2 G2 | F2 C3 | A1 E2 | Bb1 F2 | C2 C2 |" },
            { wave: "noise", vol: 0.05, seq: "r:4 h r h | r:4 h r o |" },
        ],
    },

    // Card matching: original gentle music-box waltz in D (3/4).
    memory: {
        bpm: 108,
        bar: 12,
        ch: [
            {
                wave: "pulse",
                duty: 0.25,
                env: "pluck",
                vol: 0.06,
                seq:
                    "F#5:4 A5 D6 | D6:6 C#6:2 B5:4 | B5:4 G5 D5 | E5:8 C#5:4 | D5:4 F#5 A5 | A5:6 G5:2 F#5:4 | G5:4 E5 C#5 | D5:12 |" +
                    "B5:4 D6 B5 | A5:6 F#5:2 D5:4 | G5:4 B5 E6 | C#6:8 A5:4 | B5:4 A5 G5 | F#5:4 E5 D5 | E5:4 G5 C#5 | D5:8 r:4 |",
            },
            {
                wave: "pulse",
                duty: 0.5,
                vol: 0.03,
                env: "pluck",
                seq: [
                    ..."D4/F#4 B3/D4 B3/D4 A3/C#4 D4/F#4 A3/C#4 A3/C#4 D4/F#4".split(" "),
                    ..."B3/D4 D4/F#4 B3/E4 A3/C#4 B3/D4 A3/D4 B3/G4 D4/F#4".split(" "),
                ]
                    .map((c) => {
                        const [a, b] = c.split("/");
                        return `r:4 ${a}:2 r ${b} r |`;
                    })
                    .join(" "),
            },
            { wave: "tri", vol: 0.15, seq: "D3:4 r:8 | B2:4 r:8 | G2:4 r:8 | A2:4 r:8 | D3:4 r:8 | F#2:4 r:8 | A2:4 r:8 | D3:4 r:8 | G2:4 r:8 | D3:4 r:8 | E2:4 r:8 | A2:4 r:8 | G2:4 r:8 | F#2:4 r:8 | E2:4 A2 r | D2:4 r:8 |" },
        ],
    },

    // Missile defense: original tense ostinato in D minor.
    defense: {
        bpm: 132,
        ch: [
            {
                wave: "pulse",
                duty: 0.25,
                seq:
                    "D5:12 E5:2 F5 | E5:8 D5:4 A4 | Bb4:12 C5:2 D5 | F5:8 E5:4 D5 | G5:12 F5:2 E5 | D5:8 Bb4:4 G4 | A4:4 C#5 E5 G5 | A5:12 r:4 |" +
                    "D6:6 C6:2 A5:8 | F5:4 E5 D5 A4 | Bb5:6 A5:2 F5:8 | D5:4 F5 Bb5 A5 | G5:6 A5:2 Bb5:8 | A5:4 G5 F5 D5 | E5:4 F5 G5 C#5 | D5:8 r:4 A4 |",
            },
            {
                wave: "pulse",
                duty: 0.125,
                vol: 0.04,
                seq: "[[D4:1 F4 A4 F4]x4 | [D4:1 F4 A4 F4]x4 | [D4:1 F4 Bb4 F4]x4 | [D4:1 F4 Bb4 F4]x4 | [D4:1 G4 Bb4 G4]x4 | [D4:1 G4 Bb4 G4]x4 | [C#4:1 E4 A4 E4]x4 | [C#4:1 E4 A4 E4]x4 |]x2",
            },
            { wave: "tri", seq: halves("D3 D3 D3 D3 Bb2 Bb2 Bb2 Bb2 G2 G2 G2 G2 A2 A2 A2 A2", gallop) },
            { wave: "noise", seq: "k:4 h:2 h k:4 s:2 k | k:4 h:2 k s:4 s:2 s |" },
        ],
    },

    // Frog crossing: original jaunty dotted-rhythm tune in F.
    hopper: {
        bpm: 132,
        ch: [
            {
                wave: "pulse",
                duty: 0.125,
                gate: 0.7,
                seq:
                    "C5:3 F5:1 A5:3 F5:1 C6:4 A5 | G5:3 E5:1 C5:3 E5:1 G5:4 r | A5:3 G5:1 F5:3 A5:1 C6:3 A5:1 F5:4 | D6:3 C6:1 Bb5:4 E5:3 F5:1 G5:4 |" +
                    "A5:3 F5:1 C5:4 F5:3 A5:1 C6:4 | D6:3 C6:1 A5:4 F5 D5 | Bb5:3 A5:1 G5:4 E5:3 D5:1 C5:4 | F5:4 A4:2 C5 F5:4 r |" +
                    "D5:3 F5:1 Bb5:4 D6 Bb5 | C6:3 A5:1 F5:4 A5 C6 | E5:3 G5:1 C6:4 Bb5:3 G5:1 E5:4 | F5:3 G5:1 A5:3 Bb5:1 C6:8 |" +
                    "D6:4 C6:2 Bb5 A5:4 Bb5 | C6:4 A5:2 F5 C5:8 | Bb4:2 C5 E5 G5 Bb5:4 E5 | F5:4 C5 F4 r |",
            },
            {
                wave: "pulse",
                duty: 0.25,
                vol: 0.045,
                seq: halves(
                    "F4/A4 F4/A4 E4/G4 E4/G4 F4/A4 F4/A4 D4/F4 E4/G4 F4/A4 F4/A4 D4/F4 D4/F4 D4/G4 E4/G4 F4/A4 F4/A4 " +
                        "D4/F4 D4/F4 F4/A4 F4/A4 E4/G4 E4/Bb4 F4/A4 F4/A4 D4/F4 D4/F4 F4/A4 F4/A4 E4/Bb4 E4/G4 F4/A4 F4/A4",
                    (a, b) => `r:4 ${a}:2 ${b}`,
                ),
            },
            {
                wave: "tri",
                seq: halves(
                    "F2/C3 F2/C3 C2/G2 C2/G2 F2/C3 F2/C3 Bb1/F2 C2/G2 F2/C3 F2/C3 D2/A2 D2/A2 G2/D3 C2/G2 F2/C3 F2/C3 " +
                        "Bb1/F2 Bb1/F2 F2/C3 F2/C3 C2/G2 C2/G2 F2/C3 F2/C3 Bb1/F2 Bb1/F2 F2/C3 F2/C3 C2/G2 C2/G2 F2/C3 F2/C3",
                    (r, f) => `${r}:3 ${r}:1 ${f}:4`,
                ),
            },
            { wave: "noise", seq: "k:3 h:1 s:3 h:1 k:3 h:1 s:2 s |" },
        ],
    },

    // Snake arena: original slithery tune in E (Phrygian dominant flavor).
    snake: ((): Track => {
        const tune =
            "E5:2 F5 G#5 F5 E5:4 B4 | C5:2 B4 A4 B4 E5:8 | D5:2 E5 F5 E5 D5:4 A4 | B4:2 C5 D5 C5 B4:8 |" +
            "A4:2 C5 E5 A5 G#5 F5 E5:4 | F5:2 E5 D5 C5 B4:8 | B4:2 D#5 F#5 A5 G5 F#5 D#5:4 | E5:12 r:4 |";
        return {
            bpm: 120,
            ch: [
                { wave: "pulse", duty: 0.25, seq: `${tune} ${tune}` },
                {
                    wave: "pulse",
                    duty: 0.5,
                    vol: 0.04,
                    seq:
                        halves("E4 E4 E4 E4 D4 D4 E4 E4 A4 A4 E4 E4 D#4 D#4 E4 E4", (a) => `[${a}:1 r]x4`) +
                        " E4:8 G4 | A4 G#4 | F4 A4 | G4 B4 | C5 A4 | G#4 G4 | F#4 A4 | G#4 r |",
                },
                { wave: "tri", seq: halves("E2/B2 E2/B2 E2/B2 E2/B2 D2/A2 D2/A2 E2/B2 E2/B2 A1/E2 A1/E2 E2/B2 E2/B2 B1/F#2 B1/F#2 E2/B2 E2/B2", (r, f) => `${r}:2 r ${r}:1 ${r} ${f}:2`) },
                { wave: "noise", seq: "t:2 r:1 s r:2 t t r s:4 |" },
            ],
        };
    })(),

    // Blob arena: original bubbly, bouncy tune in Bb.
    blob: ((): Track => {
        const tune =
            "Bb4:2 F5 Bb5 r D5 F5 Bb5 r | G5:2 D5 Bb4 D5 G5:4 r | Eb5:2 G5 Bb5 G5 Eb5 G5:1 Ab5 Bb5:4 | A5:2 F5 C5 F5 A5 C6 r:4 |" +
            "D6:2 r Bb5 r F5 D5 Bb4:4 | G5:1 A5 Bb5:2 G5 D5 Bb4 D5 G5:4 | C6:2 G5 Eb5 C5 F5 A5 C6:4 | Bb5:4 F5:2 D5 Bb4:4 r |";
        const ch = "D4/F4 D4/F4 D4/G4 D4/G4 Eb4/G4 Eb4/G4 C4/F4 C4/F4 D4/F4 D4/F4 D4/G4 D4/G4 Eb4/G4 C4/F4 D4/F4 D4/F4";
        return {
            bpm: 116,
            ch: [
                { wave: "pulse", duty: 0.125, gate: 0.45, seq: `${tune} ${tune}` },
                { wave: "pulse", duty: 0.5, vol: 0.035, seq: halves(ch, blip) + " " + halves(ch, pad) },
                { wave: "tri", seq: halves("Bb1 Bb1 G1 G1 Eb2 Eb2 F1 F1 Bb1 Bb1 G1 G1 C2 F1 Bb1 Bb1", (r) => `${r}:2 r:1 ${r} ${up(r)}:2 r`) },
                { wave: "noise", seq: "k:2 r s r:1 k k:2 h s h |" },
            ],
        };
    })(),

    // Light trails: original synthwave-style tune in A minor (intro, then lead).
    trails: {
        bpm: 108,
        ch: [
            {
                wave: "pulse",
                duty: 0.25,
                env: "pad",
                vol: 0.06,
                seq:
                    "[r:16 |]x4 E5:6 D5:2 C5:4 A4 | C5:6 D5:2 E5:4 F5 | G5:6 E5:2 C5:8 | D5:6 E5:2 B4:8 |" +
                    "A5:6 G5:2 E5:4 C5 | F5:6 E5:2 C5:4 A4 | G5:4 C6 B5 G5 | D6:8 B5 |" +
                    "C6:6 B5:2 A5:8 | A5:6 G5:2 F5:8 | E5:4 G5 C6 E6 | D6:12 r:4 |",
            },
            { wave: "pulse", duty: 0.125, vol: 0.03, seq: "[A3:1 C4 E4 A4]x4 | [A3:1 C4 F4 A4]x4 | [G3:1 C4 E4 G4]x4 | [G3:1 B3 D4 G4]x4 |" },
            { wave: "tri", seq: halves("A1 A1 F1 F1 C2 C2 G1 G1", drive) },
            { wave: "noise", seq: "k:2 h s:4 k:2 k s h |" },
        ],
    },

    // Territory: original funky strategy groove in C minor.
    territory: ((): Track => {
        const tune =
            "G4:2 Bb4 C5:3 Eb5:1 r:2 C5 Bb4:4 | A4:2 C5 Eb5:3 F5:1 r:2 Eb5 C5:4 | G5:3 F5:1 Eb5:2 C5 r Bb4 C5:4 | A4:4 F4 r:8 |" +
            "C5:2 Eb5 Ab5:4 G5:2 Eb5 C5:4 | D5:2 F5 Bb5:4 A5:2 F5 D5:4 | Eb5:2 G5 C6:4 Bb5:2 G5 Eb5 D5 | C5:8 r |";
        const ch = "Eb4/G4 Eb4/Bb4 Eb4/A4 Eb4/A4 Eb4/G4 Eb4/Bb4 Eb4/A4 Eb4/A4 C4/Eb4 C4/Eb4 D4/F4 D4/F4 Eb4/G4 Eb4/G4 Eb4/G4 Eb4/G4";
        return {
            bpm: 124,
            ch: [
                { wave: "pulse", duty: 0.25, gate: 0.8, seq: `${tune} ${tune}` },
                { wave: "pulse", duty: 0.5, vol: 0.04, seq: halves(ch, blip) + " " + halves(ch, alt) },
                { wave: "tri", seq: halves("C2 C2 F1 F1 C2 C2 F1 F1 Ab1 Ab1 Bb1 Bb1 C2 C2 C2 C2", (r) => `${r}:3 ${r}:1 r:2 ${up(r)}:2`) },
                { wave: "noise", seq: "k:3 k:1 s:2 h r k s h |" },
            ],
        };
    })(),

    // Bumper sumo: original taiko-style drum rhythm with a pentatonic flute line.
    sumo: {
        bpm: 96,
        ch: [
            {
                wave: "pulse",
                duty: 0.5,
                vol: 0.055,
                seq: "D5:4 F5 G5:6 A5:2 | A5:8 G5:4 F5 | G5:4 A5 C6:6 A5:2 | G5:12 r:4 | D6:4 C6 A5:6 G5:2 | F5:4 G5 A5:8 | G5:4 F5 D5:6 C5:2 | D5:12 r:4 |",
            },
            { wave: "pulse", duty: 0.125, vol: 0.035, seq: "[D4:1 r:3 D4:1 A4 r:2]x2 |" },
            { wave: "tri", vol: 0.16, seq: "D2:3 D2:1 r:4 A1:4 r |" },
            { wave: "noise", vol: 0.16, seq: "t:4 r:2 t m m t:4 | t:2 t m r t m:1 m m m s:2 |" },
        ],
    },

    // Vector space duel: original sparse, spacey tune over a pulsing bass in E minor.
    space: {
        bpm: 88,
        ch: [
            {
                wave: "pulse",
                duty: 0.125,
                vol: 0.05,
                env: "pluck",
                seq: "B5:2 r:6 E6:2 r:6 | r:8 D6:2 r B5:4 | G5:2 r:6 C6:2 r:6 | r:4 E6 D6:8 | C6:2 r:6 A5:2 r:6 | r:8 E6:2 r C6:4 | B5:2 r:6 D#6:2 r:6 | F#6:8 r |",
            },
            { wave: "pulse", duty: 0.5, vol: 0.03, env: "pad", seq: "B4:16 | B4 | G4 | G4 | A4 | A4 | F#4 | F#4 |" },
            { wave: "tri", vol: 0.16, seq: halves("E2 E2 E2 E2 C2 C2 C2 C2 A1 A1 A1 A1 B1 B1 B1 B1", drive) },
            { wave: "noise", vol: 0.08, seq: "k:8 h:4 r |" },
        ],
    },

    // Capture the flag: original energetic tune with a military snare, in D.
    ctf: {
        bpm: 136,
        ch: [
            {
                wave: "pulse",
                duty: 0.25,
                seq:
                    "D5:2 F#5 A5:3 F#5:1 D5:2 A4 D5:4 | B4:2 D5 G5:3 D5:1 B4:2 G4 B4:4 | A4:2 D5 F#5 A5 G5 F#5 E5 D5 | E5:6 C#5:2 A4:8 |" +
                    "B4:2 D5 F#5:3 B5:1 A5:2 F#5 D5:4 | G5:3 F#5:1 E5:2 D5 B4:4 G4 | E5:2 G5 B5:4 A5:2 G5 E5 C#5 | D5:8 r:4 A4 |" +
                    "B4:3 D5:1 G5:4 B5 G5 | C#5:3 E5:1 A5:4 C#6 A5 | F#5:3 A5:1 C#6:4 A5 F#5 | D5:3 F#5:1 B5:4 A5 F#5 |" +
                    "G5:2 F#5 E5 D5 B4:4 D5 | E5:2 F#5 G5 A5 C#6:4 E6 | D6:4 B5 C#6 A5 | D6:8 A5:4 r |",
            },
            {
                wave: "pulse",
                duty: 0.5,
                vol: 0.04,
                gate: 0.6,
                seq: halves(
                    "F#4/A4 F#4/A4 G4/B4 G4/B4 F#4/A4 F#4/A4 E4/A4 E4/A4 F#4/B4 F#4/B4 G4/B4 G4/B4 G4/B4 E4/A4 F#4/A4 F#4/A4 " +
                        "G4/B4 G4/B4 E4/A4 E4/A4 F#4/A4 F#4/A4 F#4/B4 F#4/B4 G4/B4 G4/B4 E4/A4 E4/A4 G4/B4 E4/A4 F#4/A4 F#4/A4",
                    alt,
                ),
            },
            { wave: "tri", seq: halves("D2 D2 G2 G2 D2 D2 A2 A2 B1 B1 G2 G2 E2 A2 D2 D2 G2 G2 A2 A2 F#2 F#2 B1 B1 G2 G2 A2 A2 G2 A2 D2 D2", drive) },
            { wave: "noise", seq: "k:2 s:1 s s:2 s k s:1 s s:2 s:1 s |" },
        ],
    },

    // Lane battle: original heroic fanfare-style tune in C.
    moba: {
        bpm: 116,
        ch: [
            {
                wave: "pulse",
                duty: 0.25,
                seq:
                    "G4:2 C5 G5:8 F5:2 E5 | F5:4 D5 Bb4:8 | C5:2 F5 A5:8 G5:2 F5 | G5:12 r:4 |" +
                    "Ab5:4 G5:2 F5 Eb5:4 C5 | Bb5:4 F5:2 G5 F5:4 D5 | E5:2 G5 C6:8 D6:2 E6 | D6:8 B5:4 G5 |" +
                    "A5:3 G5:1 E5:4 A5 C6 | C6:3 A5:1 F5:4 A5 C6 | D6:3 C6:1 Bb5:4 F5 D5 | E5:4 G5 C6:8 |" +
                    "C6:4 Eb6 Ab5:8 | D6:4 F6 Bb5:8 | C6:2 D6 E6:4 G5 E6 | C6:12 r:4 |",
            },
            {
                wave: "pulse",
                duty: 0.5,
                vol: 0.035,
                env: "pad",
                seq: halves("E4 E4 D4 F4 F4 A4 E4 G4 Eb4 C4 D4 F4 E4 G4 D4 G4 C4 E4 C4 A4 D4 F4 E4 G4 Eb4 Ab4 D4 F4 E4 G4 E4 G4", pad),
            },
            { wave: "tri", seq: halves("C2/G2 C2/G2 Bb1/F2 Bb1/F2 F1/C2 F1/C2 C2/G2 C2/G2 Ab1/Eb2 Ab1/Eb2 Bb1/F2 Bb1/F2 C2/G2 C2/G2 C2/G2 G1/D2 A1/E2 A1/E2 F1/C2 F1/C2 Bb1/F2 Bb1/F2 C2/G2 C2/G2 Ab1/Eb2 Ab1/Eb2 Bb1/F2 Bb1/F2 C2/G2 C2/G2 C2/G2 C2/G2", (r, f) => `${r}:3 ${r}:1 ${r}:2 ${f}`) },
            { wave: "noise", seq: "k:3 k:1 s:4 k:2 k s s:1 s |" },
        ],
    },

    // Co-op tower defense: original march in G.
    tower: {
        bpm: 112,
        ch: [
            {
                wave: "pulse",
                duty: 0.25,
                seq:
                    "D5:4 G5:3 G5:1 B5:4 G5 | A5:4 F#5:3 D5:1 A4:8 | C5:3 B4:1 A4:4 F#5 A5 | G5:4 D5 B4:8 |" +
                    "E5:3 F#5:1 G5:4 C6 G5 | B5:3 A5:1 G5:4 D5:8 | C#5:3 D5:1 E5:4 A5 G5 | F#5:8 r:4 D5 |" +
                    "G5:3 A5:1 B5:4 D6 B5 | A5:3 B5:1 C6:4 A5 F#5 | D5:3 E5:1 F#5:4 A5 C6 | B5:8 G5:4 r |" +
                    "C6:3 B5:1 A5:4 G5 E5 | D5:3 E5:1 G5:4 B5 D6 | C6:4 A5 F#5 A5 | G5:8 D5:4 G4 |",
            },
            {
                wave: "pulse",
                duty: 0.5,
                vol: 0.04,
                seq: halves(
                    "B3/D4 B3/D4 A3/D4 A3/D4 A3/C4 A3/C4 B3/D4 B3/D4 C4/E4 C4/E4 B3/D4 B3/D4 C#4/E4 C#4/G4 A3/D4 A3/D4 " +
                        "B3/D4 B3/D4 A3/D4 A3/D4 A3/C4 A3/C4 B3/D4 B3/D4 C4/E4 C4/E4 B3/D4 B3/D4 A3/C4 A3/C4 B3/D4 B3/D4",
                    stab,
                ),
            },
            { wave: "tri", seq: halves("G2 G2 D2 D2 D2 D2 G2 G2 C2 C2 G2 G2 A2 A2 D2 D2 G2 G2 D2 D2 D2 D2 G2 G2 C2 C2 G2 G2 D2 D2 G2 G2", (r) => `${r}:4 ${up(r)}`) },
            { wave: "noise", seq: "k:4 s:3 s:1 k:4 s:2 s:1 s |" },
        ],
    },

    // Rhythm runner: original four-on-the-floor dance track in F minor. Must stay at the
    // game's beat (DASH_BPM in shared/games/dash/index.ts): the test checks it.
    dash: ((): Track => {
        // Funky dance: four-on-the-floor big kick, claps, 16th hats, a slap-style octave bass
        // and chord stabs that pump against the kick. F minor: Fm Db Ab Eb, one chord a bar.
        const a =
            "C5:3 C5 Ab4:2 C5 Eb5 F5:4 | F5:3 Eb5 Db5:2 r Ab4 Db5:4 | Eb5:3 Eb5 C5:2 Eb5 Ab5 G5:4 | G5:3 F5 Eb5:2 Bb4:8 |";
        const b =
            "F5:3 Ab5 C6:2 r C6 Bb5 Ab5 | F5:3 Ab5 Db6:2 r C6 Bb5 Ab5 | Eb5:3 Ab5 C6:2 r Eb6 Db6 C6 | Bb5:8 G5:4 Eb5 |";
        // One bar of funk bass on root r: syncopated 16ths jumping between r and its octave.
        const funk = (r: string) => `${r}:2 ${up(r)}:1 r ${r} r ${up(r)} ${r} r ${r} ${up(r)} ${r} r ${up(r)}:2 ${r}:1 |`;
        const bass = ["F2", "Db2", "Ab1", "Eb2"].map(funk).join(" ");
        // Chord stabs on the offbeat 8ths, ducking under each kick.
        const stabBar = (x: string, y: string) => `[r:2 ${x}:1 r ${y} r r:2]x2 |`;
        const stabs = [["Ab4", "C5"], ["Ab4", "F4"], ["Ab4", "C5"], ["G4", "Bb4"]].map(([x, y]) => stabBar(x!, y!)).join(" ");
        const beat = "K+h:1 h o h K+c h o h K+h h o h K+c h o h |";
        const fill = "K+h:1 h o h K+c h o h K+h h o h c:1 c K+c c |";
        return {
            bpm: 128,
            ch: [
                { wave: "pulse", duty: 0.25, gate: 0.8, pump: true, seq: `[r:16 |]x4 ${a} ${b} ${b}` },
                { wave: "pulse", duty: 0.5, vol: 0.06, gate: 0.6, pump: true, seq: stabs },
                { wave: "bass", vol: 0.13, gate: 0.7, seq: bass },
                { wave: "noise", vol: 0.13, seq: `[${beat}]x3 ${fill}` },
            ],
        };
    })(),
    flap: flapTrack,
    desert: desertTrack,
    slice: sliceTrack,
    keys: keysTrack,
    blast: blastTrack,
    racer: racerTrack,
    fleet: fleetTrack,
    garden: gardenTrack,
    raid: raidTrack,
};
