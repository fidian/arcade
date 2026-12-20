import { play, shellSounds, unlockAudio } from "../shared/audio";
import { avatarImg, type Avatar } from "../shared/avatar";
import { games, getGame } from "../shared/games/index";
import { musicEnabled, playMusic, setMusicEnabled, stopMusic } from "../shared/music";
import type { HostCmd, PhaseInfo, PlayerInfo, ResultRow, ServerMsg } from "../shared/protocol";
import type { ArenaGame, Game } from "../shared/types";
import { Net } from "./net";
import { sizeCanvas } from "./viewport";
import { fitText } from "./fit";
import { ArenaSync } from "./arena";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const net = new Net("host");
// The site address must stay on one line: "arcade.example.com" wrapping its last letter reads wrong.
fitText(document.getElementById("urlBig")!, 52, 14);
fitText(document.getElementById("urlSmall")!, 20, 8);

// The host screen keeps its group across reloads (code + secret key in this browser).
const HOST_KEY = "arcade.host";
function savedHost(): { code?: string; key?: string } {
    try {
        const o = JSON.parse(localStorage.getItem(HOST_KEY) ?? "{}");
        return { code: typeof o.code === "string" ? o.code : undefined, key: typeof o.key === "string" ? o.key : undefined };
    } catch {
        return {};
    }
}
let hosting = false;
net.onStatus((up) => {
    if (up) {
        hosting = false;
        net.send({ t: "host", cmd: "open", ...savedHost() });
    }
});
net.onEnd((c) => {
    // 4004: the group was closed (idle too long); start a fresh one.
    if (c === 4004) {
        localStorage.removeItem(HOST_KEY);
        location.reload();
    } else if (c === 4005) showError("This group is now open in another window. Reload to take it back.");
    else if (c !== 4002) showError("The connection to the server was dropped. Reload the page to continue.");
    // 4002: the server already explained why (shown from its error message).
});
function showError(msg: string) {
    $("hostMsg").textContent = msg;
}
let phase: PhaseInfo = { phase: "lobby", gameId: null, seed: 0, round: 0, startAt: 0, endsAt: 0, participants: [], locked: false };
let roster: PlayerInfo[] = [];
let results: ResultRow[] = [];
let game: Game | undefined;
let pickerOpen = false;
let lastCount = "";
let dismissedRound = -1;

const soloViews = new Map<string, unknown>();
let arenaView: any = null;
const arena = new ArenaSync();
let arenaStatic: unknown = undefined;

function cmd(c: HostCmd) {
    net.send({ t: "host", ...c });
}

// ------------------------------------------------------------------ messages

