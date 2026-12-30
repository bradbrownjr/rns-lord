/** Local request/response adapter for LORD.ts. Prototype; not for public deployment. */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { GameContext } from '../vendor/lord-ts/src/core/GameContext';
import { GameExitError } from '../vendor/lord-ts/src/core/GameExitError';
import { Output } from '../vendor/lord-ts/src/core/io/Output';
import { buildLrdIndex } from '../vendor/lord-ts/src/util/FileUtils';
import { renderAnsiSection } from '../vendor/lord-ts/src/util/ANSI';
import type { ISession, GetstrOptions } from '../vendor/lord-ts/src/core/types';

const upstream = path.resolve(__dirname, '../vendor/lord-ts');
const socketPath = process.env.RNS_LORD_SOCKET || '/tmp/rns-lord-dev/bridge.sock';
const idleMs = 15 * 60 * 1000;
const maxSessions = 16;
const sessions = new Map<string, GameSession>();
const lastChanges = new Map<string, number>();
const actionIntervalMs = 250;
let nextNode = 1;

type Prompt = { kind: 'key' | 'line'; max: number; options: {key: string; label: string}[]; resolve: (value: string) => void };

// Page clients wrap prose to their own width, so the engine lays out an
// 80-column screen without word-wrapping (wrapWidth below 10 disables it) and
// with enough rows that ordinary screens never pause for <more>. Applies to
// every Output, including the in-process expansions' own instances.
(Output.prototype as unknown as {wrapWidth: () => number}).wrapWidth = () => 0;

class PageSession implements ISession {
    attr = { value: 7 };
    rows = 100;
    cols = 80;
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
    flush(): void {}
    inkey(_timeout?: number): string | undefined { return undefined; }
    waitkey(timeout = 0): Promise<boolean> { return new Promise(resolve => setTimeout(() => resolve(false), Math.min(Math.max(timeout, 0), 1000))); }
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

class GameSession {
    readonly token = crypto.randomBytes(16).toString('hex');
    io = new PageSession();
    ctx: GameContext;
    running: Promise<void>;
    constructor(id: string) {
        const username = 'rns_' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 32);
        this.ctx = new GameContext(upstream, this.io, username, false, 'local', nextNode++);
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
            this.io.done();
        });
    }
    close(): void { this.io.closeConnection(); }
    snapshot() { return {session: this.token, ...this.io.snapshot()}; }
}

function response(conn: net.Socket, value: unknown): void { conn.end(JSON.stringify(value) + '\n'); }
// The landing page shows the original title art without opening a session.
let titleArt: string | null = null;
function title(): string {
    if (titleArt === null) {
        const lines = buildLrdIndex(path.join(upstream, 'data', 'LORDTXT.DAT'))['LORD'] || [];
        titleArt = renderAnsiSection(lines).join('\r\n');
    }
    return titleArt;
}
async function handle(conn: net.Socket, raw: string): Promise<void> {
    let req: any;
    try { req = JSON.parse(raw); } catch { return response(conn, {error: 'Invalid request.'}); }
    if (!req || !/^[a-f0-9]{32}$/.test(req.identity || '') || !['open', 'step', 'close', 'title'].includes(req.op)) return response(conn, {error: 'Invalid request.'});
    if (req.op === 'title') return response(conn, {text: title()});
    const id: string = req.identity;
    let session = sessions.get(id);
    if (req.op === 'close') {
        if (session && req.session !== session.token) return response(conn, {error: 'This session has changed. Open the game again.'});
        if (session && Date.now() - (lastChanges.get(id) || 0) < actionIntervalMs) return response(conn, {...session.snapshot(), error: 'Wait a moment before the next action.'});
        if (session) {
            lastChanges.set(id, Date.now());
            session.close();
            await session.running;
            if (sessions.get(id) === session) sessions.delete(id);
        }
        return response(conn, {closed: true});
    }
    if (!session || session.io.ended) {
        if (req.op !== 'open') return response(conn, {error: 'Session ended. Open the game again.'});
        if (sessions.size >= maxSessions && !session) return response(conn, {error: 'The game is busy. Try again later.'});
        if (Date.now() - (lastChanges.get(id) || 0) < actionIntervalMs) return response(conn, {error: 'Wait a moment before opening the game again.'});
        lastChanges.set(id, Date.now());
        session = new GameSession(id);
        sessions.set(id, session);
    }
    if (req.op === 'step') {
        if (!Number.isSafeInteger(req.revision) || typeof req.input !== 'string') return response(conn, {error: 'Invalid input.'});
        if (req.session !== session.token) return response(conn, {...session.snapshot(), error: 'This session has changed. Refresh before trying again.'});
        if (!session.io.pending || req.revision !== session.io.revision) return response(conn, {...session.snapshot(), error: 'This screen has changed. Refresh before trying again.'});
        if (Date.now() - (lastChanges.get(id) || 0) < actionIntervalMs) return response(conn, {...session.snapshot(), error: 'Wait a moment before the next action.'});
        const error = session.io.input(req.revision, req.input);
        if (error) return response(conn, {...session.snapshot(), error});
        lastChanges.set(id, Date.now());
    }
    session.io.lastActivityTime = Date.now();
    await session.io.waitReady(3000);
    response(conn, session.snapshot());
}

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
let ownSocket: fs.Stats | null = null;
void prepareSocket().then(() => {
    server.listen(socketPath, () => {
        ownSocket = fs.lstatSync(socketPath);
        fs.chmodSync(socketPath, 0o600);
        console.log('LoRD bridge listening on local socket');
    });
}).catch(error => { console.error('Cannot start LoRD bridge:', error); process.exit(1); });
setInterval(() => {
    const now = Date.now();
    for (const [id, when] of lastChanges) if (now - when > 60000 && !sessions.has(id)) lastChanges.delete(id);
    for (const [id, session] of sessions) {
        if (session.io.ended || now - session.io.lastActivityTime > idleMs) {
            session.close();
            void session.running.finally(() => { if (sessions.get(id) === session) sessions.delete(id); });
        }
    }
}, 30000).unref();
let shuttingDown = false;
async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    const active = [...sessions.values()];
    for (const session of active) session.close();
    await Promise.race([
        Promise.allSettled(active.map(session => session.running)),
        new Promise(resolve => setTimeout(resolve, 2000)),
    ]);
    try {
        const current = fs.lstatSync(socketPath);
        if (ownSocket && current.isSocket() && current.dev === ownSocket.dev && current.ino === ownSocket.ino)
            fs.unlinkSync(socketPath);
    } catch {}
    process.exit(0);
}
process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
