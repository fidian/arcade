// Track geometry for the kart racer. Each track is a closed Catmull-Rom spline through a
// few control points, resampled into evenly spaced centre-line samples. Everything else
// (checkpoints, item boxes, boost pads, start grid) is derived from those samples, so the
// server and every client compute identical geometry from just the track index.

export interface TrackDef {
    /** Internal name (code only). */
    name: string;
    /** Control points of the closed centre line, world units, driven in this order. */
    pts: [number, number][];
    /** Half width of the asphalt. */
    hw: number;
    /** Control point the start line follows (midway to the next one). Default: longest stretch. */
    start?: number;
    /** Item box rows: fraction of the lap. */
    boxes: number[];
    /** Boost pads: [fraction of the lap, lateral offset]. */
    pads: [number, number][];
    /** Colors: scenery, grass, asphalt, barrier. */
    pal: [string, string, string, string];
}

/** Grass strip between the asphalt edge and the barrier. */
export const GRASS = 58;
/** Centre-line sample spacing target (world units). */
const SPACING = 16;
/** Checkpoints per lap (the start line is checkpoint 0). */
export const CPS = 8;
/** Lateral offsets of the boxes in an item-box row. */
export const BOX_LAT = [-63, -21, 21, 63];

export const TRACKS: TrackDef[] = [
    {
        name: "meadow oval",
        pts: [
            [420, 620],
            [1100, 430],
            [1800, 520],
            [2120, 900],
            [2030, 1500],
            [1650, 1720],
            [1250, 1500],
            [850, 1820],
            [420, 1700],
            [300, 1150],
        ],
        hw: 100,
        start: 1,
        boxes: [0.27, 0.66],
        pads: [
            [0.12, 0],
            [0.5, -40],
            [0.85, 40],
        ],
        pal: ["#0d2a1c", "#2f8a45", "#3d4258", "#ffcf3f"],
    },
    {
        name: "canyon hook",
        pts: [
            [400, 420],
            [1250, 360],
            [2000, 480],
            [2140, 1000],
            [1720, 1220],
            [1320, 1000],
            [940, 1160],
            [1040, 1600],
            [1700, 1700],
            [2130, 1990],
            [1600, 2250],
            [700, 2180],
            [330, 1650],
            [360, 900],
        ],
        hw: 98,
        boxes: [0.2, 0.52, 0.8],
        pads: [
            [0.08, 0],
            [0.38, 30],
            [0.68, -30],
        ],
        pal: ["#2a1610", "#b8743b", "#4a3f4a", "#7fe0ff"],
    },
    {
        name: "lake zigzag",
        pts: [
            [380, 400],
            [820, 320],
            [1200, 860],
            [1580, 320],
            [2050, 420],
            [2150, 1000],
            [1800, 1350],
            [2100, 1800],
            [1800, 2180],
            [1100, 2150],
            [700, 1800],
            [350, 1900],
            [250, 1200],
        ],
        hw: 100,
        boxes: [0.15, 0.48, 0.75],
        pads: [
            [0.04, 0],
            [0.33, 0],
            [0.62, 35],
            [0.9, -35],
        ],
        pal: ["#0b1d38", "#2e7d6b", "#3a3d55", "#ff6ad5"],
    },
    {
        name: "snow triangle",
        pts: [
            [600, 450],
            [1400, 380],
            [2100, 500],
            [2050, 950],
            [1430, 1340],
            [1900, 1750],
            [1750, 2150],
            [1000, 2150],
            [450, 1900],
            [700, 1450],
            [320, 1000],
        ],
        hw: 104,
        boxes: [0.22, 0.55, 0.82],
        pads: [
            [0.1, 0],
            [0.42, -35],
            [0.7, 35],
        ],
        pal: ["#14203a", "#dfe9f5", "#3c4560", "#ff7a3d"],
    },
];

export interface Box {
    x: number;
    y: number;
}

export interface Pad {
    x: number;
    y: number;
    a: number;
    /** Sample index of the pad centre and its lateral offset. */
    i: number;
    lat: number;
}

export interface Geo {
    def: TrackDef;
    n: number;
    /** Actual spacing between samples (world units). */
    sp: number;
    /** Lap length in world units. */
    len: number;
    x: Float64Array;
    y: Float64Array;
    tx: Float64Array;
    ty: Float64Array;
    hw: number;
    /** Lateral distance of the barrier from the centre line. */
    wall: number;
    /** Sample index of each checkpoint (cps[0] = 0 = start line). */
    cps: number[];
    boxes: Box[];
    pads: Pad[];
    /** Bounding box incl. barrier: minX, minY, maxX, maxY. */
    bb: [number, number, number, number];
    /** Coarse centre line for minimaps: flat x, y. */
    coarse: number[];
}

