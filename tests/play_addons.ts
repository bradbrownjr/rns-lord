/**
 * Play The Grab Bag and Pickle's Magic Garden thousands of times with random keys.
 * Run it where the game's packages are installed: tsx tests/play_addons.ts [game folder]
 * Fails on a crash, a broken number, an unknown key, or a scene that never comes up.
 */
import * as fs from 'fs';
import * as path from 'path';

const game = path.resolve(process.argv[2] ?? path.join(__dirname, '../vendor/lord-ts'));
const seen = new Map<string, number>();
let fails = 0;

function pick<T>(from: T[]): T { return from[Math.floor(Math.random() * from.length)]; }

async function play(name: string, runs: number): Promise<void> {
    const Igm = (await import(path.join(game, 'igm', name, name + '.ts'))).default;
    const Ctor = Igm.default ?? Igm;
    const trainers = JSON.parse(fs.readFileSync(path.join(game, 'data/trainers.json'), 'utf8'));
    const data = new Map<number, object>();
    for (let n = 0; n < runs; n++) {
        const level = 1 + Math.floor(Math.random() * 12);
        const player: Record<string, any> = {
            Record: n % 40, name: 'Tester', sex: pick(['M', 'F']), level, clss: pick([1, 2, 3]),
            hp: level * 60, hp_max: level * 60, gold: pick([0, 500000]), bank: pick([0, 9000]), exp: pick([1, 900000]),
            gem: pick([0, 40]), cha: pick([1, 90]), str: level * 70, def: level * 12, kids: 0,
            forest_fights: pick([1, 15]), pvp_fights: 3, weapon: 'Stick', weapon_num: 1, arm: 'Coat', des1: '',
            horse: pick([true, false]), amulet: pick([true, false]), dead: false, put() {},
        };
        const text: string[] = [];
        const out = (s = ''): void => { text.push(s); };
        const io = {
            ansi: n % 2 === 0, divider: () => '-', sw: out, print: out, sln: async (s?: string) => out(s), lln: async (s: string) => out(s),
            lw: async (s: string) => out(s), foreground() {}, gotoxy() {}, cleareol() {}, sclrscr() {}, emitPrompt() {},
            mswait: async () => {}, moreNoMail: async () => {}, showStats: async () => {}, deadScreen: async () => {},
            getstr: async () => pick(['HORSE', 'gem', 'GOLD', '', 'violet']),
            prompt: async (label: string, options: Array<{ key: string }>) => {
                out(label);
                return options[0].key === 'Y' && Math.random() < 0.8 ? 'Y' : pick(options).key;
            },
        };
        const storage = {
            getIgmData: (_: string, i: number) => data.get(i) ?? null,
            setIgmData: (_: string, i: number, d: object) => { data.set(i, d); },
            appendConversation: (_: string, lines: string[]) => lines.forEach(out),
        };
        const deps = {
            io, player, storage, state: { days: Math.floor(n / 80) }, settings: {}, morechk: true,
            srcDir: path.join(game, 'igm', name), dataDir: path.join(game, 'data'), runtimeDir: '/nonexistent',
            equipment: { getTrainer: (num: number) => trainers[Math.max(0, Math.min(num, trainers.length) - 1)] },
            log: { logLine: async (s: string) => out(s) },
        };
        const problem = await new Ctor(deps).run().then(() => '', (e: Error) => String(e.stack));
        const all = text.join('\n');
        const bad = Object.entries(player).filter(([, v]) => typeof v === 'number' && (!Number.isSafeInteger(v) || v < -1));
        const stuck = !player.dead && player.hp < 1;
        if (problem || bad.length || stuck || /undefined|NaN|\[object/.test(all)) {
            fails += 1;
            if (fails < 5) console.error(name, problem, bad, stuck, all.slice(-500));
        }
        for (const line of text) if (/[A-Za-z]{3}/.test(line)) seen.set(name + ': ' + line.replace(/\d[\d,]*/g, '#').slice(0, 300), 1);
    }
}

const WANTED = ['Waking up at', 'spare bed', 'Red Dragon', 'challenge you to a fight', 'You run for it', 'was killed by',
    'played every question', 'squirrelly little troll', "IT'S GONE", 'wood nymph', 'OLD HAG', 'is not home', 'chased',
    'broke into', 'rummage', 'forgotten how', 'pickle is divine', 'tastes like poo', 'marked by tattoo', 'do not have enough'];

void (async () => {
    await play('grabbag', 40000);
    await play('pickle', 5000);
    const lines = [...seen.keys()];
    const missing = WANTED.filter(w => !lines.some(l => l.includes(w)));
    console.log(`${lines.length} different lines, ${fails} failures, scenes never seen: ${missing.join(', ') || 'none'}`);
    process.exit(fails || missing.length ? 1 : 0);
})();
