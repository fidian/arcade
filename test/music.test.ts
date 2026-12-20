import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { games } from "../shared/games/index";
import { compileTrack, noteFreq, parseSeq, Sequencer, trackSeconds, type NoteEv, type Track } from "../shared/music";
import { tracks } from "../shared/music/tracks";

describe("note notation", () => {
    test("note names", () => {
        expect(noteFreq("A4")).toBe(440);
        expect(noteFreq("A5")).toBeCloseTo(880);
        expect(noteFreq("C4")).toBeCloseTo(261.63, 1);
        expect(noteFreq("C#4")).toBeCloseTo(noteFreq("Db4")!);
        expect(noteFreq("Bb3")).toBeCloseTo(233.08, 1);
        expect(noteFreq("H4")).toBeNull();
        expect(noteFreq("C")).toBeNull();
    });

    test("sticky lengths, rests and ties", () => {
        const p = parseSeq("C4:4 E4 r:2 G4 ~:4 A4:1");
        expect(p.length).toBe(4 + 4 + 2 + 2 + 4 + 1);
        expect(p.events.map((e) => [e.step, e.len])).toEqual([
            [0, 4],
            [4, 4],
            [10, 6],
            [16, 1],
        ]);
        expect(p.events[0]!.freq).toBeCloseTo(261.63, 1);
    });

    test("first token defaults to one step", () => {
        expect(parseSeq("C4 D4").length).toBe(2);
    });

    test("repeats, nested", () => {
        expect(parseSeq("[C4:1 D4]x3").events.length).toBe(6);
        expect(parseSeq("[[C4:2]x2 r]x2").length).toBe(12);
        expect(() => parseSeq("[C4 D4")).toThrow();
        expect(() => parseSeq("[C4 D4]")).toThrow();
    });

    test("drums", () => {
        const p = parseSeq("k:4 s h+o r k+s", { drums: true });
        expect(p.events.map((e) => e.drums)).toEqual(["k", "s", "ho", "ks"]);
        expect(() => parseSeq("k x", { drums: true })).toThrow();
        expect(() => parseSeq("C4", { drums: true })).toThrow();
        expect(() => parseSeq("k")).toThrow(); // drums only on noise channels
    });

    test("bar checking", () => {
        expect(parseSeq("C4:8 D4 | E4:16 |", { bar: 16 }).length).toBe(32);
        expect(() => parseSeq("C4:8 D4:4 | E4:16 |", { bar: 16 })).toThrow(/bar 1/);
        expect(() => parseSeq("C4:16 | E4:8", { bar: 16 })).toThrow(/bar 2/);
        expect(parseSeq("[r:12 |]x3", { bar: 12 }).length).toBe(36); // empty bars between | are ignored
    });

    test("bad tokens", () => {
        expect(() => parseSeq("C4:0")).toThrow();
        expect(() => parseSeq("C4:x")).toThrow();
        expect(() => parseSeq("~:4")).toThrow();
        expect(() => parseSeq("Q9")).toThrow();
    });
});

describe("tracks", () => {
    test("every game has a track", () => {
        for (const g of games) expect(tracks[g.id], g.id).toBeDefined();
    });

    for (const [id, t] of Object.entries(tracks)) {
        test(`${id}: parses, whole bars, sensible length`, () => {
            const c = compileTrack(t);
            expect(c.length % c.bar).toBe(0);
            for (const ch of c.channels) {
                expect(c.length % ch.length).toBe(0);
                expect(ch.length % c.bar).toBe(0);
                if (ch.ch.wave === "pulse") expect([0.125, 0.25, 0.5]).toContain(ch.ch.duty ?? 0.25);
                for (const e of ch.at) if (e?.freq) expect(e.freq).toBeGreaterThan(30), expect(e.freq).toBeLessThan(2000);
            }
            expect(t.ch.length).toBeLessThanOrEqual(4);
            const secs = trackSeconds(c);
            expect(secs).toBeGreaterThanOrEqual(15);
            expect(secs).toBeLessThanOrEqual(40);
            for (const ch of t.ch) expect(ch.vol ?? 0).toBeLessThanOrEqual(0.2);
        });
    }

    test("tracks are distinct", () => {
        const sig = Object.values(tracks).map((t) => t.ch[0]!.seq);
        expect(new Set(sig).size).toBe(sig.length);
    });

    test("dash track matches the game's beat", () => {
        const src = "shared/games/dash/index.ts";
        if (!existsSync(src)) return;
        const m = /DASH_BPM\s*=\s*(\d+)/.exec(readFileSync(src, "utf8"));
        if (m) expect(tracks.dash!.bpm).toBe(Number(m[1]));
    });
});

// ------------------------------------------------------------------ scheduler

class FakeParam {
    value = 0;
    calls: [string, number, number][] = [];
    setValueAtTime(v: number, t: number) {
        this.calls.push(["set", v, t]);
        this.value = v;
        return this;
    }
    linearRampToValueAtTime(v: number, t: number) {
        this.calls.push(["lin", v, t]);
        return this;
    }
    exponentialRampToValueAtTime(v: number, t: number) {
        this.calls.push(["exp", v, t]);
        return this;
    }
    cancelScheduledValues() {
        return this;
    }
}

class FakeNode {
    connected: unknown[] = [];
    connect<T>(n: T): T {
        this.connected.push(n);
        return n;
    }
    disconnect() {}
}

