import { play, setMuted, shellSounds, unlockAudio, muted } from "../shared/audio";
import { AVATAR_COLORS, PATTERNS, avatarImg, avatarKey, cleanAvatar, drawAvatar, randomAvatar, type Avatar } from "../shared/avatar";
import { clear, text, scanlines } from "../shared/draw";
import { getGame } from "../shared/games/index";
import { CODE_LENGTH, normalizeCode, type PhaseInfo, type PlayerInfo, type ResultRow, type ServerMsg } from "../shared/protocol";
import type { ArenaGame, Fx, Game, Input, SoloGame } from "../shared/types";
import { InputLayer } from "./input";
import { Net } from "./net";
import { fitSquare } from "./viewport";
import { ArenaSync } from "./arena";

(window as any).__arcadeStarted = true;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const screens = ["codeScreen", "avatarScreen", "endScreen", "game"].map((id) => $(id));
const canvas = $<HTMLCanvasElement>("cv");
const ctx = canvas.getContext("2d")!;
const overlay = $("overlay");
const banner = $("banner");

fitSquare($("stage"), $("square"), canvas, ctx);

function show(id: string) {
    for (const el of screens) el.hidden = el.id !== id;
    input.enabled = id === "game";
}

// ------------------------------------------------------------------ state

const code = normalizeCode(new URLSearchParams(location.search).get("room") ?? "");
let me = "";
let phase: PhaseInfo = { phase: "lobby", gameId: null, seed: 0, round: 0, startAt: 0, endsAt: 0, participants: [], locked: false };
let roster: PlayerInfo[] = [];
let results: ResultRow[] = [];
let game: Game | undefined;
let joined = false;

// Solo game running on this device
let solo: unknown = null;
let soloKey = "";
let soloOverAt = 0;
let lastReport = 0;
let lastReportScore = -1;
let lastReportOver = false;

// Arena view from the server
let arenaView: any = null;
const arena = new ArenaSync();
let arenaStatic: unknown = undefined;

let lastCount = "";

const store = {
    get avatar(): Avatar | undefined {
        try {
            return cleanAvatar(JSON.parse(localStorage.getItem("arcade.avatar") ?? "null"));
        } catch {
            return undefined;
        }
    },
    set avatar(a: Avatar | undefined) {
        localStorage.setItem("arcade.avatar", JSON.stringify(a ?? null));
    },
    /** Rejoin token, per group. */
    get token() {
        return localStorage.getItem(`arcade.token.${code}`) ?? undefined;
    },
    set token(t: string | undefined) {
        if (t) localStorage.setItem(`arcade.token.${code}`, t);
        else localStorage.removeItem(`arcade.token.${code}`);
    },
};

// ------------------------------------------------------------------ group code

const codeInput = $<HTMLInputElement>("code");
codeInput.addEventListener("input", () => {
    codeInput.value = normalizeCode(codeInput.value);
});
$("codeForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const c = normalizeCode(codeInput.value);
    if (c.length === CODE_LENGTH) location.href = `/play?room=${c}`;
});

// ------------------------------------------------------------------ badge picker

let av: Avatar = store.avatar ?? randomAvatar();
let taken = new Set<string>();

function swatchRow(el: HTMLElement, count: number, paint: (b: HTMLButtonElement, i: number) => void, pick: (i: number) => void) {
    el.innerHTML = "";
    for (let i = 0; i < count; i++) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "swatch";
        b.dataset.i = String(i);
        paint(b, i);
        b.onclick = () => {
            pick(i);
            renderPicker();
        };
        el.append(b);
    }
}

swatchRow($("bgPick"), AVATAR_COLORS.length, (b, i) => (b.style.background = AVATAR_COLORS[i]!), (i) => {
    av = { ...av, bg: i };
    if (av.fg === i) av.fg = i === 10 ? 11 : 10;
});
swatchRow($("fgPick"), AVATAR_COLORS.length, (b, i) => (b.style.background = AVATAR_COLORS[i]!), (i) => {
    if (i !== av.bg) av = { ...av, fg: i };
});
swatchRow($("patPick"), PATTERNS.length, () => {}, (i) => (av = { ...av, pat: i }));
$("shuffle").onclick = () => {
    av = randomAvatar(taken);
    renderPicker();
};

