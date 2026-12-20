// View check for the "flap" solo game (see shared/games/flap/index.ts, FlapView).
import { DEATH_MS, FALL_MAX, FLAP_V, GY, MAX_COLS, R, SCORE_MAX, XMAX } from "../../shared/games/flap/index";
import { arr, int, obj } from "../schema";

export const schema = obj({
    sd: int(0, 0xffffffff),
    x: int(0, XMAX),
    y: int(R, GY - R),
    v: int(FLAP_V, FALL_MAX),
    s: int(0, SCORE_MAX),
    dt: int(0, DEATH_MS),
    gc: int(-1, MAX_COLS - 1),
    gh: arr(int(0, XMAX), 3),
});
