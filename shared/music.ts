// Tiny WebAudio chiptune sequencer for background music. No audio files (works offline).
//
// Channels are classic chip voices: pulse (with duty), triangle (bass) and noise (drums),
// plus "bass": a filtered sawtooth with a sine sub, for dance tracks that need punch.
// Tracks are plain data (see shared/music/tracks.ts) written in a short text notation:
//
//   C4 D#4 Bb3     a note: letter, optional # or b, octave (A4 = 440 Hz)
//   r              rest
//   ~              tie: make the previous note longer
//   k s h o t m    drums (noise channels only): kick, snare, closed hat, open hat,
//                  low tom (taiko), mid tom. Join hits on one step with "+": k+s
//   K c            big dance kick (longer, with a click) and hand clap
//   :n             length suffix in 16th-note steps, e.g. C4:4 is a quarter note.
//                  Sticky: later tokens without a suffix reuse the last length
//                  (the very first token defaults to 1).
//   |              bar line. Optional, but every bar between two | must be exactly
//                  one bar long (track.bar steps, 16 by default), which catches typos.
//   [ ... ]xN      repeat the bracketed tokens N times (can nest)
//
// Every channel loops on its own; the track loops after its longest channel, so a
// one-bar drum pattern under a 16-bar melody is fine (lengths must divide evenly).
//
// Playback uses a lookahead scheduler: a slow timer (every 100 ms) queues the notes of
// the next ~0.35 s on the AudioContext clock, so timing never drifts with the frame rate.
import { onAudioUnlock } from "./audio";
import { tracks } from "./music/tracks";

export type Wave = "pulse" | "tri" | "noise" | "bass";

export interface Channel {
    wave: Wave;
    /** Pulse width for "pulse" channels: 0.125, 0.25 (default) or 0.5. */
    duty?: number;
    /** Channel volume before the music bus. Defaults: pulse 0.07, tri 0.18, noise 0.12. */
    vol?: number;
    /** Fraction of a note's length that sounds (default 0.9; pads use 1). */
    gate?: number;
    /** "hold" (default), "pluck" (decays) or "pad" (slow swell). */
    env?: "hold" | "pluck" | "pad";
    /** Duck this channel on every kick (the "pumping" sidechain sound of dance music). */
    pump?: boolean;
    seq: string;
}

export interface Track {
    bpm: number;
    /** Steps (16th notes) per bar: 16 for 4/4 (default), 12 for 3/4. */
    bar?: number;
    ch: Channel[];
}

export interface NoteEv {
    /** Start step (16th notes from the start of the channel). */
    step: number;
    /** Length in steps. */
    len: number;
    /** Frequency in Hz (tone channels). */
    freq?: number;
    /** Drum letters (noise channels), e.g. "k" or "ks". */
    drums?: string;
}

export interface ParsedSeq {
    events: NoteEv[];
    /** Total length in steps. */
    length: number;
}

const SEMI: Record<string, number> = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
const DRUMS = "kshotmKc";

