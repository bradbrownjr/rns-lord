/**
 * Real-engine checks of bridge internals that the socket cannot reach.
 * Run with tsx and LORD_RUNTIME_DIR set to a temporary directory:
 *   tsx tests/bridge_probe.ts shared|duel|stuck
 * Prints one JSON line with the observations; tests/test_bridge_integration.py
 * asserts on it.
 */
import * as fs from 'node:fs';
import { GameSession, openStorage, retire, retiring, sessions, sweep } from '../src/bridge';
import type { IStorage } from '../vendor/lord-ts/src/storage/IStorage';

function pending(s: GameSession) { return s.io.snapshot().pending; }

async function step(s: GameSession, value: string): Promise<void> {
    const error = s.io.input(s.io.revision, value);
    if (error) throw new Error(error + ' at ' + JSON.stringify(pending(s)));
    await s.io.waitReady(3000);
}

async function advanceTo(s: GameSession, label: string, limit = 25): Promise<void> {
    for (let i = 0; i < limit; i++) {
        const options = pending(s)?.options || [];
        if (options.some(o => o.label.includes(label))) return;
        const next = options.find(o => o.key === '\r' || o.key === 'C');
        if (!next) throw new Error('Unexpected prompt before ' + label + ': ' + JSON.stringify(pending(s)) + s.io.text.slice(-400));
        await step(s, next.key);
    }
    throw new Error('Did not reach ' + label);
}

async function enterTown(storage: IStorage, id: string, name: string): Promise<GameSession> {
    const s = new GameSession(id, storage);
    await s.io.waitReady(5000);
    await advanceTo(s, 'Enter the Realm');
    for (const value of ['E', 'Y', name, 'Y', 'M', 'K']) await step(s, value);
    await advanceTo(s, 'Forest');
    return s;
}

/** Open file descriptors that point at the game database itself. */
function dbHandles(): number {
    let count = 0;
    for (const fd of fs.readdirSync('/proc/self/fd')) {
        try { if (fs.readlinkSync('/proc/self/fd/' + fd).endsWith('/lord.db')) count++; } catch { /* closed meanwhile */ }
    }
    return count;
}

function timed<T>(promise: Promise<T>, ms: number): Promise<boolean> {
    return Promise.race([promise.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);
}

async function shared(): Promise<object> {
    const storage = openStorage();
    const all: GameSession[] = [];
    for (let i = 0; i < 10; i++) {
        all.push(new GameSession(i.toString(16).padStart(32, '0'), storage));
    }
    await Promise.all(all.map(s => s.io.waitReady(5000)));
    const [a, b] = all;
    a.ctx.battleCoordinator.setFightLock(4242, 'IN BATTLE\n');
    a.ctx.battleCoordinator.setBattleMessage(4242, 'hello');
    const result = {
        sameStorage: all.every(s => s.ctx.storage === storage),
        lockVisible: b.ctx.battleCoordinator.hasFightLock(4242),
        messageVisible: b.ctx.battleCoordinator.getBattleMessage(4242) === 'hello',
        handlesOpen: dbHandles(),
        handlesAfterClose: -1,
    };
    for (const s of all) s.close();
    await Promise.all(all.map(s => s.running));
    storage.close();
    result.handlesAfterClose = dbHandles();
    return result;
}

/**
 * Restore upstream's real-time duel on one session, attack a player who is
 * online, and check that closing the stuck session ends its game.
 */
async function duel(): Promise<object> {
    const storage = openStorage();
    const target = await enterTown(storage, 'b'.repeat(32), 'DuelTarget');
    const attacker = await enterTown(storage, 'a'.repeat(32), 'DuelAttacker');
    delete (attacker.ctx.onlineBattle as unknown as Record<string, unknown>).onlineBattle;
    await step(attacker, 'S');
    await advanceTo(attacker, 'Search for player');
    await step(attacker, 'S');
    await step(attacker, 'DuelTarget');
    await advanceTo(attacker, 'Yes');
    await step(attacker, 'Y');
    await advanceTo(attacker, 'Yes');
    await step(attacker, 'Y');
    const stuck = pending(attacker) === null && !attacker.io.ended && attacker.io.text.includes('Waiting');
    const before = Date.now();
    attacker.close();
    const settled = await timed(attacker.running, 5000);
    const record = attacker.ctx.player?.player;
    const result = {stuck, settled, settleMs: Date.now() - before,
                    attackerOffline: record ? !storage.getPlayer(record.Record)?.on_now : null};
    target.close();
    await timed(target.running, 5000);
    storage.close();
    return result;
}

/** A session that ignores closing is dropped by the sweep after RNS_LORD_STUCK_MS. */
async function stuck(): Promise<object> {
    const storage = openStorage();
    const id = 'c'.repeat(32);
    const s = await enterTown(storage, id, 'StuckRanger');
    s.io.closeConnection = () => {};
    sessions.set(id, s);
    retire(id, s);
    const wasRetiring = retiring.get(id) === s;
    await new Promise(resolve => setTimeout(resolve, Number(process.env.RNS_LORD_STUCK_MS || 0) + 100));
    sweep();
    const record = s.ctx.player?.player;
    const result = {wasRetiring, dropped: !retiring.has(id), ended: s.io.ended,
                    offline: record ? !storage.getPlayer(record.Record)?.on_now : null};
    storage.close();
    return result;
}

const modes: Record<string, () => Promise<object>> = {shared, duel, stuck};
const mode = modes[process.argv[2]];
if (!mode) { console.error('Usage: bridge_probe.ts shared|duel|stuck'); process.exit(2); }
mode().then(result => { console.log(JSON.stringify(result)); process.exit(0); },
            error => { console.error(error); process.exit(1); });
