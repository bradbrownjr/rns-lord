/**
 * Request/response adapter that serves LORD.ts to NomadNet pages over a local
 * Unix socket. Experimental: it runs on a test node, characters may be reset,
 * and the limits in README.md apply.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { GameContext } from '../vendor/lord-ts/src/core/GameContext';
import { GameExitError } from '../vendor/lord-ts/src/core/GameExitError';
import { createStorageOnly } from '../vendor/lord-ts/src/storage/PersistenceFactory';
import { loadSettings } from '../vendor/lord-ts/src/util/Settings';
import type { IStorage } from '../vendor/lord-ts/src/storage/IStorage';
import type { ISession, GetstrOptions, LoadedPlayerRecord } from '../vendor/lord-ts/src/core/types';

const upstream = path.resolve(__dirname, '../vendor/lord-ts');
const socketPath = process.env.RNS_LORD_SOCKET || '/tmp/rns-lord-dev/bridge.sock';

/** Read a positive integer setting; tests shorten these limits. */
function envInt(name: string, fallback: number): number {
    const value = Number(process.env[name]);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
// A session with no game input since it opened is reclaimed after
// firstInputMs; any other session after idleMs without a request.
const idleMs = envInt('RNS_LORD_IDLE_MS', 15 * 60 * 1000);
const firstInputMs = envInt('RNS_LORD_FIRST_INPUT_MS', 3 * 60 * 1000);
// When every slot is taken, the least recently used session that has been
// idle this long is closed to make room.
const evictIdleMs = envInt('RNS_LORD_EVICT_IDLE_MS', 2 * 60 * 1000);
const maxSessions = envInt('RNS_LORD_MAX_SESSIONS', 16);
const newSessionsPerMinute = envInt('RNS_LORD_NEW_SESSIONS_PER_MIN', 12);
const sweepMs = envInt('RNS_LORD_SWEEP_MS', 30000);
// A closed session whose game has not finished after this long is dropped.
const stuckMs = envInt('RNS_LORD_STUCK_MS', 30000);
// Exported for tests/bridge_probe.ts.
export const sessions = new Map<string, GameSession>();
// Closed sessions whose game is still unwinding, by identity.
export const retiring = new Map<string, GameSession>();
const lastChanges = new Map<string, number>();
const recentOpens: number[] = [];
const actionIntervalMs = 250;
let nextNode = 1;
let storage: IStorage | null = null;

type Prompt = { kind: 'key' | 'line'; max: number; options: {key: string; label: string}[]; resolve: (value: string) => void };

class PageSession implements ISession {
    attr = { value: 7 };
    rows = 24;
    cols = 32;
    ansiSupported = false;
    ansi = false;
    lastActivityTime = Date.now();
    text = '';
    revision = 0;
    pending: Prompt | null = null;
    nextOptions: {key: string; label: string}[] = [];
    ended = false;
    private waiters: (() => void)[] = [];
    private closed = false;

    private notify(): void { for (const cb of this.waiters.splice(0)) cb(); }
    private append(value: string): void { this.text = (this.text + String(value)).slice(-12000); }
    puts(s: string): void { this.append(s + '\n'); }
    write(s: string): void { this.append(s); }
    print(s: string): void { this.append(s); }
    center(s: string): void { this.append(s + '\n'); }
    gotoxy(_x: number, _y: number): void {}
    clear(): void {}
    cleareol(): void {}
    // Pages deliver input only while the game waits in getkey or getstr, so
    // no key is ever buffered for inkey or waitkey. Once the session is
    // closed, both throw so that upstream polling loops (which call
    // IO.mswait -> flush, or waitkey) unwind instead of spinning forever.
    flush(): void { if (this.closed) throw new GameExitError(); }
    inkey(_timeout?: number): string | undefined { return undefined; }
    async waitkey(timeout = 0): Promise<boolean> {
        if (this.closed) throw new GameExitError();
        await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(timeout, 0), 1000)));
        if (this.closed) throw new GameExitError();
        return false;
    }
    deliverKeys(_str: string): void {}
    closeConnection(): void {
        this.closed = true;
        if (this.pending) { const pending = this.pending; this.pending = null; pending.resolve('CONNECTION_CLOSED'); }
        this.notify();
    }
    private async read(kind: 'key' | 'line', max: number): Promise<string> {
        if (this.closed) throw new GameExitError();
        if (this.pending) throw new Error('Concurrent reads in one session');
        return new Promise<string>((resolve, reject) => {
            this.revision++;
            this.pending = { kind, max, options: this.nextOptions, resolve: value => {
                if (value === 'CONNECTION_CLOSED') reject(new GameExitError());
                else resolve(value);
            }};
            this.nextOptions = [];
            this.notify();
        });
    }
    getkey(): Promise<string> { return this.read('key', 1); }
    getstr(mode?: GetstrOptions): Promise<string> { return this.read('line', Math.min(mode?.len || 80, 120)); }
    input(revision: number, value: string): string | null {
        if (!this.pending || revision !== this.revision) return 'This screen has changed. Refresh before trying again.';
        const p = this.pending;
        // Felicity's arcade requires continuous keyboard input and cursor
        // animation. It cannot run over request/response pages.
        if (value.toUpperCase() === 'P' && p.options.some(o => o.label === "Play Warrior's Revenge"))
            return "Warrior's Revenge needs live keyboard controls and is unavailable here.";
        if (p.kind === 'key' && value.length !== 1) return 'Enter one character.';
        if (p.kind === 'line' && (value.length > p.max || /[\x00-\x1f\x7f]/.test(value))) return 'That answer is too long or contains control characters.';
        this.pending = null;
        this.lastActivityTime = Date.now();
        this.text = '';
        p.resolve(value);
        return null;
    }
    async waitReady(ms: number): Promise<void> {
        if (this.pending || this.ended) return;
        await new Promise<void>(resolve => {
            const cb = () => { clearTimeout(timer); resolve(); };
            const timer = setTimeout(() => { this.waiters = this.waiters.filter(w => w !== cb); resolve(); }, ms);
            this.waiters.push(cb);
        });
    }
    done(): void { this.ended = true; this.notify(); }
    snapshot() { return {revision: this.revision, text: this.text, pending: this.pending ? {kind: this.pending.kind, max: this.pending.max, options: this.pending.options.map(o => o.label === "Play Warrior's Revenge" ? {...o, label: "Warrior's Revenge (unavailable)"} : o)} : null, ended: this.ended}; }
}