net.on((msg: ServerMsg) => {
    switch (msg.t) {
        case "hosting":
            hosting = true;
            localStorage.setItem(HOST_KEY, JSON.stringify({ code: msg.code, key: msg.key }));
            showError("");
            break;
        case "error":
            showError(msg.msg);
            break;
        case "join": {
            $("qrSmall").innerHTML = msg.qrSvg;
            $("qrBig").innerHTML = msg.qrSvg;
            const site = msg.url.replace(/^https?:\/\//, "").replace(/\/[A-Z]+$/, "");
            $("codeSmall").textContent = $("codeBig").textContent = msg.code;
            $("urlSmall").textContent = $("urlBig").textContent = site;
            document.title = `Arcade host · ${msg.code}`;
            const sel = $<HTMLSelectElement>("addr");
            sel.hidden = msg.addresses.length === 0;
            sel.innerHTML = "";
            const host = new URL(msg.url).hostname;
            const addrs = [...new Set([host, ...msg.addresses])];
            for (const a of addrs) {
                const o = document.createElement("option");
                o.value = a;
                o.textContent = a;
                o.selected = a === host;
                sel.append(o);
            }
            break;
        }
        case "phase": {
            const prevGame = phase.gameId;
            phase = msg;
            game = msg.gameId ? getGame(msg.gameId) : undefined;
            if (msg.gameId !== prevGame) {
                arenaView = null;
                arenaStatic = undefined;
                arena.reset();
                soloViews.clear();
            }
            if (msg.phase !== "demo") pickerOpen = false;
            if (msg.phase === "results") play(shellSounds, "fanfare");
            if (msg.phase !== "results") results = [];
            layout();
            syncMusic();
            break;
        }
        case "roster":
            roster = msg.players;
            renderBoard();
            syncTiles();
            break;
        case "results":
            results = msg.rows;
            break;
        case "tile":
            soloViews.set(msg.id, msg.v);
            soloVer.set(msg.id, (soloVer.get(msg.id) ?? 0) + 1);
            break;
        case "arena": {
            const r = arena.apply(msg, game);
            arenaStatic = arena.staticData;
            if (r.changed) {
                arenaView = arena.view;
                arenaVer++;
            }
            break;
        }
    }
});

// ------------------------------------------------------------------ toolbar

$("bLobby").onclick = () => cmd({ cmd: "lobby" });
$("bGames").onclick = () => {
    pickerOpen = !pickerOpen;
    layout();
};
$("bDemo").onclick = () => cmd({ cmd: "demo" });
$("bStart").onclick = () => cmd({ cmd: "countdown" });
$("bEnd").onclick = () => cmd({ cmd: "end" });
$("bNew").onclick = () => {
    if (!confirm("Start a new group with a new code? Everyone will need to join again.")) return;
    cmd({ cmd: "close" });
    localStorage.removeItem(HOST_KEY);
    setTimeout(() => location.reload(), 200);
};
$("bLock").onclick = () => cmd({ cmd: "lock", on: !phase.locked });
$("bReset").onclick = () => {
    if (confirm("Reset everyone's total points to zero?")) cmd({ cmd: "reset" });
};
$<HTMLSelectElement>("addr").onchange = (e) => cmd({ cmd: "address", host: (e.target as HTMLSelectElement).value });

// Background music plays only here (the projector is the room's speaker), never on phones.
const musicBtn = document.createElement("button");
musicBtn.id = "bMusic";
$("bLock").after(musicBtn);
setMusicEnabled(localStorage.getItem("arcade.hostMusic") !== "0");
function showMusic() {
    musicBtn.innerHTML = `🎵 ${musicEnabled() ? "On" : "Off"} <kbd>M</kbd>`;
    musicBtn.title = "Background music (M)";
}
function syncMusic() {
    const p = phase.phase;
    if (p === "demo" || p === "countdown" || p === "playing") playMusic(phase.gameId);
    else stopMusic();
}
musicBtn.onclick = () => {
    unlockAudio();
    setMusicEnabled(!musicEnabled());
    localStorage.setItem("arcade.hostMusic", musicEnabled() ? "1" : "0");
    showMusic();
};
showMusic();

window.addEventListener("pointerdown", () => unlockAudio(), { capture: true });
window.addEventListener("keydown", (e) => {
    unlockAudio();
    if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.key.toLowerCase()) {
        case "l":
            $("bLobby").click();
            break;
        case "g":
            $("bGames").click();
            break;
        case "p":
            $("bDemo").click();
            break;
        case "s":
            $("bStart").click();
            break;
        case "e":
            $("bEnd").click();
            break;
        case "h":
            document.body.classList.toggle("hideTools");
            break;
        case "m":
            musicBtn.click();
            break;
        case "escape":
            closeMenu();
            break;
    }
});

function layout() {
    const p = phase.phase;
    const inGame = p !== "lobby";
    $("lobby").hidden = inGame;
    $("picker").hidden = inGame && !pickerOpen;
    const sharedWorld = game?.kind === "arena";
    $("tiles").hidden = !inGame || pickerOpen || sharedWorld;
    $("shared").hidden = !inGame || pickerOpen || !sharedWorld;
    $("qrBox").hidden = !inGame;
    $<HTMLButtonElement>("bDemo").disabled = !game || p === "countdown" || p === "playing";
    $<HTMLButtonElement>("bStart").disabled = !game || !(p === "demo" || p === "results");
    $<HTMLButtonElement>("bEnd").disabled = !(p === "playing" || p === "countdown");
    $<HTMLButtonElement>("bGames").disabled = p === "countdown" || p === "playing";
    const label: Record<string, string> = {
        lobby: "LOBBY",
        demo: "PRACTICE",
        countdown: "GET READY",
        playing: `ROUND ${phase.round}`,
        results: "RESULTS",
    };
    $("phaseLabel").textContent = label[p] ?? "";
    $("bLock").textContent = phase.locked ? "🔒 Locked" : "🔓 Open";
    $("bLock").title = phase.locked ? "New players can't join. Click to let them in." : "Anyone with the code can join. Click to lock the group.";
    for (const b of document.querySelectorAll<HTMLButtonElement>("#pickGrid button")) b.classList.toggle("on", b.dataset.id === phase.gameId);
    renderBoard();
    syncTiles();
}