function renderPicker() {
    const pc = $<HTMLCanvasElement>("avPreview").getContext("2d")!;
    pc.clearRect(0, 0, 160, 160);
    drawAvatar(pc, av, 80, 80, 76);
    for (const b of $("bgPick").children as HTMLCollectionOf<HTMLButtonElement>) b.classList.toggle("on", Number(b.dataset.i) === av.bg);
    for (const b of $("fgPick").children as HTMLCollectionOf<HTMLButtonElement>) {
        const i = Number(b.dataset.i);
        b.classList.toggle("on", i === av.fg);
        b.disabled = i === av.bg;
    }
    for (const b of $("patPick").children as HTMLCollectionOf<HTMLButtonElement>) {
        const i = Number(b.dataset.i);
        const a = { ...av, pat: i };
        b.innerHTML = "";
        b.append(avatarImg(a));
        b.classList.toggle("on", i === av.pat);
        b.classList.toggle("taken", taken.has(avatarKey(a)));
    }
    const solid = av.pat === 0;
    $("fgPick").hidden = $("fgLabel").hidden = solid;
    const isTaken = taken.has(avatarKey(av));
    $<HTMLButtonElement>("joinBtn").disabled = isTaken;
    $("avMsg").textContent = isTaken ? "Someone in this group already has that badge. Change something!" : "";
}

$("joinBtn").onclick = () => {
    unlockAudio();
    store.avatar = av;
    hello();
    requestWakeLock();
};

function showPicker(msg = "") {
    $("groupCode").textContent = code;
    if (taken.has(avatarKey(av))) av = randomAvatar(taken);
    renderPicker();
    if (msg) $("avMsg").textContent = msg;
    show("avatarScreen");
}

// ------------------------------------------------------------------ network

const input = new InputLayer(canvas);
input.enabled = false;
const net = new Net("player", code);
if (!code) {
    net.ended = 4004; // nothing to connect to yet
    show("codeScreen");
    codeInput.focus();
}

function hello() {
    net.send({ t: "hello", token: store.token, av });
}

net.onStatus((up) => {
    if (!up && joined) setStatus("Reconnecting…");
});

net.onEnd((c) => {
    joined = false;
    if (c === 4004) {
        store.token = undefined;
        codeInput.value = code;
        $("codeMsg").textContent = code ? `No group is using code ${code}. Check the code on the host's screen.` : "";
        show("codeScreen");
    } else {
        const why: Record<number, string> = {
            4001: "The host removed you from the group.",
            4002: "This group is full.",
            4005: "You opened this group in another tab or window.",
            4006: "The host has closed this group to new players.",
            4007: "Too many new players from your network. Wait a minute and try again.",
            4008: "The arcade is at capacity right now. Wait a few minutes, then reload to try again.",
        };
        $("endMsg").textContent =
            why[c] ?? "This device lost its connection to the group. Reload the page to rejoin; your seat and score are kept.";
        show("endScreen");
    }
});

net.on((msg: ServerMsg) => {
    switch (msg.t) {
        case "needAvatar":
            taken = new Set(msg.taken);
            // Coming back (reload, phone slept): rejoin straight away with the same badge.
            if (store.token && store.avatar) {
                av = store.avatar;
                hello();
            } else showPicker();
            break;
        case "taken":
            taken = new Set(msg.taken);
            store.token = undefined;
            showPicker("Someone just took that badge. Pick another!");
            break;
        case "welcome":
            me = msg.id;
            joined = true;
            store.token = msg.token;
            show("game");
            updateWho();
            break;
        case "phase":
            onPhase(msg);
            break;
        case "roster":
            roster = msg.players;
            taken = new Set(roster.filter((p) => p.id !== me).map((p) => avatarKey(p.av)));
            updateWho();
            break;
        case "results":
            results = msg.rows;
            break;
        case "arena": {
            const r = arena.apply(msg, game);
            arenaStatic = arena.staticData;
            if (r.changed) arenaView = arena.view;
            if (r.fx.length && game) playFx(r.fx);
            break;
        }
    }
});

