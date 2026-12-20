// View check for the "slice" solo game (shared/games/slice). Flat arrays of rounded ints.
import { arr, bool, int, obj, SCORE } from "../schema";

export const schema = obj({
    f: arr(int(-300, 1400), 16 * 5), // fruit: [kind 0..8, x, y, rot 0..359, hp 0..4]
    c: arr(int(-3000, 3000), 8 * 7), // cuts: [kind 0..9, x, y, angle, age ms 0..1000, vx, vy]
    b: arr(int(-100, 1100), 8 * 2), // blade trail points
    cu: arr(int(0, 1000), 3), // keyboard cursor [x, y, sharp]
    l: int(0, 3),
    s: SCORE,
    w: int(0, 9999),
    fr: int(0, 4000),
    p: arr(int(0, 1000), 4), // combo popup [count, x, y, age ms]
    m: arr(int(0, 1000), 3 * 2), // misses [x, age ms]
    x: arr(int(-300, 1400), 2), // bomb blast [x, y]
    o: bool,
});