// ------------------------------------------------------------------ picker (simulated screenshots, no names)

function buildPicker() {
    const grid = $("pickGrid");
    grid.innerHTML = "";
    for (const g of games) {
        const b = document.createElement("button");
        b.dataset.id = g.id;
        b.title = g.label;
        const c = document.createElement("canvas");
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = g.badge ?? (g.kind === "solo" ? "SOLO" : (g as ArenaGame).teams ? "TEAMS" : "MULTI");
        b.append(c, badge);
        b.onclick = () => {
            pickerOpen = false;
            cmd({ cmd: "select", game: g.id });
            layout();
        };
        grid.append(b);
        const ctx = sizeCanvas(c, 240);
        c.style.width = c.style.height = ""; // let CSS scale it to the grid cell
        try {
            g.render(ctx, g.preview(), { t: 0, me: null, tile: false });
        } catch (err) {
            console.error(`preview failed for ${g.id}`, err);
        }
    }
}
buildPicker();

// ------------------------------------------------------------------ leaderboard

const live = () => phase.phase === "playing" || phase.phase === "countdown";

function sortedPlayers(): PlayerInfo[] {
    if (live()) {
        return [...roster]
            .filter((p) => p.inRound)
            .sort((a, b) => Number(a.out) - Number(b.out) || b.score - a.score || b.total - a.total);
    }
    return [...roster].sort((a, b) => b.total - a.total || Number(b.connected) - Number(a.connected));
}

function renderBoard() {
    const board = $("board");
    board.innerHTML = "";
    const list = sortedPlayers();
    if (live()) {
        // Spectators (joined late) at the bottom.
        list.push(...roster.filter((p) => !p.inRound));
    }
    list.forEach((p, i) => {
        const li = document.createElement("li");
        li.className = `${p.connected ? "" : "off"} ${live() && p.out ? "out" : ""}`;
        const team = game?.kind === "arena" && (game as ArenaGame).teams && p.team !== undefined ? (p.team ? " 🟦" : " 🟥") : "";
        li.innerHTML = `<span class="pl">${i + 1}</span><span class="nm"></span><span class="sc">${p.inRound || phase.phase === "results" ? p.score : ""}</span><span class="tot">${p.total}</span>`;
        li.querySelector(".nm")!.append(avatarImg(p.av), document.createTextNode(team));
        li.onclick = (e) => openMenu(p, e);
        board.append(li);
    });
    const n = roster.filter((p) => p.connected).length;
    $("joinCount").textContent = `${n} player${n === 1 ? "" : "s"} joined`;
}

// ------------------------------------------------------------------ player menu

function closeMenu() {
    document.getElementById("playerMenu")?.remove();
}

function openMenu(p: PlayerInfo, e: MouseEvent) {
    closeMenu();
    const m = document.createElement("div");
    m.id = "playerMenu";
    m.style.left = `${e.clientX}px`;
    m.style.top = `${Math.min(e.clientY, innerHeight - 200)}px`;
    const add = (label: string, fn: () => void) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.onclick = () => {
            closeMenu();
            fn();
        };
        m.append(b);
    };
    add("Red team", () => cmd({ cmd: "team", id: p.id, team: 0 }));
    add("Blue team", () => cmd({ cmd: "team", id: p.id, team: 1 }));
    add("Kick", () => {
        if (confirm("Remove this player from the group?")) cmd({ cmd: "kick", id: p.id });
    });
    add("Cancel", () => {});
    document.body.append(m);
    setTimeout(() => addEventListener("click", closeMenu, { once: true }), 0);
}

// ------------------------------------------------------------------ player tiles

interface Tile {
    el: HTMLDivElement;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    name: HTMLSpanElement;
    score: HTMLSpanElement;
    rank: HTMLSpanElement;
    px: number;
    /** Version of the view last drawn, so tiles only redraw when something changed. */
    drawn: number;
}
const tiles = new Map<string, Tile>();
const soloVer = new Map<string, number>();
let arenaVer = 0;
let layoutVer = 0;

const GAP = 10;
const LABEL = 26; // name/score strip under each tile
const FULL_DETAIL_PX = 300; // tiles at least this big get the full-detail render