$("leaveBtn").onclick = () => {
    if (confirm("Leave this group?")) location.href = "/";
};

function participating() {
    return phase.participants.includes(me);
}

function onPhase(p: PhaseInfo) {
    const prev = phase;
    phase = p;
    game = p.gameId ? getGame(p.gameId) : undefined;
    if (p.phase === "lobby" || !game) {
        solo = null;
        soloKey = "";
        arenaView = null;
        arena.reset();
    }
    if (game?.kind !== "arena") {
        arenaView = null;
        arenaStatic = undefined;
        arena.reset();
    } else if (prev.gameId !== p.gameId || prev.phase === "lobby") {
        // Never draw the previous game's data with the new game's renderer.
        arenaView = null;
        arenaStatic = undefined;
        arena.reset();
    }
    if (game?.kind === "solo") {
        const key = `${p.phase === "demo" ? "demo" : "round"}:${p.round}:${p.seed}`;
        const scored = p.phase === "countdown" || p.phase === "playing";
        if ((p.phase === "demo" || (scored && participating())) && key !== soloKey) {
            soloKey = key;
            solo = game.init(p.seed);
            soloOverAt = 0;
            lastReportScore = -1;
            lastReportOver = false;
        }
        if (p.phase === "results") soloKey = "";
    }
    if (p.phase === "results") play(shellSounds, "fanfare");
    $("help").textContent = game && (p.phase === "demo" || p.phase === "countdown") ? game.help : "";
}

// ------------------------------------------------------------------ input

window.addEventListener("pointerdown", () => unlockAudio(), { capture: true });
window.addEventListener("keydown", () => unlockAudio(), { capture: true });

function soloActive(now: number) {
    if (!solo || !game || game.kind !== "solo") return false;
    if (phase.phase === "demo") return true;
    if (phase.phase === "playing" || phase.phase === "countdown") return participating() && now >= net.toLocal(phase.startAt);
    return false;
}

/**
 * Arena inputs go to the server: at most ~40 a second. A mouse or trackpad dragged hard on a
 * laptop reports far more moves than a phone, and the extra swipes add nothing to steering.
 * Releases always go, so nothing stays "held" on the server.
 */
const sendBucket = { tokens: 40, at: 0 };
function sendInput(e: Input) {
    const now = performance.now();
    sendBucket.tokens = Math.min(40, sendBucket.tokens + ((now - sendBucket.at) / 1000) * 40);
    sendBucket.at = now;
    if (e.k === "trace") return; // solo games only: never sent
    const release = e.k === "dirUp" || (e.k === "stick" && e.m === 0);
    if (sendBucket.tokens < 1 && !release) return;
    sendBucket.tokens = Math.max(0, sendBucket.tokens - 1);
    net.send({ t: "in", e });
}

input.onInput((e: Input) => {
    if (!game) return;
    const now = Date.now();
    if (game.kind === "solo") {
        if (soloActive(now) && !(game as SoloGame).over(solo)) (game as SoloGame).input(solo, e);
    } else if (phase.phase === "demo" || (phase.phase === "playing" && participating())) {
        sendInput(e);
    }
});

// ------------------------------------------------------------------ UI

$("soundBtn").onclick = () => {
    setMuted(!muted);
    $("soundBtn").textContent = muted ? "🔇" : "🔊";
};
$("fsBtn").onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
};

let wakeLock: any = null;
async function requestWakeLock() {
    try {
        wakeLock = await (navigator as any).wakeLock?.request("screen");
    } catch {}
}
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && joined) requestWakeLock();
});
requestWakeLock();

