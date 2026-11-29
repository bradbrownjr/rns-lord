# rns-lord

An experimental NomadNet adapter for [LORD.ts](https://github.com/talisto/LORD.ts), a TypeScript port of Legend of the Red Dragon. The adapter includes code derived from LORD.ts and is licensed under GPL-3.0; see [LICENSE](LICENSE). The pinned upstream repository is a Git submodule in `vendor/lord-ts`; its own license and notices apply to that code and its assets.

The project is a proof of concept. It is not deployed, and its original game assets and expansion modules have not been independently cleared for redistribution. See upstream's notices before publishing or distributing them.

## How it works

NomadNet runs `pages/lord.mu` once per request. The page uses only Python's standard library and the host node's `rnsapps` helper. It passes the verified account identity and one action to a local Unix socket. A long-running Node service keeps the game waiting for the next page request. The bridge derives a game login from the identity; client fields cannot choose it. Each session has a random token and each prompt has a revision, so a repeated or stale page cannot apply the same action twice, even after reconnecting. Actions are rate-limited per identity.

The socket must be accessible only to the trusted page process. Do not expose it through TCP or mount it into an untrusted container. Users need to identify to the node. Game sessions expire after 15 minutes of inactivity; the upstream game database persists independently of the process. The prototype sends text screens, not a terminal or RIP graphics. Large terminal artwork is omitted for narrow displays.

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

The socket directory should be private to the service and the trusted page process. For a local page test, point `RNS_APPS_LIB` at the rns-apps `lib/` directory, set `RNS_APPS_DATA` to a temporary directory, `RNS_LORD_SOCKET` to the test socket, and `remote_identity` to a test identity. These overrides are for local testing; NomadNet does not pass them to its pages. Production needs a socket path accessible at `/data/apps/rns-lord.sock` and a service lifecycle, neither of which is installed by this prototype.

Run local page and bridge tests with `python3 -m unittest discover -s tests`. After installing the upstream dependencies, run `python3 tests/probe_igms.py` to check that each bundled expansion opens to a prompt. This probe is not a complete playthrough. The game engine and additional IGM tests are in the upstream submodule.

## Current limits

Prompt links are used when the engine provides structured choices; otherwise the page accepts a command or a text field. Local tests cover character creation, fighting, reconnecting, simultaneous players, restart persistence, the lottery, and Aragorn's guessing game. An identified NomadNet client has also created a character and reached town through links and a text form on an isolated local node. All 12 bundled expansions have been checked through their first prompt, but their remaining paths have not been fully tested. MeshChat client testing and service installation remain to be done.

Aragorn's timed wager is adapted for pages: players get 15 guesses without a countdown. A wager is deducted when the game begins and is lost if the player disconnects or the session expires. Felicity's Warrior's Revenge arcade game is unavailable because it requires continuous keyboard input and screen animation; the rest of the temple remains accessible.

The adapter uses the pinned engine's in-process expansion runner via a private upstream method. Updating LORD.ts requires rechecking expansion compatibility; external-process-only expansions are not supported. Other screen-heavy or time-sensitive paths may also need adaptation before production.