/** Largest square cell so every tile fits on screen. The spotlight tile takes 2×2 cells. */
function tileGrid(n: number, spotlight: boolean): { size: number; cols: number } {
    const box = $("content").getBoundingClientRect();
    const W = box.width - 24;
    const H = box.height - 24;
    const cells = n + (spotlight ? 3 : 0);
    let best = { size: 60, cols: Math.max(1, Math.floor(W / 70)) };
    for (let cols = spotlight ? 2 : 1; cols <= Math.max(2, cells); cols++) {
        let rows = Math.ceil(cells / cols);
        if (spotlight) rows = Math.max(rows, 2);
        const size = Math.floor(Math.min((W - (cols - 1) * GAP) / cols, (H - (rows - 1) * GAP) / rows - LABEL));
        if (size > best.size) best = { size, cols };
    }
    best.size = Math.min(best.size, 520);
    return best;
}

/** Arena games: one big view of the shared world, with how many players are still in. */
let sharedCtx: CanvasRenderingContext2D | null = null;
let sharedPx = 0;
let sharedDrawn = -1;
function syncShared() {
    if (game?.kind !== "arena" || phase.phase === "lobby") return;
    const box = $("content").getBoundingClientRect();
    const bar = $("shared").querySelector<HTMLElement>(".sharedBar")!.getBoundingClientRect().height || 48;
    const px = Math.max(200, Math.floor(Math.min(box.width - 24, box.height - 24 - bar - 8)));
    if (px !== sharedPx || !sharedCtx) {
        sharedCtx = sizeCanvas($<HTMLCanvasElement>("sharedCanvas"), px);
        sharedPx = px;
        sharedDrawn = -1;
    }
    $("shared").style.width = `${px + 6}px`; // canvas plus its 3px border
    const inRound = roster.filter((p) => p.inRound);
    if (live() && inRound.length) {
        const still = inRound.filter((p) => !p.out).length;
        $("sharedLabel").textContent = phase.phase === "countdown" ? "GET READY" : `ROUND ${phase.round}`;
        $("sharedCount").textContent = `${still} / ${inRound.length} still in`;
    } else {
        const n = roster.filter((p) => p.connected).length;
        $("sharedLabel").textContent = phase.phase === "results" ? "RESULTS" : "PRACTICE";
        $("sharedCount").textContent = `${n} player${n === 1 ? "" : "s"}`;
    }
}

function syncTiles() {
    syncShared();
    const container = $("tiles");
    const show = phase.phase !== "lobby" && game?.kind !== "arena";
    const list = show
        ? live()
            ? sortedPlayers()
            : [...roster].filter((p) => p.connected).sort((a, b) => b.total - a.total)
        : [];
    const ids = new Set(list.map((p) => p.id));
    for (const [id, t] of tiles) {
        if (!ids.has(id)) {
            t.el.remove();
            tiles.delete(id);
        }
    }
    // During a round the leader gets a double-size spotlight tile.
    const spotlight = live() && list.length >= 5 && !list[0]!.out;
    const { size, cols } = tileGrid(list.length, spotlight);
    container.style.gridTemplateColumns = `repeat(${cols}, ${size}px)`;
    container.style.gap = `${GAP}px`;
    list.forEach((p, i) => {
        let t = tiles.get(p.id);
        if (!t) {
            const el = document.createElement("div");
            el.className = "tile";
            const canvas = document.createElement("canvas");
            const label = document.createElement("div");
            label.className = "label";
            const name = document.createElement("span");
            name.className = "n";
            const score = document.createElement("span");
            score.className = "s";
            const rank = document.createElement("span");
            rank.className = "rank";
            label.append(rank, name, score);
            el.append(canvas, label);
            t = { el, canvas, ctx: canvas.getContext("2d")!, name, score, rank, px: 0, drawn: -1 };
            tiles.set(p.id, t);
        }
        const big = spotlight && i === 0;
        const px = (big ? size * 2 + GAP : size) - 6; // minus the 3px border on each side
        t.el.classList.toggle("spot", big);
        if (t.px !== px) {
            t.ctx = sizeCanvas(t.canvas, px);
            t.px = px;
            t.drawn = -1;
        }
        t.el.style.borderColor = p.color;
        t.el.classList.toggle("out", live() && p.out);
        if (t.name.dataset.av !== JSON.stringify(p.av)) {
            t.name.dataset.av = JSON.stringify(p.av);
            t.name.replaceChildren(avatarImg(p.av));
        }
        t.score.textContent = String(live() || phase.phase === "results" ? p.score : p.total);
        t.rank.textContent = live() ? `#${i + 1}` : "";
        container.append(t.el); // keeps DOM order == rank order
    });
    layoutVer++;
}
window.addEventListener("resize", () => syncTiles());

