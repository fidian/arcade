// View check for "keys" (see shared/games/keys/index.ts, KeysView).
import { SCORE, arr, int, obj } from "../schema";

export const schema = obj({
    sg: int(0, 3),
    lp: int(0, 9999),
    st: int(-4000, 60000),
    // up to 24 tiles x (lane 0..3, ms to the line -300..1600, hold ms 0..4000, state 0..2)
    n: arr(int(-300, 4000), 96),
    hp: int(0, 100),
    c: int(0, 1e6),
    s: SCORE,
    j: int(0, 4),
    jl: int(0, 3),
    jt: int(0, 600),
    k: int(0, 15),
});
