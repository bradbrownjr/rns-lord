# rns-lord

![Legend of the Red Dragon logo screen in NomadNet](docs/logo-screen.png)

Play on MaineLAN Gateway using a Reticulum page browser:

- **LoRD:** `5e2d91eae6e8a721f7f4bed26846aa50:/page/lord.mu`
- **MaineLAN Gateway BBS:** `5e2d91eae6e8a721f7f4bed26846aa50:/page/index.mu`

An experimental NomadNet adapter for [LORD.ts](https://github.com/talisto/LORD.ts), a TypeScript port of Legend of the Red Dragon. The adapter includes code derived from LORD.ts and is licensed under GPL-3.0; see [LICENSE](LICENSE). The pinned upstream repository is a Git submodule in `vendor/lord-ts`; its own license and notices apply to that code and its assets.

The project is an experimental test game. Characters may be reset as development continues. Its original game assets and expansion modules have not been independently cleared for redistribution; see upstream's notices.

The game menu in NomadNet, served over Reticulum:

![Legend of the Red Dragon game menu in NomadNet, with clickable choices and display controls](docs/game-menu.png)

## How it works

NomadNet runs `pages/lord.mu` once per request. The page uses only Python's standard library and the host node's `rnsapps` helper. Its landing page lets players choose display settings before entering or resuming; it does not start a game session. The page passes the verified account identity and one action to a local Unix socket. A long-running Node service keeps the game waiting for the next page request. The bridge derives a game login from the identity; client fields cannot choose it. Each session has a random token and each prompt has a revision, so a repeated or stale page cannot apply the same action twice, even after reconnecting. Actions are rate-limited per identity.

The socket must be accessible only to the trusted page process. Do not expose it through TCP or mount it into an untrusted container. Users need to identify to the node. Game sessions expire after 15 minutes of inactivity; the upstream game database persists independently of the process. The prototype sends Micron pages, not a terminal or RIP graphics. Display controls below the game links independently toggle artwork and color for each identified account; both are on by default and can be turned off for slower connections. The original title artwork appears when artwork is enabled; otherwise the game skips it. Artwork is fixed-width and may wrap on a narrow screen. ANSI screens are translated to text and Micron colors, so some terminal effects cannot be reproduced.

## Local setup

Requires Node 22–25 (the pinned `better-sqlite3` release does not list Node 26), npm, Python 3, and a checkout of rns-apps.

```sh
git submodule update --init
cd vendor/lord-ts
npm ci
cd ../..
mkdir -p runtime
LORD_RUNTIME_DIR="$PWD/runtime" RNS_LORD_SOCKET="$PWD/runtime/bridge.sock" \
  vendor/lord-ts/node_modules/.bin/tsx src/bridge.ts
```

The socket directory should be private to the service and the trusted page process. For a local page test, point `RNS_APPS_LIB` at the rns-apps `lib/` directory, set `RNS_APPS_DATA` to a temporary directory, `RNS_LORD_SOCKET` to the test socket, and `remote_identity` to a test identity. These overrides are for local testing; NomadNet does not pass them to its pages.

## BBS test service

The Dockerfile builds the pinned upstream source with Node 24 and runs the bridge separately from rns-apps. Mount a dedicated persistent directory at `/data`, set the container to run as an unprivileged user, and grant the trusted BBS page process access to `/data/bridge.sock`. On an rns-apps node, mount that directory at `/data/apps/rns-lord` and install `pages/lord.mu` separately at `/data/apps/rns-lord-page/lord.mu`; the rns-apps launcher calls that page. The directory containing the executable page must not be writable by the game container. Preserve `/data/state` across upgrades.

Run the game container without network access, with a read-only root filesystem and no added capabilities. The pinned upstream dependencies have known advisories; the image removes the unused Handlebars dependency, but the remaining upstream dependency set has not been fully updated or audited for every gameplay path. This isolation limits the test service's access and is not a substitute for resolving the advisories. The socket is recovered after a crash only when no live service is listening.

For an Unraid host using the standard rns-apps paths, initialize the submodule,
then run `RNS_LORD_HOST=root@<host> ./deploy.sh`. The script builds before it
replaces any existing LoRD container and preserves game state. Deploy the
sister rns-apps repository separately to install its launcher and menu entry.
Verify both the service logs and an identified page request over Reticulum.

Run local page and bridge tests with `python3 -m unittest discover -s tests`. After installing the upstream dependencies, run `python3 tests/probe_igms.py` to check that each bundled expansion opens to a prompt. This probe is not a complete playthrough. The game engine and additional IGM tests are in the upstream submodule.

For deterministic branch testing, these probes create an isolated game and
character in a temporary directory. They never connect to the live BBS:

```sh
# Force a forest event, select the map seller, and buy the map.
python3 tests/probe_event.py TWILIGHT twilight-market.ldy A B

# Enter Barak's House, leave it, then leave the expansion menu.
python3 tests/probe_igm.py Barak H Q
```

The event probe takes an LDY section and filename followed by choice keys; the
expansion probe takes an unambiguous name and optional responses. Both advance
Continue prompts automatically and stop at the next choice when responses run
out. The automated event tests also cover the cursed well, fey bargain,
merchant, and trickster branches. These checks do not cover every branch.

On MaineLAN, the nightly rns-apps backup includes a consistent SQLite snapshot
of LoRD's database and the rest of its state directory. To restore it, stop the
LoRD service, restore the backed-up `apps/rns-lord/state` directory into the
node's `/data/apps/rns-lord/state`, and then restart the service. Do not mix a
restored database with old `lord.db-wal` or `lord.db-shm` files. Keep a copy of
the backup off the host, and test restoration before relying on it.

## Extra expansions

`igm/` holds two Synchronet LORD add-ons converted for LORD.ts: The Grab Bag by Mortifis and Pickle's Magic Garden. The Grab Bag is edited for a family audience: its sexual scenes are left out, and the game says so. The comment at the top of each file lists its other differences from the original.

The Docker image adds them to the NomadNet game. For another copy of LORD.ts, copy both folders into its `igm/` folder. The Grab Bag's walking man and Pickle's pictures need a terminal, so pages skip them. `tests/play_addons.ts` plays them thousands of times with random choices, and needs them copied into the game folder you name:

```sh
tsx tests/play_addons.ts /path/to/lord-ts
```

## Current limits

The original menu choices become links when the engine provides matching structured choices. Other choices appear as links below the text. A command field on choice screens also lets terminal users enter a key; leaving it blank sends Enter. Local tests cover character creation, fighting, reconnecting, simultaneous players, restart persistence, the lottery, and Aragorn's guessing game. An identified NomadNet client has also created a character and reached town through links and a text form on an isolated local node. All 12 bundled expansions have been checked through their first prompt, but their remaining paths have not been fully tested. Selected screens and interactions have also been tested with MeshChatX; the remaining game paths still need client testing.

Aragorn's timed wager is adapted for pages: players get 15 guesses without a countdown. A wager is deducted when the game begins and is lost if the player disconnects or the session expires. Felicity's Warrior's Revenge arcade game is unavailable because it requires continuous keyboard input and screen animation; the rest of the temple remains accessible.

The adapter uses the pinned engine's in-process expansion runner via a private upstream method. Updating LORD.ts requires rechecking expansion compatibility; external-process-only expansions are not supported. Other screen-heavy or time-sensitive paths may also need adaptation before production.