/** Open the one storage instance that every session shares, as upstream server.ts does. */
export function openStorage(): IStorage {
    const settings = loadSettings(path.join(upstream, 'data'));
    return createStorageOnly({settings, projectRoot: upstream});
}

export class GameSession {
    readonly token = crypto.randomBytes(16).toString('hex');
    readonly createdAt = Date.now();
    io = new PageSession();
    ctx: GameContext;
    running: Promise<void>;
    inputs = 0;
    closedAt = 0;
    settled = false;
    constructor(id: string, shared: IStorage) {
        const username = 'rns_' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 32);
        this.ctx = new GameContext(upstream, this.io, username, false, 'local', nextNode++, shared);
        this.ctx.user.noTimeout = true;
        this.ctx.user.ansiSupported = false;
        // The pinned engine normally prefers child-process entry points. Its
        // in-process runner shares this adapter's prompt interface, so use it
        // for the bundled TypeScript IGMs. External-only IGMs are not supported.
        const igm = this.ctx.igm as unknown as { _resolveMainEntry: () => null; createOtherPlaces: () => Array<{modulePath?: string; desc: string; menu: string}> };
        igm._resolveMainEntry = () => null;
        // Replace the timed wager with a page-friendly 15-guess variant.
        const places = igm.createOtherPlaces.bind(igm);
        igm.createOtherPlaces = () => places().map(place => {
            if (!/[\\/]aratime[\\/]/i.test(place.modulePath || '')) return place;
            return {...place, modulePath: path.resolve(__dirname, 'igms/aratime.ts'),
                    desc: "Aragorn's guessing game", menu: place.menu.replace(place.desc, "Aragorn's guessing game")};
        });
        this.refuseLiveDuels();
        this.ctx.events.on(event => {
            if (event.category === 'prompt' && event.event === 'menu') {
                this.io.nextOptions = event.options.filter(o => typeof o.key === 'string' && typeof o.label === 'string').slice(0, 24);
            }
        });
        this.running = this.ctx.game.start().catch(error => {
            if (!(error instanceof GameExitError)) {
                console.error('Game session failed:', error);
                this.io.write('\nThe game session ended unexpectedly.');
            }
        }).finally(() => {
            this.ctx.markPlayerOffline();
            this.settled = true;
            this.io.done();
        });
    }
    /**
     * Upstream online duels (OnlineBattle.onlineBattle and handleOnlineChallenge)
     * poll every 600 ms for the other player's move and deliver the challenge
     * only when the defender's game next prints text. A page cannot push that
     * challenge or refresh itself, so the attacker would wait with no prompt.
     * Refuse before anything is spent, the way the arcade is refused.
     */
    private refuseLiveDuels(): void {
        const duel = this.ctx.onlineBattle;
        const io = this.ctx.io;
        duel.onlineBattle = async (op: LoadedPlayerRecord) => {
            await io.lln('`2Live duels need both warriors connected at the same moment, which this game cannot do over pages.');
            await io.lln('`2Try again after `0' + op.name + '`2 leaves the realm.');
            await io.sln();
            await io.moreNoMail();
        };
        // A challenge can still arrive as mail from older data or another
        // client. Decline it the way upstream handles an "N" answer.
        duel.handleOnlineChallenge = async (oop: LoadedPlayerRecord) => {
            if (!oop.on_now) return;
            await io.sln();
            await io.lln('`0' + oop.name + ' `2challenged you to a live duel, which is unavailable here.');
            await io.sln();
            this.ctx.battleCoordinator.sendBattleResponse(oop.Record, 'R');
            this.ctx.battleCoordinator.doneOnlineBattle();
            duel.obCleanup();
        };
    }
    close(): void {
        if (!this.closedAt) this.closedAt = Date.now();
        this.io.closeConnection();
    }
    /** Give up on a game that did not finish after being closed. */
    abandon(): void {
        this.ctx.markPlayerOffline();
        try { this.ctx.battleCoordinator.clearPlayer(); } catch { /* best effort */ }
        this.settled = true;
        this.io.done();
    }
    snapshot() { return {session: this.token, ...this.io.snapshot()}; }
}