function updateWho() {
    const self = roster.find((p) => p.id === me);
    const who = $("who");
    who.innerHTML = "";
    who.append(avatarImg(self?.av ?? av));
    const total = document.createElement("small");
    total.textContent = ` ${self?.total ?? 0} pts`;
    who.append(total);

    const sorted = [...roster].sort((a, b) => b.total - a.total || b.score - a.score);
    const rank = sorted.findIndex((p) => p.id === me) + 1;
    $("rank").textContent = rank ? `${rank}/${sorted.length}` : "–";
    const mini = $("mini");
    mini.innerHTML = "";
    const live = phase.phase === "playing" || phase.phase === "countdown";
    const list = live ? [...roster].filter((p) => p.inRound).sort((a, b) => b.score - a.score) : sorted;
    for (const p of list.slice(0, 5)) {
        const li = document.createElement("li");
        if (p.id === me) li.className = "me";
        const nm = document.createElement("span");
        nm.className = "nm";
        nm.append(avatarImg(p.av), document.createTextNode((p.id === me ? " YOU" : "") + (live && p.out ? " ✖" : "")));
        const sc = document.createElement("b");
        sc.textContent = String(live ? p.score : p.total);
        li.append(nm, sc);
        mini.append(li);
    }
}

function setStatus(s: string) {
    $("status").textContent = s;
}

function playFx(fx: Fx[]) {
    if (!game) return;
    for (const f of fx) if (!f.p || f.p === me) play(game.sounds, f.s);
}

function setOverlay(html: string) {
    if (overlay.innerHTML !== html) overlay.innerHTML = html;
    overlay.hidden = !html;
}

function badge(a: Avatar) {
    return `<img class="av" alt="" src="${avatarImg(a).src}">`;
}

function resultsHtml() {
    const mine = results.find((r) => r.id === me);
    const rows = results
        .slice(0, 8)
        .map((r) => `<tr class="${r.id === me ? "me" : ""}"><td>${r.place}</td><td>${badge(r.av)}${r.id === me ? " YOU" : ""}</td><td>${r.score}</td><td>+${r.points}</td></tr>`)
        .join("");
    return `<div class="panel"><h2>RESULTS</h2>${mine ? `<p class="big">You placed #${mine.place} · +${mine.points} pts</p>` : ""}<table>${rows}</table></div>`;
}

