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

The socket must be accessible only to the trusted page process. Do not expose it through TCP or mount it into an untrusted container. Users need to identify to the node. All sessions share one game database handle, as upstream's server does, so players see each other's locks and messages. Game sessions expire after 15 minutes of inactivity, or after 3 minutes if the player has not answered the first screen. When all 16 slots are taken, the least recently used session idle for at least 2 minutes is closed to make room, and the node starts at most 12 new sessions a minute. Players left marked online by a crash are marked offline when the service starts, and a normal stop marks every player offline. The upstream game database persists independently of the process. The prototype sends Micron pages, not a terminal or RIP graphics. Display controls below the game links independently toggle artwork and color for each identified account; both are on by default and can be turned off for slower connections. The original title artwork appears when artwork is enabled; otherwise the game skips it. Artwork is fixed-width and may wrap on a narrow screen. ANSI screens are translated to text and Micron colors, so some terminal effects cannot be reproduced.

## Local setup

Requires Node 20 or 22–25 (the engines the pinned `better-sqlite3` 12.9.0 lists), npm, Python 3, and a checkout of rns-apps. The image uses Node 24.

```sh
git submodule update --init
cd vendor/lord-ts
npm ci
cd ../..
mkdir -p runtime
LORD_RUNTIME_DIR="$PWD/runtime" RNS_LORD_SOCKET="$PWD/runtime/bridge.sock" \
  vendor/lord-ts/node_modules/.bin/tsx src/bridge.ts
```

npm 12 blocks dependency install scripts unless the project's `package.json` approves them (see `npm help install-scripts`), so `npm ci` leaves `better-sqlite3` without its native module, and we do not edit the upstream submodule to approve it. Build it after `npm ci`; this needs Python 3, make, and a C++ compiler, and took about 4 minutes on Node 26.13.1, which works locally although that release does not list it:

```sh
cd vendor/lord-ts/node_modules/better-sqlite3
npx --yes node-gyp rebuild --release
```

The socket directory should be private to the service and the trusted page process. For a local page test, point `RNS_APPS_LIB` at the rns-apps `lib/` directory, set `RNS_APPS_DATA` to a temporary directory, `RNS_LORD_SOCKET` to the test socket, and `remote_identity` to a test identity. These overrides are for local testing; NomadNet does not pass them to its pages.

## BBS test service

The Dockerfile builds the pinned upstream source with Node 24 and runs the bridge separately from rns-apps. The image runs as user 65534 (nobody). Mount a dedicated persistent directory owned by that user at `/data`, and grant the trusted BBS page process access to `/data/bridge.sock`. On an rns-apps node, mount that directory at `/data/apps/rns-lord` and install `pages/lord.mu` separately at `/data/apps/rns-lord-page/lord.mu`; the rns-apps launcher calls that page. The directory containing the executable page must not be writable by the game container. Preserve `/data/state` across upgrades.

Run the game container without network access, with a read-only root filesystem and no added capabilities. The pinned upstream dependencies have known advisories; the image removes the unused Handlebars dependency, but the remaining upstream dependency set has not been fully updated or audited for every gameplay path. This isolation limits the test service's access and is not a substitute for resolving the advisories. The socket is recovered after a crash only when no live service is listening.

For an Unraid host using the standard rns-apps paths, initialize the submodule,
then run `RNS_LORD_HOST=root@<host> ./deploy.sh`. The script builds from a
clean copy of the source, then stops the running container gracefully so it
marks players offline, and keeps it as `rns-lord-previous` until the new
container answers on the socket. If the new container does not become ready,
the script removes it and restarts the previous one. Game state is preserved. Deploy the
sister rns-apps repository separately to install its launcher and menu entry.
Verify both the service logs and an identified page request over Reticulum.

Run local page and bridge tests with `python3 -m unittest discover -s tests`. The bridge tests start isolated services in temporary directories and shorten the session limits through `RNS_LORD_*` environment variables; `tests/bridge_probe.ts` checks shared storage and session teardown inside the engine. After installing the upstream dependencies, run `python3 tests/probe_igms.py` to check that each bundled expansion opens to a prompt. This probe is not a complete playthrough. The game engine and additional IGM tests are in the upstream submodule.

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

## Current limits

The original menu choices become links when the engine provides matching structured choices. Other choices appear as links below the text. A command field on choice screens also lets terminal users enter a key; leaving it blank sends Enter. Local tests cover character creation, fighting, reconnecting, two players in town at once, shared storage between sessions, refusing an attack on an online player, closing a stuck session, session limits, restart persistence, the lottery, and Aragorn's guessing game. They do not cover many players at once. An identified NomadNet client has also created a character and reached town through links and a text form on an isolated local node. All 12 bundled expansions have been checked through their first prompt, but their remaining paths have not been fully tested. Selected screens and interactions have also been tested with MeshChatX; the remaining game paths still need client testing.

Aragorn's timed wager is adapted for pages: players get 15 guesses without a countdown. A wager is deducted when the game begins and is lost if the player disconnects or the session expires. Felicity's Warrior's Revenge arcade game is unavailable because it requires continuous keyboard input and screen animation; the rest of the temple remains accessible. Live duels with an online player are also unavailable: upstream waits for the other player's moves in real time and delivers the challenge only when that player's game next prints text, which pages cannot do. Attacking an online player shows a notice and costs nothing; players who are offline can still be attacked.

The adapter uses the pinned engine's in-process expansion runner via a private upstream method. Updating LORD.ts requires rechecking expansion compatibility; external-process-only expansions are not supported. Other screen-heavy or time-sensitive paths may also need adaptation before production.
