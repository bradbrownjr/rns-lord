/**
 * Pickle's Magic Garden - IGM for LORD.ts
 *
 * Ported from the Synchronet LORD add-on in xtrn/lord/pickle (sbbs v3.21e).
 * Unlike the original, choices outside 1-9 are refused, and maximum hit points can't fall below 1.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { IgmDeps } from '@lordts/igm';
import { cp437toUnicode } from '@lordts/util/CP437';
import { prettyInt, random } from '@lordts/util/Util';

type Stat = 'hp' | 'hp_max' | 'forest_fights' | 'gold' | 'bank' | 'def' | 'str' | 'cha' | 'gem';
const STATS: Array<[Stat, string]> = [
    ['hp', 'hit points'], ['hp_max', 'max hitpoints'], ['forest_fights', 'forest fights'],
    ['gold', 'gold'], ['bank', 'bank gold'], ['def', 'defense'], ['str', 'strength'],
    ['cha', 'charm'], ['gem', 'gems'],
];
const ROWS = Array.from({ length: 9 }, (_, i) => ({ key: String(i + 1), label: `Row ${i + 1}` }));

export default class Pickle {
    static get desc(): string { return '`0T`2ravel `0T`2o Other Places Pickles'; }

    constructor(private readonly deps: IgmDeps) {}

    private async picture(name: string): Promise<void> {
        const { io } = this.deps;
        if (!io.ansi) return;
        const text = cp437toUnicode(fs.readFileSync(path.join(this.deps.srcDir, name), 'latin1'));
        for (const line of text.split(/\r?\n/)) io.print(line + '\r\n');
        io.print('\x1b[0m');
    }

    async run(): Promise<void> {
        const { io, player } = this.deps;
        io.sclrscr();
        await io.lln('`5Welcome to Other Places Pickles!');
        await io.lln('`2Home of the Pickle Goddess!');
        await this.picture('pickle.ans');
        await io.moreNoMail();

        io.sclrscr();
        await this.picture('garden.ans');
        await io.lln('`5The Pickle Goddess has decided to allow you to pick a Pickle from her garden! '
            + 'But choose wisely, not all are great choices! The higher you go, the more potent the pickle!');
        const row = Number(await io.prompt('  `2Which row would you like to pick from? (1-9) `%', ROWS, 'pickle_row'));

        io.sclrscr();
        await io.sln();
        // The house has a slight edge.
        const good = random(100) + 1 < 49;
        const pick = random(STATS.length + 1);
        if (pick === STATS.length) {
            await io.lln('`5You have been marked by tattoo from the Pickle Goddess!');
            player.des1 = 'I have been tagged pwned by the Pickle Goddess!';
        } else {
            const [stat, what] = STATS[pick];
            const amount = Math.floor(player[stat] * row / 100);
            if (amount < 1) {
                await io.lln(`\`5You were about to ${good ? 'gain' : 'lose'} something, but you do not have enough ${what}!`);
                await io.lln('`5Come back later when you level up or have more stuff...');
            } else {
                player[stat] += good ? amount : -amount;
                await io.lln(good
                    ? `\`5This pickle is divine! Your ${what} increased by ${prettyInt(amount)}!`
                    : `\`5This pickle tastes like poo! Your ${what} decreased by ${prettyInt(amount)}!`);
            }
        }
        player.put();
        await io.sln();
        await io.moreNoMail();
    }
}