/** Close a session and track it until its game has unwound. */
export function retire(id: string, session: GameSession): void {
    if (sessions.get(id) === session) sessions.delete(id);
    session.close();
    if (!session.settled) retiring.set(id, session);
}

function settle(session: GameSession, ms: number): Promise<unknown> {
    return Promise.race([session.running, new Promise(resolve => setTimeout(resolve, ms))]);
}

/** Free a slot: an ended session, else the least recently used idle one. */
function evictOne(now: number): boolean {
    let victim: [string, GameSession] | null = null;
    for (const entry of sessions) {
        const s = entry[1];
        if (s.io.ended) { victim = entry; break; }
        if (now - s.io.lastActivityTime < evictIdleMs) continue;
        if (!victim || s.io.lastActivityTime < victim[1].io.lastActivityTime) victim = entry;
    }
    if (!victim) return false;
    retire(victim[0], victim[1]);
    return true;
}

/** Node-wide limit on new game sessions per minute. */
function allowNewSession(now: number): boolean {
    while (recentOpens.length && now - recentOpens[0] >= 60000) recentOpens.shift();
    if (recentOpens.length >= newSessionsPerMinute) return false;
    recentOpens.push(now);
    return true;
}

export function sweep(now = Date.now()): void {
    for (const [id, when] of lastChanges) if (now - when > 60000 && !sessions.has(id)) lastChanges.delete(id);
    for (const [id, session] of sessions) {
        if (session.io.ended) { sessions.delete(id); continue; }
        if (now - session.io.lastActivityTime > idleMs
            || (session.inputs === 0 && now - session.createdAt > firstInputMs)) retire(id, session);
    }
    for (const [id, session] of retiring) {
        if (session.settled) { retiring.delete(id); continue; }
        if (now - session.closedAt > stuckMs) {
            console.error('Dropping a game session that did not stop after closing.');
            session.abandon();
            retiring.delete(id);
        }
    }
}