class FakeOsc extends FakeNode {
    type = "sine";
    frequency = new FakeParam();
    startAt = -1;
    stopAt = -1;
    wave: unknown = null;
    setPeriodicWave(w: unknown) {
        this.wave = w;
    }
    start(t: number) {
        this.startAt = t;
    }
    stop(t: number) {
        this.stopAt = t;
    }
}

class FakeCtx {
    currentTime = 0;
    sampleRate = 8000;
    destination = new FakeNode();
    oscs: FakeOsc[] = [];
    sources = 0;
    createGain() {
        return Object.assign(new FakeNode(), { gain: new FakeParam() });
    }
    createOscillator() {
        const o = new FakeOsc();
        this.oscs.push(o);
        return o;
    }
    createPeriodicWave() {
        return {};
    }
    createBiquadFilter() {
        return Object.assign(new FakeNode(), { type: "", frequency: new FakeParam() });
    }
    createBuffer(_c: number, n: number) {
        const d = new Float32Array(n);
        return { getChannelData: () => d };
    }
    createBufferSource() {
        this.sources++;
        return Object.assign(new FakeNode(), { buffer: null, start() {}, stop() {} });
    }
}

describe("sequencer", () => {
    // 120 bpm: one 16th step = 0.125 s. Two bars of 16 steps.
    const track: Track = {
        bpm: 120,
        ch: [
            { wave: "pulse", seq: "C4:4 E4 G4 C5 | r:8 A4:8 |" },
            { wave: "tri", seq: "C2:16 |" },
            { wave: "noise", seq: "k:4 s k s |" },
        ],
    };

    function setup() {
        const ac = new FakeCtx();
        const seq = new Sequencer(ac as unknown as AudioContext, ac.destination as unknown as AudioNode);
        const log: { ev: NoteEv; ch: number; t: number; dur: number }[] = [];
        seq.onNote = (ev, ch, t, dur) => log.push({ ev, ch, t, dur });
        return { ac, seq, log };
    }

    test("schedules exactly the notes inside the lookahead window", () => {
        const { ac, seq, log } = setup();
        seq.lookahead = 0.6;
        seq.start(track, 0.5, 0); // pumps once: steps starting before 0.6 s -> steps 0..4
        expect(log.map((l) => [l.ch, l.t])).toEqual([
            [0, 0],
            [1, 0],
            [2, 0],
            [0, 0.5],
            [2, 0.5],
        ]);
        expect(log[0]!.dur).toBeCloseTo(0.5);
        expect(log[1]!.dur).toBeCloseTo(2);
        // Real oscillators were made at the right pitch and time (kick drums are oscillators too).
        const tones = ac.oscs.filter((o) => o.frequency.calls.every((c) => c[0] === "set"));
        expect(tones.map((o) => Math.round(o.frequency.calls[0]![1]))).toEqual([262, 65, 330]);
        expect(tones[2]!.startAt).toBeCloseTo(0.5);
        expect(ac.sources).toBe(1); // one snare

        // Nothing new until time moves on.
        expect(seq.pump()).toBe(0);
        ac.currentTime = 0.5; // window now ends at 1.1 s: steps 5..8 -> G4 at 1.0 and the kick at 1.0
        seq.pump();
        expect(log.slice(5).map((l) => [l.ch, l.t])).toEqual([
            [0, 1],
            [2, 1],
        ]);
    });

    test("loops back to the start", () => {
        const { ac, seq, log } = setup();
        seq.start(track, 0.5, 0);
        for (let t = 0; t <= 4.2; t += 0.1) {
            ac.currentTime = t;
            seq.pump();
        }
        // Loop is 32 steps = 4 s; the tri bass (one-bar channel) plays at 0, 2, 4 s.
        expect(log.filter((l) => l.ch === 1).map((l) => l.t)).toEqual([0, 2, 4]);
        expect(log.filter((l) => l.ch === 0 && Math.abs(l.t - 4) < 1e-9).length).toBe(1);
    });

    test("tempo multiplier speeds up later steps", () => {
        const { ac, seq, log } = setup();
        seq.lookahead = 0.1;
        seq.start(track, 0.5, 0); // only step 0
        seq.tempo = 2; // steps now 0.0625 s
        seq.lookahead = 0.25;
        ac.currentTime = 0.1;
        seq.pump();
        const pulse = log.filter((l) => l.ch === 0);
        // Step 0 was queued at normal speed (its next step lands at 0.125); the E4 at step 4 lands 3 fast steps later.
        expect(pulse[1]!.t).toBeCloseTo(0.125 + 3 * 0.0625);
        expect(pulse[1]!.dur).toBeCloseTo(0.25);
    });

    test("stop ends scheduling", () => {
        const { ac, seq, log } = setup();
        seq.start(track, 0.5, 0);
        const n = log.length;
        seq.stop(0.1);
        expect(seq.playing).toBe(false);
        ac.currentTime = 2;
        expect(seq.pump()).toBe(0);
        expect(log.length).toBe(n);
    });

    test("falling behind skips ahead instead of bursting", () => {
        const { ac, seq, log } = setup();
        seq.start(track, 0.5, 0);
        const before = log.length;
        ac.currentTime = 10;
        seq.pump();
        const late = log.slice(before);
        expect(late.length).toBeGreaterThan(0);
        expect(Math.min(...late.map((l) => l.t))).toBeGreaterThanOrEqual(10);
    });
});
