# Arcade

A multiplayer browser arcade, made for the Competitive Gaming merit badge. Players use
phones, tablets or laptops. A host puts the host screen on a projector: QR code, game
picker, live leaderboard, and every player's screen.

Live at **https://arcade.scoutmasterbucky.com**. It also runs **offline** on a laptop
with a travel router.

The home page offers three choices:

- **Join a group**: enter the 4-letter code from the host's screen (or scan the QR
  code), then pick a badge.
- **Play solo**: pick any solo game. It starts straight away. Restart (`R`) or go back
  to the list (`Esc`) at any time.
- **Host a group**: opens the host screen with a new group code.

**No names.** Players pick a badge (color, pattern, pattern color) instead, so there
is nothing to moderate. Badges are unique within a group, and leaderboards show the
badges. Players who lose connection (phone sleeps) rejoin automatically with the same
badge and points.

## Games

The host's picker shows a preview picture of each game, never a name. Every game puts
each player's badge colors and pattern on their character, pieces or cards.

- **Solo** (each player on their own device, same seed for everyone): falling blocks,
  maze chase, lane runner, sliding merge, memory, missile defense, rhythm runner,
  flapping through crystal spires, desert jump-and-duck runner, fruit slicing, and
  tap-the-tiles (each hit plays the next note of a public-domain melody), and garden
  lane defense (everyone defends their own garden from the same waves of pests).
- **Solo / multi:** frog crossing. Everyone shares the same road and river and races
  to their own pockets; frogs pass through each other.
- **Multiplayer arenas** (run on the server): snake, blob, light trails, territory,
  sumo, a grid bomb arena, a top-down kart race, and a vector space battle whose space
  grows with the number of players.
- **Everyone against the computer (CO-OP):** an alien fleet with a cannon per player,
  and a boss raid (revive downed teammates).
- **Teams:** capture the flag, a lane battle (MOBA style; teams are split evenly at
  random each round), and co-op tower defense.

The host screen shows solo games as a tile per player, and multiplayer games as one big
shared view with how many players are still in. During a scored round the sidebar
shows the time left before the round ends for everyone.

## Running a game (host screen)

| Key | Button | What it does |
|---|---|---|
| click a picture | — | Choose a game. Everyone switches to it in **practice** mode. |
| `S` | Start round | 3 … 2 … 1 … GO! Scored round for everyone connected. |
| `E` | End round | Stop early and show results. |
| `P` | Practice | Back to practice for the same game. |
| `G` | Games | Show the game pictures (to switch games). |
| `L` | Lobby | Back to the big QR code and group code. |
| `H` | — | Hide the toolbar for a clean projected view. |
| — | New group | Close this group and start one with a new code. |

Click a badge in the leaderboard to move that player between teams or remove them.
Reloading the host page keeps the same group.

**Scoring:** each round's raw scores become placement points. Last place gets 1, each
place above gets +1, and the top three get +5 / +3 / +1 bonus. Totals add up across
rounds. "Reset scores" zeroes everything. Solo games give everyone the **same seed**,
so all players get identical pieces, mazes and obstacles.

## Run it locally / offline

```bash
bun install
bun run start            # or: bun run dev (reloads on changes)
```

Open http://localhost:3000/host on the laptop. The join address is picked
automatically (Wi-Fi over Docker bridges) and rechecked every 5 seconds; choose another
in the host toolbar if needed. Settings, as environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `BIND` | `0.0.0.0` | Address to listen on (`127.0.0.1` behind nginx) |
| `ARCADE_URL` | LAN address | Public URL shown to players, e.g. `https://arcade.example.com/` |
| `ARCADE_HOST` | auto | LAN address to show instead of the auto-picked one |

Offline tips: use your own travel router (venue Wi-Fi often blocks devices from
reaching each other), allow TCP port 3000 in the firewall, and tell phones to "stay
connected" when they complain the network has no internet.

## Limits and safety

- Groups exist only in memory; nothing is saved. A server restart clears them.
- At most 20 groups at once and 60 players per group. One address may run 2 groups.
  Empty groups close after 15 minutes, all groups after 12 hours. When the server is
  full, a group that has been empty for a minute is closed to make room.
- At most 400 connected players across all groups (`MAX_TOTAL_PLAYERS` in
  `server/lobby.ts`). On a Raspberry Pi 4 with every group in an arena game, 400 players
  kept everyone at the full 20 updates a second; 600 slowed every group by a quarter.
  Past the limit, new players are asked to try again later; players who were already in
  a group can always reconnect. Solo games cost the server almost nothing.
- Arena games send each player roughly 5–50 KB/s (snake is the heaviest), so a busy
  night needs a fast upload connection as well as CPU.
- Groups are isolated: messages only go to their own group, and players never learn
  about other groups.
- Every message from a browser is checked against the protocol (`server/validate.ts`).
  Anything malformed, out of range, or too frequent closes that connection.
- Wrong group codes are rate-limited per address, so codes can't be guessed.

## Deploying (Raspberry Pi)

The live site runs from `/opt/arcade` as the `arcade` system user, behind nginx.
Files are in [deploy/](deploy/):

- `arcade.service`: systemd unit (`sudo systemctl status arcade`, logs with
  `journalctl -u arcade -f`).
- `nginx.conf`: proxy for arcade.scoutmasterbucky.com. TLS is added by certbot.
- `update.sh`: on the Pi, pull the latest `master`, install, restart.

```bash
ssh continuum /opt/arcade/deploy/update.sh
```

GitHub Actions runs type checks, tests, and a start-up check on every push.

## Testing

```bash
bun run typecheck
bun test
bun run bots 30 KQMX                                      # 30 simulated players in group KQMX
bun run bots 30 KQMX wss://arcade.scoutmasterbucky.com    # against the live site
```

## Adding games

See [GAMES.md](GAMES.md).