function response(conn: net.Socket, value: unknown): void { conn.end(JSON.stringify(value) + '\n'); }
async function handle(conn: net.Socket, raw: string): Promise<void> {
    let req: any;
    try { req = JSON.parse(raw); } catch { return response(conn, {error: 'Invalid request.'}); }
    if (!req || !/^[a-f0-9]{32}$/.test(req.identity || '') || !['open', 'step', 'close'].includes(req.op)) return response(conn, {error: 'Invalid request.'});
    const id: string = req.identity;
    let session = sessions.get(id);
    if (req.op === 'close') {
        if (session && req.session !== session.token) return response(conn, {error: 'This session has changed. Open the game again.'});
        if (session && Date.now() - (lastChanges.get(id) || 0) < actionIntervalMs) return response(conn, {...session.snapshot(), error: 'Wait a moment before the next action.'});
        if (session) {
            lastChanges.set(id, Date.now());
            retire(id, session);
            await settle(session, 2000);
        }
        return response(conn, {closed: true});
    }
    if (!session || session.io.ended) {
        if (req.op !== 'open') return response(conn, {error: 'Session ended. Open the game again.'});
        const previous = retiring.get(id);
        if (previous) {
            await settle(previous, 1000);
            if (!previous.settled) return response(conn, {error: 'Your last game is still closing. Try again in a moment.'});
            retiring.delete(id);
            // Another request may have opened a session while this one waited.
            const current = sessions.get(id);
            if (current && !current.io.ended) return response(conn, {...current.snapshot(), error: 'Wait a moment before opening the game again.'});
        }
        const now = Date.now();
        if (now - (lastChanges.get(id) || 0) < actionIntervalMs) return response(conn, {error: 'Wait a moment before opening the game again.'});
        if (session) sessions.delete(id);
        if (sessions.size >= maxSessions && !evictOne(now)) return response(conn, {error: 'The game is busy. Try again later.'});
        if (!allowNewSession(now)) return response(conn, {error: 'The game is busy. Try again in a minute.'});
        if (!storage) return response(conn, {error: 'Game service error.'});
        lastChanges.set(id, now);
        session = new GameSession(id, storage);
        sessions.set(id, session);
    }
    if (req.op === 'step') {
        if (!Number.isSafeInteger(req.revision) || typeof req.input !== 'string') return response(conn, {error: 'Invalid input.'});
        if (req.session !== session.token) return response(conn, {...session.snapshot(), error: 'This session has changed. Refresh before trying again.'});
        if (!session.io.pending || req.revision !== session.io.revision) return response(conn, {...session.snapshot(), error: 'This screen has changed. Refresh before trying again.'});
        if (Date.now() - (lastChanges.get(id) || 0) < actionIntervalMs) return response(conn, {...session.snapshot(), error: 'Wait a moment before the next action.'});
        const error = session.io.input(req.revision, req.input);
        if (error) return response(conn, {...session.snapshot(), error});
        session.inputs++;
        lastChanges.set(id, Date.now());
    }
    session.io.lastActivityTime = Date.now();
    await session.io.waitReady(3000);
    response(conn, session.snapshot());
}

