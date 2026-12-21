// View check for the "garden" solo game (see shared/games/garden/index.ts, GardenSoloView).
import { WAVES } from "../../shared/games/garden/index";
import { SCORE, arr, int, obj, str } from "../schema";

const W = WAVES.length;

export const schema = obj({
    R: int(5, 10), // rows
    w: int(0, W),
    W: int(0, W),
    big: int(0, 1),
    an: int(-1, 25), // announcement age, tenths
    at: int(0, 4), // headline pest type
    nw: int(-1, 60), // seconds to the next wave
    bd: int(0, 5), // beds left
    bh: int(-1, 7),
    ph: int(1, 2),
    won: int(0, 1),
    cap: int(3, 30),
    // 2 chars per cell: [type*4 + state][owner: "0" = this player, "~" = nobody]; ".." empty.
    g: str(/^(?:[A-P][0~]|\.\.){45,90}$/),
    P: arr(arr(SCORE, 6), 1), // [cursor, card, energy, cooldowns, score, cells held]
    e: arr(int(-50, 990), 4 * 200), // pests [x*100, row, code, hp tenths]
    b: arr(int(-100, 1300), 2 * 400), // peas [x*100, row]
    x: arr(int(-100, 1300), 4 * 200), // bursts [x*100, row, kind, age tenths]
});
