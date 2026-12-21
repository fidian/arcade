// Game registry. Add new games here; the picker shows them in this order.
import type { Game } from "../types";
import { blob } from "./blob/index";
import { blocks } from "./blocks/index";
import { ctf } from "./ctf/index";
import { dash } from "./dash/index";
import { defense } from "./defense/index";
import { hopper } from "./hopper/index";
import { maze } from "./maze/index";
import { memory } from "./memory/index";
import { merge } from "./merge/index";
import { moba } from "./moba/index";
import { runner } from "./runner/index";
import { snake } from "./snake/index";
import { space } from "./space/index";
import { sumo } from "./sumo/index";
import { territory } from "./territory/index";
import { tower } from "./tower/index";
import { trails } from "./trails/index";
import { blast } from "./blast/index";
import { desert } from "./desert/index";
import { flap } from "./flap/index";
import { fleet } from "./fleet/index";
import { garden } from "./garden/index";
import { keys } from "./keys/index";
import { racer } from "./racer/index";
import { raid } from "./raid/index";
import { slice } from "./slice/index";

export const games: Game[] = [blocks, maze, runner, merge, memory, defense, dash, flap, desert, slice, keys, garden, hopper, snake, blob, trails, territory, sumo, blast, racer, space, ctf, moba, tower, fleet, raid];

export function getGame(id: string): Game | undefined {
    return games.find((g) => g.id === id);
}