function esc(s: string) {
    return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

// ------------------------------------------------------------------ main loop

let last = performance.now();
let reportedError = "";
function frame(nowPerf: number) {
    requestAnimationFrame(frame);
    try {
        frameInner(nowPerf);
    } catch (err: any) {
        const msg = `FRAME ${game?.id ?? "-"} ${phase.phase}: ${err?.stack ?? err}`;
        if (msg !== reportedError) {
            reportedError = msg;
            console.error(err);
            fetch("/log", { method: "POST", body: msg }).catch(() => {});
            const box = document.getElementById("bootError") ?? document.body.appendChild(Object.assign(document.createElement("pre"), { id: "bootError" }));
            box.setAttribute("style", "position:fixed;left:0;right:0;bottom:0;z-index:99;margin:0;padding:8px;background:#b00020;color:#fff;font:12px monospace;white-space:pre-wrap;max-height:40%;overflow:auto");
            box.textContent = msg;
            setTimeout(() => box.remove(), 10_000);
        }
    }
}

function frameInner(nowPerf: number) {
    const dt = Math.min(50, nowPerf - last);
    last = nowPerf;
    const now = Date.now();
    const t = nowPerf;

    // Solo simulation
    if (game?.kind === "solo" && solo) {
        const g = game as SoloGame;
        if (soloActive(now) && !g.over(solo)) g.step(solo, dt);
        playFx(g.fx(solo));
        const over = g.over(solo);
        if (over && !soloOverAt) soloOverAt = now;
        if (phase.phase === "demo" && over && now - soloOverAt > 1800) {
            solo = g.init(phase.seed + Math.floor(Math.random() * 1000));
            soloOverAt = 0;
        }
        // Report to the server (score + view for the host's tile).
        const score = g.score(solo);
        // ~12 views/s keeps the host's tile of this player smooth enough to watch.
        if (now - lastReport > 80 || score !== lastReportScore || over !== lastReportOver) {
            if (now - lastReport > 50) {
                lastReport = now;
                lastReportScore = score;
                lastReportOver = over;
                net.send({ t: "solo", score, over, v: g.view(solo) });
            }
        }
        $("score").textContent = String(score);
    } else if (game?.kind === "arena" && arenaView) {
        const self = roster.find((p) => p.id === me);
        $("score").textContent = String(self?.score ?? 0);
    }

    // Draw
    if (game?.kind === "solo" && solo) {
        game.render(ctx, (game as SoloGame).view(solo), { t, me, tile: false, av });
    } else if (game?.kind === "arena" && arenaView) {
        (game as ArenaGame).render(ctx, { ...arenaView, staticData: arenaStatic }, { t, me, tile: false, av });
    } else {
        attract(t);
    }

    // Timer
    const remain = phase.phase === "playing" ? Math.max(0, net.toLocal(phase.endsAt) - now) : 0;
    $("timer").textContent = phase.phase === "playing" ? `${Math.floor(remain / 60000)}:${String(Math.floor(remain / 1000) % 60).padStart(2, "0")}` : "–";

    // Overlays
    banner.textContent = phase.phase === "demo" ? "PRACTICE" : "";
    banner.hidden = phase.phase !== "demo";
    let status = "";
    if (!net.connected) status = "Reconnecting…";
    else if (!joined) status = "";
    else if (phase.phase === "lobby") status = "Waiting for the host to pick a game…";
    else if (phase.phase === "demo") status = "Practice! Get the feel of it.";
    else if (phase.phase === "playing" && !participating()) status = "Round in progress — you'll play in the next one.";
    else if (phase.phase === "playing") status = "GO GO GO!";
    else if (phase.phase === "results") status = "Round over!";
    if ($("status").textContent !== status) setStatus(status);

    if (phase.phase === "countdown" || (phase.phase === "playing" && now - net.toLocal(phase.startAt) < 700)) {
        const left = net.toLocal(phase.startAt) - now;
        const label = left > 2000 ? "3" : left > 1000 ? "2" : left > 0 ? "1" : "GO!";
        if (label !== lastCount) {
            lastCount = label;
            play(shellSounds, label === "GO!" ? "go" : "tick");
        }
        setOverlay(`<div class="count${label === "GO!" ? " go" : ""}">${label}</div>`);
    } else if (phase.phase === "results") {
        lastCount = "";
        setOverlay(resultsHtml());
    } else if (phase.phase === "playing" && game?.kind === "solo" && solo && participating() && (game as SoloGame).over(solo)) {
        setOverlay(`<div class="panel"><h2>GAME OVER</h2><p class="big">${(game as SoloGame).score(solo)}</p><p>Watch the big screen while the others finish!</p></div>`);
    } else if (phase.phase === "playing" && game?.kind === "arena" && participating() && roster.find((p) => p.id === me)?.out) {
        setOverlay(`<div class="tag">OUT — spectating</div>`);
    } else if (phase.phase === "lobby") {
        setOverlay(`<div class="panel"><h2>YOU'RE IN!</h2><p>Group ${code} · ${roster.filter((p) => p.connected).length} players</p><p>Waiting for the host…</p></div>`);
    } else {
        lastCount = "";
        setOverlay("");
    }
}

function attract(t: number) {
    clear(ctx, "#05050f");
    const hue = (t / 20) % 360;
    text(ctx, "ARCADE", 500, 420, 120, `hsl(${hue},100%,60%)`, "center", 30);
    text(ctx, "GET READY", 500, 580, 44, Math.floor(t / 500) % 2 ? "#fff" : "#666");
    scanlines(ctx);
}

setInterval(updateWho, 500);
requestAnimationFrame(frame);