/** "A4" -> 440. Returns null if the name isn't a note. */
export function noteFreq(name: string): number | null {
    const m = /^([A-G])([#b]?)([0-8])$/.exec(name);
    if (!m) return null;
    const semis = SEMI[m[1]!]! + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + (Number(m[3]) - 4) * 12;
    return 440 * Math.pow(2, semis / 12);
}

/** Expand [ ... ]xN repeats (innermost first). */
function expandRepeats(src: string): string {
    const re = /\[([^\[\]]*)\]x(\d+)/g;
    let prev = "";
    while (prev !== src) {
        prev = src;
        src = src.replace(re, (_, body: string, n: string) => Array(Number(n)).fill(` ${body} `).join(""));
    }
    if (/[\[\]]/.test(src)) throw new Error("unbalanced [ ] or missing xN");
    return src;
}

/** Parse one channel's notation. Throws on bad tokens or (if bar is set) wrong bar lengths. */
export function parseSeq(src: string, opts: { drums?: boolean; bar?: number } = {}): ParsedSeq {
    const events: NoteEv[] = [];
    let step = 0;
    let len = 1;
    let barStart = 0;
    let barNo = 1;
    let last: NoteEv | null = null;
    const checkBar = () => {
        if (opts.bar && step !== barStart && step - barStart !== opts.bar)
            throw new Error(`bar ${barNo} is ${step - barStart} steps, expected ${opts.bar}`);
        if (step !== barStart) barNo++;
        barStart = step;
    };
    for (const tok of expandRepeats(src).replace(/\|/g, " | ").split(/\s+/)) {
        if (!tok) continue;
        if (tok === "|") {
            checkBar();
            continue;
        }
        const m = /^([^:]+)(?::(\d+))?$/.exec(tok);
        if (!m) throw new Error(`bad token "${tok}"`);
        if (m[2] !== undefined) {
            len = Number(m[2]);
            if (!(len >= 1 && len <= 256)) throw new Error(`bad length in "${tok}"`);
        }
        const what = m[1]!;
        if (what === "r") {
            last = null;
        } else if (what === "~") {
            if (!last) throw new Error(`tie "${tok}" has no note before it`);
            last.len += len;
        } else if (opts.drums) {
            const hits = what.split("+");
            if (!hits.every((h) => h.length === 1 && DRUMS.includes(h))) throw new Error(`bad drum "${tok}"`);
            last = { step, len, drums: hits.join("") };
            events.push(last);
        } else {
            const freq = noteFreq(what);
            if (freq === null) throw new Error(`bad note "${tok}"`);
            last = { step, len, freq };
            events.push(last);
        }
        step += len;
    }
    checkBar();
    return { events, length: step };
}

export interface CompiledChannel {
    ch: Channel;
    length: number;
    /** Event starting at each step (sparse). */
    at: (NoteEv | undefined)[];
}

export interface CompiledTrack {
    bpm: number;
    bar: number;
    /** Loop length in steps. */
    length: number;
    channels: CompiledChannel[];
}

/** Parse and check a whole track. Throws with the channel number on any problem. */
export function compileTrack(t: Track): CompiledTrack {
    const bar = t.bar ?? 16;
    const channels = t.ch.map((ch, i) => {
        let p: ParsedSeq;
        try {
            p = parseSeq(ch.seq, { drums: ch.wave === "noise", bar });
        } catch (e) {
            throw new Error(`channel ${i}: ${(e as Error).message}`);
        }
        if (p.length === 0 || p.length % bar) throw new Error(`channel ${i}: ${p.length} steps is not whole bars`);
        const at: (NoteEv | undefined)[] = new Array(p.length);
        for (const e of p.events) at[e.step] = e;
        return { ch, length: p.length, at };
    });
    const length = Math.max(...channels.map((c) => c.length));
    for (const [i, c] of channels.entries())
        if (length % c.length) throw new Error(`channel ${i}: ${c.length} steps doesn't divide the loop (${length})`);
    return { bpm: t.bpm, bar, length, channels };
}

/** Seconds before the track loops (at tempo 1). */
export function trackSeconds(t: CompiledTrack): number {
    return (t.length * 60) / t.bpm / 4;
}

// ------------------------------------------------------------------ sequencer

const DEFAULT_VOL: Record<Wave, number> = { pulse: 0.07, tri: 0.18, noise: 0.12, bass: 0.12 };

/** Plays one compiled track on an AudioContext. Call pump() regularly (or let the browser helper do it). */
export class Sequencer {
    /** How far ahead (s) each pump() schedules. */
    lookahead = 0.35;
    /** Tempo multiplier (1 = the track's bpm). Takes effect from the next unscheduled step. */
    tempo = 1;
    /** Called for every scheduled note (tests, debugging). */
    onNote: ((ev: NoteEv, ch: number, time: number, dur: number) => void) | null = null;

    private song: CompiledTrack | null = null;
    private bus: GainNode | null = null;
    /** Channels with pump: true play through this; it dips on every kick. */
    private duck: GainNode | null = null;
    private step = 0;
    private next = 0;
    private waves = new Map<number, PeriodicWave>();
    private noise: AudioBuffer | null = null;

    constructor(
        private ac: BaseAudioContext,
        private out: AudioNode,
    ) {}

    get playing() {
        return !!this.song;
    }

    /** Start a track (fading in), replacing anything playing. */
    start(track: Track | CompiledTrack, volume = 0.5, at = this.ac.currentTime + 0.05) {
        this.stop(0.15);
        this.song = "channels" in track ? track : compileTrack(track);
        this.step = 0;
        this.next = at;
        const bus = this.ac.createGain();
        bus.gain.setValueAtTime(0, at);
        bus.gain.linearRampToValueAtTime(volume, at + 0.15);
        bus.connect(this.out);
        this.bus = bus;
        this.duck = this.song.channels.some((c) => c.ch.pump) ? this.ac.createGain() : null;
        this.duck?.connect(bus);
        this.pump();
    }

    /** Fade out and stop. Notes already queued fade with the bus, then it's disconnected. */
    stop(fade = 0.4) {
        const bus = this.bus;
        this.song = null;
        this.bus = null;
        this.duck = null; // still connected to the old bus, which fades and disconnects
        if (!bus) return;
        const now = this.ac.currentTime;
        bus.gain.cancelScheduledValues(now);
        bus.gain.setValueAtTime(bus.gain.value, now);
        bus.gain.linearRampToValueAtTime(0, now + fade);
        setTimeout(() => bus.disconnect(), fade * 1000 + 100);
    }

    setVolume(v: number) {
        if (!this.bus) return;
        const now = this.ac.currentTime;
        this.bus.gain.cancelScheduledValues(now);
        this.bus.gain.setValueAtTime(this.bus.gain.value, now);
        this.bus.gain.linearRampToValueAtTime(v, now + 0.1);
    }

    /** Queue every step that starts before currentTime + lookahead. Returns the number of notes queued. */
    pump(): number {
        const song = this.song;
        if (!song) return 0;
        const now = this.ac.currentTime;
        // Fell behind (tab was hidden / timer starved): skip ahead instead of a burst of late notes.
        if (this.next < now - 0.05) this.next = now + 0.02;
        let n = 0;
        while (this.next < now + this.lookahead) {
            const stepDur = 60 / (song.bpm * Math.max(0.25, this.tempo)) / 4;
            for (const [i, c] of song.channels.entries()) {
                const ev = c.at[this.step % c.length];
                if (!ev) continue;
                const dur = ev.len * stepDur;
                this.voice(c.ch, ev, this.next, dur);
                this.onNote?.(ev, i, this.next, dur);
                n++;
            }
            this.next += stepDur;
            this.step = (this.step + 1) % song.length;
        }
        return n;
    }

    private pulseWave(duty: number): PeriodicWave | null {
        if (typeof this.ac.createPeriodicWave !== "function") return null;
        let w = this.waves.get(duty);
        if (!w) {
            const n = 32;
            const real = new Float32Array(n);
            const imag = new Float32Array(n);
            for (let k = 1; k < n; k++) {
                // Fourier series of a pulse wave with the given duty cycle.
                real[k] = (2 / (k * Math.PI)) * Math.sin(2 * Math.PI * k * duty);
                imag[k] = (2 / (k * Math.PI)) * (1 - Math.cos(2 * Math.PI * k * duty));
            }
            w = this.ac.createPeriodicWave(real, imag);
            this.waves.set(duty, w);
        }
        return w;
    }

    private voice(ch: Channel, ev: NoteEv, t: number, dur: number) {
        const ac = this.ac;
        const vol = ch.vol ?? DEFAULT_VOL[ch.wave];
        if (ch.wave === "noise") {
            for (const d of ev.drums ?? "") this.drum(d, t, vol);
            return;
        }
        const env = ch.env ?? "hold";
        const len = Math.max(0.03, dur * (ch.gate ?? (env === "pad" ? 1 : 0.9)));
        const dest = ch.pump && this.duck ? this.duck : this.bus!;
        if (ch.wave === "bass") return this.bass(ev.freq ?? 110, t, len, vol, dest);
        const osc = ac.createOscillator();
        if (ch.wave === "tri") osc.type = "triangle";
        else {
            const w = this.pulseWave(ch.duty ?? 0.25);
            if (w) osc.setPeriodicWave(w);
            else osc.type = "square";
        }
        osc.frequency.setValueAtTime(ev.freq ?? 440, t);
        const g = ac.createGain();
        const gv = g.gain;
        gv.setValueAtTime(0, t);
        let end = t + len;
        if (env === "pad") {
            gv.linearRampToValueAtTime(vol, t + Math.min(0.25, len / 3));
            gv.setValueAtTime(vol, end);
            end += 0.15;
        } else {
            gv.linearRampToValueAtTime(vol, t + 0.005);
            if (env === "pluck") gv.exponentialRampToValueAtTime(vol * 0.15, end);
            else gv.setValueAtTime(vol, end);
            end += 0.03;
        }
        gv.linearRampToValueAtTime(0, end);
        osc.connect(g).connect(dest);
        osc.start(t);
        osc.stop(end + 0.01);
    }

    /** Sawtooth through a resonant low-pass that snaps shut (the "wow" of a funky synth bass), plus a sine for weight. */
    private bass(freq: number, t: number, len: number, vol: number, dest: AudioNode) {
        const ac = this.ac;
        const end = t + len;
        const saw = ac.createOscillator();
        saw.type = "sawtooth";
        saw.frequency.setValueAtTime(freq, t);
        const sub = ac.createOscillator();
        sub.type = "sine";
        sub.frequency.setValueAtTime(freq, t);
        const f = ac.createBiquadFilter();
        f.type = "lowpass";
        f.Q?.setValueAtTime(7, t);
        f.frequency.setValueAtTime(Math.min(4000, freq * 30), t);
        f.frequency.exponentialRampToValueAtTime(Math.max(120, freq * 2.5), t + Math.min(0.18, len));
        const g = ac.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.004);
        g.gain.setValueAtTime(vol, end);
        g.gain.linearRampToValueAtTime(0, end + 0.03);
        const sg = ac.createGain();
        sg.gain.setValueAtTime(0.9, t);
        saw.connect(f).connect(g);
        sub.connect(sg).connect(g);
        g.connect(dest);
        for (const o of [saw, sub]) {
            o.start(t);
            o.stop(end + 0.04);
        }
    }

    private noiseBuf(): AudioBuffer {
        if (!this.noise) {
            const ac = this.ac;
            this.noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
            const d = this.noise.getChannelData(0);
            for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        return this.noise;
    }

    private drum(d: string, t: number, vol: number) {
        const ac = this.ac;
        const g = ac.createGain();
        g.connect(this.bus!);
        if ((d === "k" || d === "K") && this.duck) {
            // Sidechain pump: pumped channels drop on the kick and swell back before the next beat.
            const dg = this.duck.gain;
            dg.setValueAtTime(0.25, t);
            dg.linearRampToValueAtTime(1, t + 0.25);
        }
        if (d === "K") {
            // Big dance kick: a deep, longer pitch drop plus a short click so it cuts through on phone speakers.
            const osc = ac.createOscillator();
            osc.type = "sine";
            osc.frequency.setValueAtTime(190, t);
            osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
            g.gain.setValueAtTime(vol * 2.6, t);
            g.gain.setValueAtTime(vol * 2.6, t + 0.05);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
            osc.connect(g);
            osc.start(t);
            osc.stop(t + 0.31);
            this.noiseHit("highpass", 3000, 0.015, vol * 0.8, t);
            return;
        }
        if (d === "c") {
            // Clap: three quick noise bursts then a short tail.
            for (const [dt, v, len] of [[0, 0.7, 0.012], [0.011, 0.7, 0.012], [0.022, 1.1, 0.15]] as const) this.noiseHit("bandpass", 1300, len, vol * v, t + dt);
            g.disconnect();
            return;
        }
        if (d === "k" || d === "t" || d === "m") {
            // Kick and toms: a quick sine pitch drop.
            const [f0, f1, len, v] = d === "k" ? [150, 45, 0.14, 1.6] : d === "t" ? [120, 55, 0.35, 1.8] : [210, 120, 0.2, 1.3];
            const osc = ac.createOscillator();
            osc.type = "sine";
            osc.frequency.setValueAtTime(f0, t);
            osc.frequency.exponentialRampToValueAtTime(f1, t + len);
            g.gain.setValueAtTime(vol * v, t);
            g.gain.exponentialRampToValueAtTime(0.001, t + len);
            osc.connect(g);
            osc.start(t);
            osc.stop(t + len + 0.01);
            return;
        }
        // Snare and hats: filtered noise bursts.
        const [type, freq, len, v]: [BiquadFilterType, number, number, number] =
            d === "s" ? ["bandpass", 1800, 0.13, 1] : d === "h" ? ["highpass", 7000, 0.04, 0.5] : ["highpass", 6000, 0.2, 0.45];
        const src = ac.createBufferSource();
        src.buffer = this.noiseBuf();
        const f = ac.createBiquadFilter();
        f.type = type;
        f.frequency.setValueAtTime(freq, t);
        g.gain.setValueAtTime(vol * v, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + len);
        src.connect(f).connect(g);
        // Random offset so repeated hits don't sound identical.
        src.start(t, Math.random() * 0.5);
        src.stop(t + len + 0.01);
    }

    private noiseHit(type: BiquadFilterType, freq: number, len: number, v: number, t: number) {
        const ac = this.ac;
        const g = ac.createGain();
        g.connect(this.bus!);
        const src = ac.createBufferSource();
        src.buffer = this.noiseBuf();
        const f = ac.createBiquadFilter();
        f.type = type;
        f.frequency.setValueAtTime(freq, t);
        g.gain.setValueAtTime(v, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + len);
        src.connect(f).connect(g);
        src.start(t, Math.random() * 0.5);
        src.stop(t + len + 0.01);
    }
}

// ------------------------------------------------------------------ browser helper
// One music player per page, sharing shared/audio.ts's AudioContext. Starts once the
// first user gesture unlocks audio; until then the wanted track is remembered.

const VOLUME = 0.5;
let seq: Sequencer | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let enabled = true;
let wantId: string | null = null;
let playingId: string | null = null;
let tempo = 1;

onAudioUnlock((ac) => {
    seq = new Sequencer(ac, ac.destination);
    seq.tempo = tempo;
    sync(false);
});

function sync(restart: boolean) {
    if (!seq) return;
    const track = wantId ? tracks[wantId] : undefined;
    if (!enabled || !track) {
        if (seq.playing) seq.stop();
        playingId = null;
        if (timer) clearInterval(timer);
        timer = null;
        return;
    }
    if (restart || playingId !== wantId || !seq.playing) {
        seq.tempo = tempo;
        seq.start(track, VOLUME);
        playingId = wantId;
    }
    if (!timer) timer = setInterval(() => seq?.pump(), 100);
}

/** Play the music for a game (keeps playing if it already is, unless restart). Unknown ids are silent. */
export function playMusic(gameId: string | null | undefined, opts: { restart?: boolean } = {}) {
    wantId = gameId ?? null;
    if (opts.restart) tempo = 1;
    sync(!!opts.restart);
}

/** Fade the music out. */
export function stopMusic() {
    wantId = null;
    sync(false);
}

/** Turn music on or off (remembers what should be playing). */
export function setMusicEnabled(on: boolean) {
    enabled = on;
    sync(false);
}

export function musicEnabled() {
    return enabled;
}

/** Speed the music up or down (1 = normal). */
export function setMusicTempo(mult: number) {
    tempo = mult;
    if (seq) seq.tempo = mult;
}
