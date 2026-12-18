# Writing a game for the arcade

Every game is one folder: `shared/games/<id>/index.ts`, exporting one object that
implements `SoloGame` or `ArenaGame` from `shared/types.ts` (read that file first —
it is the contract). Register it in `shared/games/index.ts`.

The reference implementation is `shared/games/blocks/index.ts` (falling blocks).
Copy its structure: state interface, view interface, `sounds` table, `preview()`,
`render()`.

## Rules every game follows

- **Square canvas.** `render()` draws into a 1000 × 1000 logical square
  (`SIZE` from `shared/types.ts`). The client handles scaling. Use helpers in
  `shared/draw.ts` (`clear`, `text`, `block`, `circle`, `scanlines`, `roundRect`,
  `DIRS`, `OPPOSITE`, `angleToDir`).
- **render() uses only the view** (+ `opts`, including the player's badge `opts.av`). Never read module-level mutable state.
  It is called on players' devices, on the host for every player tile (`opts.tile =
  true`, ~200px, ~20fps, up to 30 tiles — skip glow/scanlines/fine detail there), and
  for the picker preview.
- **Deterministic.** Use `Rng` from `shared/rng.ts` seeded from `init(seed)`, never
  `Math.random()`, in logic. Solo games: every player gets the same seed and must see
  the same pieces/maze/obstacles.
- **Look & feel.** Each game captures its genre's classic arcade *rules, controls,
  and feel*, but with **original** art: own color palette, own sprite designs, own
  maze/level layouts, own characters, own synthesized sounds. Do not copy the look,
  characters, mazes, or music of any specific commercial game, and never put a
  commercial game's name in anything rendered.
- **Sounds** are synthesized: a `sounds: SoundTable` of short tone sequences (see
  `Tone` in types.ts and `shared/audio.ts`). Logic queues sound names; `fx()` drains
  them. Arena games may target one player with `{ p: id, s: "eat" }`.
- **Inputs** (`Input` in types.ts): keyboard arrows/WASD → `dir` (src "key") and
  `dirUp`; swipes → `dir` (src "swipe") every ~30px of drag; fast swipe → `flick`;
  tap → `tap` (logical x,y) followed by `act`; Space/Enter → `act`;
  Shift/X/two-finger → `act2`; `stick` = analog angle+magnitude (held keys or virtual
  joystick from finger-down point). Every game must be fully playable with **only
  swipes + taps** (phones) and with **only the keyboard**.
- **preview()** returns a hand-made, attractive mid-game view. It is the only thing
  the host sees in the game picker (no names are shown), so it must make the game
  recognizable at a glance.
- **help** is one short line of controls, shown during practice.
- **timeLimitSec**: a scored round should last 2–4 minutes at most.

## Solo games

Run on each device every animation frame (`step(state, dt)` with dt ≤ 50ms).
`view(state)` is rendered locally every frame and sent to the host ~5×/s, so keep it
small (a few hundred bytes to ~2KB: encode grids as strings, round numbers).
`over(state)` = the player lost (round ends for them). `score(state)` = their score.
Draw a "GAME OVER" state in render when the view says the game is over.

## Arena games

Run on the server: `step(state, 50)` 20× per second. `input(state, id, ev)` arrives
any time. `view(state)` is JSON-serialized once per tick and broadcast to all ~30
players — **keep it compact** (target < 4KB; round coordinates to integers; use short
keys). Put big, rarely-changing data (walls, map, claimed-territory grid if it changes
slowly, pellet layouts) under `static: { ver, data }` and bump `ver` only when it
changes; clients receive it as `view.staticData`.

- `init(seed, players, demo)`: `demo = true` means practice: players who die respawn
  after ~1.5s and scoring doesn't matter. `demo = false` is a scored round: no
  respawns unless the game design has heats/respawn by nature.
- `join` is only called during practice; `leave` any time.
- `alive(state, id)`: false once the player is permanently out of the scored round.
  For heat-based games (players come back next heat), stay `true` until the round is
  over.
- `over(state)`: true when the round should end early. For last-player-standing
  games: when ≤ 1 player is alive **and** the round started with ≥ 2 players; with a
  single player, when they are out. Never true in demo mode.
- `scores(state)`: id → score (higher is better). The server converts scores into
  placement points, so raw scales don't matter.
- `render(ctx, view, opts)`: `opts.me` is the viewer (the player on their device, or
  the tile's player on the host; may be null). Highlight `me` (outline/arrow/label)
  and, for worlds bigger than the square, center the camera on `me`. When `me` is
  out, show the whole map or follow the leader.
- **There are no player names.** Every player has a badge (`ArenaPlayer.av`, an
  `Avatar` from `shared/avatar.ts`: background color, pattern, pattern color).
  Badges are unique within a group, so **draw each player with their badge**:
  `avatarFill(ctx, av, cell)` gives a fill style that tiles the pattern (use it for
  bodies, blobs, ships, frogs), `avatarAccent(av)` gives the pattern color (outlines,
  trails, bullets), and `drawAvatar(ctx, av, x, y, r)` draws the round badge itself
  (markers, HUD). `ArenaPlayer.color` is the badge background color. Put the badges
  your renderer needs in `static` data (they never change mid-round). Team games get
  `team` 0 (red) / 1 (blue): show the team too (outline or ring in the team color).
- Solo games get the player's badge as `opts.av` in `render()` (it is not part of
  the view, so it costs nothing to send). Use it for the player's own character or
  pieces when present, and fall back to the game's normal look when it is absent.

## Testing

Write `test/<id>.test.ts` using `bun:test`. Test pure logic: init is deterministic
for a seed, inputs move things, collisions/eliminations, scoring, `over()`, demo
respawn, and that `view()` is JSON-serializable and small (`JSON.stringify(view).length`).
Also render `preview()` and a few stepped views into a stub 2D context to catch
exceptions — use `test/stubCanvas.ts`.

Run: `cd arcade && bun test`.