let lastArenaDraw = 0;
const avatarOf = (id: string) => roster.find((p) => p.id === id)?.av;
function frame(now: number) {
    requestAnimationFrame(frame);
    overlay();
    if (($("tiles").hidden && $("shared").hidden) || !game) return;
    if (game.kind === "solo") {
        // Redraw a tile only when that player sent a new view (~12×/s each).
        for (const [id, t] of tiles) {
            const ver = (soloVer.get(id) ?? 0) * 1000 + (layoutVer % 1000);
            if (ver === t.drawn) continue;
            t.drawn = ver;
            const v = soloViews.get(id);
            try {
                if (v) game.render(t.ctx, v, { t: now, me: id, tile: t.px < FULL_DETAIL_PX, av: avatarOf(id) });
                else {
                    t.ctx.fillStyle = "#000";
                    t.ctx.fillRect(0, 0, 1000, 1000);
                }
            } catch {}
        }
    } else if (arenaView && sharedCtx && !$("shared").hidden) {
        // The whole shared world, as a spectator (no player's camera); redraw on each update.
        const ver = arenaVer * 1000 + (layoutVer % 1000);
        if (ver !== sharedDrawn) {
            sharedDrawn = ver;
            try {
                game.render(sharedCtx, { ...arenaView, staticData: arenaStatic }, { t: now, me: null, tile: false });
            } catch {}
        }
    } else if (arenaView && now - lastArenaDraw >= 45) {
        // Arena state arrives 20×/s; draw each tile once per update.
        const ver = arenaVer * 1000 + (layoutVer % 1000);
        const view = { ...arenaView, staticData: arenaStatic };
        for (const [id, t] of tiles) {
            if (t.drawn === ver) continue;
            t.drawn = ver;
            try {
                game.render(t.ctx, view, { t: now, me: id, tile: t.px < FULL_DETAIL_PX, av: avatarOf(id) });
            } catch {}
        }
        lastArenaDraw = now;
    }
}
requestAnimationFrame(frame);

/** Time left until the round ends by itself (shown during the countdown and the round). */
function roundClock() {
    const live = phase.phase === "countdown" || phase.phase === "playing";
    const box = $("roundClock");
    if (box.hidden === live) box.hidden = !live;
    if (!live) return;
    const end = net.toLocal(phase.endsAt);
    const start = net.toLocal(phase.startAt);
    // Before GO the clock shows the full round length, so it can be announced in advance.
    const left = Math.max(0, Math.ceil((end - Math.max(Date.now(), start)) / 1000));
    const text = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    const t = $("roundClockT");
    if (t.textContent !== text) t.textContent = text;
    box.classList.toggle("soon", phase.phase === "playing" && left <= 30);
    box.classList.toggle("last", phase.phase === "playing" && left <= 10);
}

function overlay() {
    roundClock();
    const el = $("bigOverlay");
    let html = "";
    const now = Date.now();
    if (phase.phase === "countdown" || (phase.phase === "playing" && now - net.toLocal(phase.startAt) < 700)) {
        const left = net.toLocal(phase.startAt) - now;
        const label = left > 2000 ? "3" : left > 1000 ? "2" : left > 0 ? "1" : "GO!";
        if (label !== lastCount) {
            lastCount = label;
            play(shellSounds, label === "GO!" ? "go" : "tick");
        }
        html = `<div class="count${label === "GO!" ? " go" : ""}">${label}</div>`;
    } else {
        lastCount = "";
        if (phase.phase === "results" && results.length && dismissedRound !== phase.round) {
            const rows = results
                .map(
                    (r) =>
                        `<tr><td>${r.place}.</td><td>${badge(r.av)}</td><td>${r.score}</td><td>+${r.points}</td><td><b>${r.total}</b></td></tr>`,
                )
                .join("");
            html = `<div class="panel" title="Click to hide"><h2>ROUND ${phase.round} RESULTS</h2><table><tr><td></td><td></td><td>score</td><td>pts</td><td>total</td></tr>${rows}</table></div>`;
        }
    }
    if (el.dataset.html !== html) {
        el.dataset.html = html;
        el.innerHTML = html;
    }
}

$("bigOverlay").addEventListener("click", () => {
    if (phase.phase === "results") dismissedRound = phase.round;
});

function badge(a: Avatar) {
    return `<img class="av" alt="" src="${avatarImg(a).src}">`;
}

// Results header row shouldn't be gold.
layout();
void hosting;