// A crash can leave the socket file on a persistent volume. Remove it only
// after proving that it is a socket with no listener, and that it has not
// been replaced since the check. Never unlink a regular file or a live socket.
async function prepareSocket(): Promise<void> {
    let previous: fs.Stats;
    try { previous = fs.lstatSync(socketPath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    if (!previous.isSocket()) throw new Error('Socket path exists and is not a socket.');
    await new Promise<void>((resolve, reject) => {
        const probe = net.createConnection(socketPath);
        probe.setTimeout(1000, () => { probe.destroy(); reject(new Error('Existing socket did not respond.')); });
        probe.once('connect', () => { probe.destroy(); reject(new Error('A LoRD bridge is already listening.')); });
        probe.once('error', error => {
            if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') return reject(error);
            try {
                const current = fs.lstatSync(socketPath);
                if (!current.isSocket() || current.dev !== previous.dev || current.ino !== previous.ino)
                    throw new Error('Socket path changed during startup.');
                fs.unlinkSync(socketPath);
                resolve();
            } catch (err) { reject(err); }
        });
    });
}

function main(): void {
    fs.mkdirSync(path.dirname(socketPath), {recursive: true, mode: 0o700});
    const server = net.createServer(conn => {
        conn.on('error', () => {});
        conn.setTimeout(6000, () => conn.destroy());
        let data = '';
        conn.on('data', chunk => {
            data += chunk.toString('utf8');
            if (data.length > 4096) { conn.destroy(); return; }
            const i = data.indexOf('\n');
            if (i >= 0) { conn.removeAllListeners('data'); void handle(conn, data.slice(0, i)).catch(e => { console.error(e); response(conn, {error:'Game service error.'}); }); }
        });
    });
    let ownSocket: fs.Stats | null = null;
    let sweeper: NodeJS.Timeout | null = null;
    void prepareSocket().then(() => {
        // Only one bridge reaches this point, so every player still marked
        // online was left by a stopped or crashed bridge (upstream server.ts
        // runs the same sweep at boot).
        storage = openStorage();
        const cleared = storage.clearStaleOnlinePlayers();
        if (cleared > 0) console.log(`Marked ${cleared} player(s) from a previous run offline`);
        // Create the socket owner-only from the start; chmod after listen
        // would leave a window with the default mode.
        const umask = process.umask(0o177);
        server.once('error', error => { process.umask(umask); console.error('Cannot start LoRD bridge:', error); process.exit(1); });
        server.listen(socketPath, () => {
            process.umask(umask);
            ownSocket = fs.lstatSync(socketPath);
            fs.chmodSync(socketPath, 0o600);
            sweeper = setInterval(() => sweep(), sweepMs);
            sweeper.unref();
            console.log('LoRD bridge listening on local socket');
        });
    }).catch(error => { console.error('Cannot start LoRD bridge:', error); process.exit(1); });

    let shuttingDown = false;
    async function shutdown() {
        if (shuttingDown) return;
        shuttingDown = true;
        server.close();
        if (sweeper) clearInterval(sweeper);
        const active = [...sessions.values(), ...retiring.values()];
        for (const session of active) session.close();
        await Promise.race([
            Promise.allSettled(active.map(session => session.running)),
            new Promise(resolve => setTimeout(resolve, 2000)),
        ]);
        if (storage) {
            // Sessions that did not finish in time are still marked online.
            try { storage.clearStaleOnlinePlayers(); } catch (error) { console.error('Cannot mark players offline:', error); }
            try { storage.close(); } catch {}
        }
        try {
            const current = fs.lstatSync(socketPath);
            if (ownSocket && current.isSocket() && current.dev === ownSocket.dev && current.ino === ownSocket.ino)
                fs.unlinkSync(socketPath);
        } catch {}
        process.exit(0);
    }
    process.on('SIGINT', () => { void shutdown(); });
    process.on('SIGTERM', () => { void shutdown(); });
}

if (require.main === module) main();