function catmull(p0: number, p1: number, p2: number, p3: number, t: number) {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function build(def: TrackDef): Geo {
    const P = def.pts;
    const m = P.length;
    // Dense sampling of the spline.
    const dx: number[] = [];
    const dy: number[] = [];
    const SUBS = 40;
    for (let i = 0; i < m; i++) {
        const a = P[(i - 1 + m) % m]!;
        const b = P[i]!;
        const c = P[(i + 1) % m]!;
        const d = P[(i + 2) % m]!;
        for (let k = 0; k < SUBS; k++) {
            const t = k / SUBS;
            dx.push(catmull(a[0], b[0], c[0], d[0], t));
            dy.push(catmull(a[1], b[1], c[1], d[1], t));
        }
    }
    // Start line: the middle of the longest stretch between control points, so the grid
    // lines up on a straight.
    let longest = 0;
    let li = 0;
    for (let i = 0; i < m; i++) {
        const a = P[i]!;
        const b = P[(i + 1) % m]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l > longest) {
            longest = l;
            li = i;
        }
    }
    if (def.start !== undefined) li = def.start % m;
    const off = li * SUBS + SUBS / 2;
    dx.push(...dx.splice(0, off));
    dy.push(...dy.splice(0, off));
    const dn = dx.length;
    const cum = new Float64Array(dn + 1);
    for (let i = 0; i < dn; i++) {
        const j = (i + 1) % dn;
        cum[i + 1] = cum[i]! + Math.hypot(dx[j]! - dx[i]!, dy[j]! - dy[i]!);
    }
    const total = cum[dn]!;
    const n = Math.max(16, Math.round(total / SPACING));
    const sp = total / n;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) {
        const s = i * sp;
        while (k < dn - 1 && cum[k + 1]! < s) k++;
        const seg = cum[k + 1]! - cum[k]! || 1;
        const f = (s - cum[k]!) / seg;
        const j = (k + 1) % dn;
        x[i] = dx[k]! + (dx[j]! - dx[k]!) * f;
        y[i] = dy[k]! + (dy[j]! - dy[k]!) * f;
    }
    const tx = new Float64Array(n);
    const ty = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const a = (i - 1 + n) % n;
        const b = (i + 1) % n;
        const ex = x[b]! - x[a]!;
        const ey = y[b]! - y[a]!;
        const l = Math.hypot(ex, ey) || 1;
        tx[i] = ex / l;
        ty[i] = ey / l;
    }
    const wall = def.hw + GRASS;
    const at = (frac: number, lat: number) => {
        const i = ((Math.round(frac * n) % n) + n) % n;
        return { i, x: x[i]! - ty[i]! * lat, y: y[i]! + tx[i]! * lat, a: Math.atan2(ty[i]!, tx[i]!) };
    };
    const boxes: Box[] = [];
    for (const f of def.boxes) for (const lat of BOX_LAT) boxes.push({ x: at(f, lat).x, y: at(f, lat).y });
    const pads: Pad[] = def.pads.map(([f, lat]) => {
        const p = at(f, lat);
        return { x: p.x, y: p.y, a: p.a, i: p.i, lat };
    });
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
        x0 = Math.min(x0, x[i]!);
        y0 = Math.min(y0, y[i]!);
        x1 = Math.max(x1, x[i]!);
        y1 = Math.max(y1, y[i]!);
    }
    const coarse: number[] = [];
    for (let i = 0; i < n; i += 4) coarse.push(Math.round(x[i]!), Math.round(y[i]!));
    return {
        def,
        n,
        sp,
        len: total,
        x,
        y,
        tx,
        ty,
        hw: def.hw,
        wall,
        cps: Array.from({ length: CPS }, (_, c) => Math.round((c * n) / CPS)),
        boxes,
        pads,
        bb: [x0 - wall - 20, y0 - wall - 20, x1 + wall + 20, y1 + wall + 20],
        coarse,
    };
}

const cache: (Geo | undefined)[] = [];

/** Geometry of track i (clamped to a valid index). Cached. */
export function geo(i: number): Geo {
    const k = Number.isFinite(i) ? Math.max(0, Math.min(TRACKS.length - 1, Math.floor(i))) : 0;
    return (cache[k] ??= build(TRACKS[k]!));
}

export interface Loc {
    /** Nearest sample. */
    i: number;
    /** Fractional sample position along the lap, [0, n). */
    f: number;
    /** Signed distance from the centre line (positive = right of travel direction). */
    lat: number;
}

/** Window (samples each way) searched around the hint before a full search. */
const WIN = 14;

/** Find the centre-line position nearest to (x, y), searching near `hint` first. */
export function locate(g: Geo, x: number, y: number, hint: number, out: Loc): Loc {
    const n = g.n;
    let best = -1;
    let bd = Infinity;
    let edge = false;
    const h = ((Math.floor(hint) % n) + n) % n;
    for (let k = -WIN; k <= WIN; k++) {
        const j = (h + k + n) % n;
        const ex = x - g.x[j]!;
        const ey = y - g.y[j]!;
        const d = ex * ex + ey * ey;
        if (d < bd) {
            bd = d;
            best = j;
            edge = k === -WIN || k === WIN;
        }
    }
    if (edge || bd > g.wall * g.wall * 4) {
        for (let j = 0; j < n; j++) {
            const ex = x - g.x[j]!;
            const ey = y - g.y[j]!;
            const d = ex * ex + ey * ey;
            if (d < bd) {
                bd = d;
                best = j;
            }
        }
    }
    const ex = x - g.x[best]!;
    const ey = y - g.y[best]!;
    const along = ex * g.tx[best]! + ey * g.ty[best]!;
    out.i = best;
    out.f = (((best + along / g.sp) % n) + n) % n;
    out.lat = -ex * g.ty[best]! + ey * g.tx[best]!;
    return out;
}
