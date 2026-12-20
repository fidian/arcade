// Melodies for the "keys" rhythm game. All are public domain:
//   0 "Ode to Joy"       Ludwig van Beethoven, Symphony No. 9 (1824)
//   1 "Korobeiniki"      Russian folk song (Nekrasov poem 1861, traditional tune)
//   2 "Fur Elise"        Ludwig van Beethoven, Bagatelle WoO 59 (c. 1810), opening
//   3 "Twinkle, Twinkle" French folk tune "Ah! vous dirai-je, maman" (1761)
//
// Each melody is written once in a short notation (the same as shared/music.ts):
// "E5:4" is a note with a length in 16th-note steps (sticky), "r" a rest, "|" a bar line.

export interface Song {
    title: string;
    /** Quarter notes per minute. */
    bpm: number;
    /** Steps per bar (bar lines are checked). */
    bar: number;
    seq: string;
}

export interface MelodyNote {
    /** Start, in 16th-note steps from the first note. */
    step: number;
    /** Length in steps. */
    len: number;
    /** MIDI note number. */
    p: number;
}

const ODE_A = "E5:4 E5 F5 G5 | G5 F5 E5 D5 | C5 C5 D5 E5 | E5:6 D5:2 D5:8 |";
const ODE_A2 = "E5:4 E5 F5 G5 | G5 F5 E5 D5 | C5 C5 D5 E5 | D5:6 C5:2 C5:8 |";
const ODE_B = "D5:4 D5 E5 C5 | D5 E5:2 F5 E5:4 C5 | D5 E5:2 F5 E5:4 D5 | C5 D5 G4:8 |";

const KORO_A =
    "E5:4 B4:2 C5 D5:4 C5:2 B4 | A4:4 A4:2 C5 E5:4 D5:2 C5 | B4:6 C5:2 D5:4 E5 | C5 A4 A4:8 | " +
    "r:2 D5:4 F5:2 A5:4 G5:2 F5 | E5:6 C5:2 E5:4 D5:2 C5 | B4:4 B4:2 C5 D5:4 E5 | C5 A4 A4 r |";

// 3/8 time (6 steps a bar). The pickup is folded into a full first bar.
const ELISE =
    "r:4 E5:1 D#5 | E5 D#5 E5 B4 D5 C5 | A4:2 r:1 C4 E4 A4 | B4:2 r:1 E4 G#4 B4 | C5:2 r:1 E4 E5 D#5 | " +
    "E5 D#5 E5 B4 D5 C5 | A4:2 r:1 C4 E4 A4 | B4:2 r:1 E4 C5 B4 | A4:6 |";

const TWINKLE =
    "C5:4 C5 G5 G5 | A5 A5 G5:8 | F5:4 F5 E5 E5 | D5 D5 C5:8 | G5:4 G5 F5 F5 | E5 E5 D5:8 | " +
    "G5:4 G5 F5 F5 | E5 E5 D5:8 | C5:4 C5 G5 G5 | A5 A5 G5:8 | F5:4 F5 E5 E5 | D5 D5 C5:8 |";

export const SONGS: readonly Song[] = [
    { title: "ODE TO JOY", bpm: 120, bar: 16, seq: `${ODE_A} ${ODE_A2} ${ODE_B} ${ODE_A2}` },
    { title: "KOROBEINIKI", bpm: 128, bar: 16, seq: `${KORO_A} ${KORO_A}` },
    { title: "FUR ELISE", bpm: 72, bar: 6, seq: `${ELISE} ${ELISE}` },
    { title: "TWINKLE", bpm: 132, bar: 16, seq: TWINKLE },
];

const SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "A4" -> 69. */
export function midi(name: string): number {
    const m = /^([A-G])([#b]?)([0-8])$/.exec(name);
    if (!m) throw new Error(`bad note ${name}`);
    return SEMI[m[1]!]! + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + (Number(m[3]) + 1) * 12;
}

/** Parse a song into notes. Throws on a malformed sequence or bar. */
export function parseMelody(song: Song): { notes: MelodyNote[]; steps: number } {
    const notes: MelodyNote[] = [];
    let step = 0;
    let len = 1;
    let barStart = 0;
    let bars = 0;
    for (const tok of song.seq.trim().split(/\s+/)) {
        if (tok === "|") {
            bars++;
            if (step - barStart !== song.bar) throw new Error(`${song.title}: bar ${bars} is ${step - barStart} steps`);
            barStart = step;
            continue;
        }
        const [name, l] = tok.split(":");
        if (l !== undefined) {
            len = Number(l);
            if (!Number.isInteger(len) || len < 1) throw new Error(`${song.title}: bad length ${tok}`);
        }
        if (name !== "r") notes.push({ step, len, p: midi(name!) });
        step += len;
    }
    if (step !== barStart) throw new Error(`${song.title}: unfinished bar`);
    return { notes, steps: step };
}

export const MELODIES = SONGS.map(parseMelody);

/** Every pitch any chart can use (extra chart notes repeat melody pitches). */
export const PITCHES: readonly number[] = [...new Set(MELODIES.flatMap((m) => m.notes.map((n) => n.p)))].sort((a, b) => a - b);
