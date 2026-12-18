// Small deterministic PRNG (mulberry32). Same seed => same sequence on every device.
export class Rng {
    private s: number;

    constructor(seed: number) {
        this.s = seed >>> 0 || 0x9e3779b9;
    }

    /** Float in [0, 1). */
    next(): number {
        let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    /** Integer in [0, n). */
    int(n: number): number {
        return Math.floor(this.next() * n);
    }

    /** Float in [a, b). */
    range(a: number, b: number): number {
        return a + this.next() * (b - a);
    }

    pick<T>(arr: readonly T[]): T {
        return arr[this.int(arr.length)]!;
    }

    shuffle<T>(arr: T[]): T[] {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = this.int(i + 1);
            [arr[i], arr[j]] = [arr[j]!, arr[i]!];
        }
        return arr;
    }

    /** Serializable state so a game state can be cloned/restored. */
    get state(): number {
        return this.s;
    }

    set state(v: number) {
        this.s = v >>> 0;
    }
}

export function randomSeed(): number {
    return (Math.random() * 0xffffffff) >>> 0;
}
