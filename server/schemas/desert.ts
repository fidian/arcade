// View check for the desert runner (see shared/games/desert/index.ts).
import { bool, int, obj } from "../schema";

export const schema = obj({
    sd: int(0, 0xffffffff), // seed
    d: int(0, 4_000_000), // distance px (XMAX)
    y: int(0, 400), // feet height px (YMAX)
    k: bool, // ducking
    v: int(460, 900), // speed px/s (V0..VMAX)
    s: int(0, 100_000), // score = distance / 40
    dt: int(0, 1000), // ms since the crash (DEATH_MS)
});
