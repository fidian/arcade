// Tiny WebAudio synth for 8-bit style sound effects. No audio files needed (works offline).
import type { SoundTable, Tone } from "./types";

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
export let muted = false;

export function setMuted(m: boolean) {
    muted = m;
}

const unlockHooks: ((ctx: AudioContext) => void)[] = [];

/** The shared AudioContext, once a user gesture has created it (music reuses it). */
export function audioContext(): AudioContext | null {
    return ctx;
}

/** Run fn with the AudioContext as soon as it exists (right away if it already does). */
export function onAudioUnlock(fn: (ctx: AudioContext) => void) {
    if (ctx) fn(ctx);
    else unlockHooks.push(fn);
}

/** Must be called from a user gesture (tap / key) to unlock audio on phones. */
export function unlockAudio() {
    if (!ctx) {
        const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
        if (!AC) return;
        ctx = new AC() as AudioContext;
        master = ctx.createGain();
        master.gain.value = 0.6;
        master.connect(ctx.destination);
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        for (const fn of unlockHooks.splice(0)) fn(ctx);
    }
    if (ctx.state === "suspended") ctx.resume();
}

function playTone(t: Tone, start: number) {
    if (!ctx || !master) return;
    const at = start + (t.at ?? 0);
    const gain = ctx.createGain();
    const vol = t.v ?? 0.2;
    gain.gain.setValueAtTime(vol, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + t.d);
    gain.connect(master);
    if (t.noise) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(t.f, at);
        if (t.to) filter.frequency.exponentialRampToValueAtTime(t.to, at + t.d);
        src.connect(filter).connect(gain);
        src.start(at);
        src.stop(at + t.d);
    } else {
        const osc = ctx.createOscillator();
        osc.type = t.w ?? "square";
        osc.frequency.setValueAtTime(t.f, at);
        if (t.to) osc.frequency.exponentialRampToValueAtTime(Math.max(1, t.to), at + t.d);
        osc.connect(gain);
        osc.start(at);
        osc.stop(at + t.d + 0.02);
    }
}

export function play(table: SoundTable, name: string) {
    if (muted || !ctx) return;
    const tones = table[name];
    if (!tones) return;
    const now = ctx.currentTime + 0.01;
    for (const t of tones) playTone(t, now);
}

/** Sounds shared by the shell (countdown, results). */
export const shellSounds: SoundTable = {
    tick: [{ f: 660, d: 0.12, v: 0.25 }],
    go: [
        { f: 880, d: 0.1, v: 0.25 },
        { f: 1320, d: 0.3, v: 0.25, at: 0.1 },
    ],
    over: [
        { f: 440, to: 110, d: 0.6, w: "sawtooth", v: 0.2 },
    ],
    fanfare: [
        { f: 523, d: 0.12 },
        { f: 659, d: 0.12, at: 0.12 },
        { f: 784, d: 0.12, at: 0.24 },
        { f: 1047, d: 0.4, at: 0.36 },
    ],
};
