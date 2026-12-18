// Solo mode: no server involved. Pick any solo game, play it right away, restart or go back.
import { play, setMuted, shellSounds, unlockAudio, muted } from "../shared/audio";
import { cleanAvatar, type Avatar } from "../shared/avatar";
import { games } from "../shared/games/index";
import { randomSeed } from "../shared/rng";
import type { SoloGame } from "../shared/types";
import { InputLayer } from "./input";
import { fitSquare, sizeCanvas } from "./viewport";

(window as any).__arcadeStarted = true;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("cv");
const ctx = canvas.getContext("2d")!;
const overlay = $("overlay");
fitSquare($("stage"), $("square"), canvas, ctx);

const soloGames = games.filter((g): g is SoloGame => g.kind === "solo");
const input = new InputLayer(canvas);
input.enabled = false;

let game: SoloGame | undefined;
let state: unknown = null;
let overShown = false;
/** The badge picked when joining a group on this device, if any: games draw the player with it. */
let av: Avatar | undefined;
try {
    av = cleanAvatar(JSON.parse(localStorage.getItem("arcade.avatar") ?? "null"));
} catch {}

const bestKey = (id: string) => `arcade.best.${id}`;
const best = (id: string) => Number(localStorage.getItem(bestKey(id))) || 0;

// ------------------------------------------------------------------ picker

const grid = $("soloGrid");
for (const g of soloGames) {
    const b = document.createElement("button");
    b.title = g.label;
    const c = document.createElement("canvas");
    b.append(c);
    b.onclick = () => start(g);
    grid.append(b);
    const pctx = sizeCanvas(c, 240);
    c.style.width = c.style.height = "";
    try {
        g.render(pctx, g.preview(), { t: 0, me: null, tile: false });
    } catch (err) {
        console.error(`preview failed for ${g.id}`, err);
    }
}

function showPicker() {
    game = undefined;
    state = null;
    input.enabled = false;
    $("pickScreen").hidden = false;
    $("game").hidden = true;
    history.replaceState(null, "", "/solo");
}

/** Start (or restart) a game: straight into play, no practice or countdown. */
function start(g: SoloGame) {
    unlockAudio();
    game = g;
    state = g.init(randomSeed());
    overShown = false;
    $("pickScreen").hidden = true;
    $("game").hidden = false;
    $("help").textContent = g.help;
    $("best").textContent = String(best(g.id));
    setOverlay("");
    input.enabled = true;
    play(shellSounds, "go");
    history.replaceState(null, "", `/solo#${g.id}`);
}

function restart() {
    if (game) start(game);
}

// ------------------------------------------------------------------ controls

input.onInput((e) => {
    if (game && state && !game.over(state)) game.input(state, e);
});

$("gamesBtn").onclick = showPicker;
$("restartBtn").onclick = restart;
$("soundBtn").onclick = () => {
    setMuted(!muted);
    $("soundBtn").textContent = muted ? "🔇" : "🔊";
};
$("fsBtn").onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
};
overlay.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "again") restart();
    if (act === "games") showPicker();
});
window.addEventListener("keydown", (e) => {
    if (!game || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") showPicker();
    else if (e.key === "r" || e.key === "R") restart();
    else if (e.key === "Enter" && state && game.over(state)) restart();
});

function setOverlay(html: string) {
    if (overlay.innerHTML !== html) overlay.innerHTML = html;
    overlay.hidden = !html;
}

// ------------------------------------------------------------------ loop

let last = performance.now();
function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = Math.min(50, now - last);
    last = now;
    if (!game || !state) return;
    const over = game.over(state);
    if (!over) game.step(state, dt);
    for (const f of game.fx(state)) play(game.sounds, f.s);
    const score = game.score(state);
    $("score").textContent = String(score);
    game.render(ctx, game.view(state), { t: now, me: null, tile: false, av });
    if (game.over(state) && !overShown) {
        overShown = true;
        const prev = best(game.id);
        const record = score > prev;
        if (record) localStorage.setItem(bestKey(game.id), String(score));
        $("best").textContent = String(Math.max(prev, score));
        play(shellSounds, record ? "fanfare" : "over");
        setOverlay(
            `<div class="panel ui"><h2>GAME OVER</h2><p class="big">${score}</p><p>${record ? "NEW BEST!" : `Best: ${prev}`}</p>` +
                `<div class="row2"><button class="big" data-act="again">Play again</button><button class="big alt" data-act="games">Games</button></div></div>`,
        );
    }
}
requestAnimationFrame(frame);

// Deep link: /solo#blocks starts that game.
const want = soloGames.find((g) => g.id === location.hash.slice(1));
if (want) start(want);
