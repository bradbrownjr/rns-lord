/**
 * Page-friendly variant of LORD.ts's Aragorn's Timer.
 *
 * The original uses a 20-second wall clock that continues while a Reticulum
 * page is travelling. This version preserves the wager and 15 guesses, but
 * does not count network or reading time. Inherits upstream daily reset and
 * once-per-day state handling. Upstream source is GPL-3.0; see vendor/lord-ts.
 */
import Aratime from '../../vendor/lord-ts/igm/aratime/aratime';
import { random } from '../../vendor/lord-ts/src/util/Util';

interface RecordState { played: boolean[]; put(): void }
interface Player { Record: number; gold: number; put(): void }
interface PromptOption { key: string; label: string }
interface GameIO {
    sclrscr(): void;
    lln(text: string): Promise<void>;
    sln(text?: string): Promise<void>;
    lw(text: string): Promise<void>;
    moreNoMail(): Promise<void>;
    prompt(text: string, options: PromptOption[], id: string, config?: object): Promise<string>;
    emitPrompt(id: string, options: PromptOption[], mode?: 'number'): void;
    getstr(opts: object): Promise<string>;
}

export default class PagedAratime extends Aratime {
    async menu(record: RecordState): Promise<void> {
        const { io, player } = this as unknown as { io: GameIO; player: Player };
        io.sclrscr();
        await io.lln("Aragorn offers a guessing game. Wager gold and guess a number from 1 to 1000.");
        await io.lln('You have 15 guesses with no countdown. Leaving after you wager forfeits it. Sessions close after 15 minutes idle.');
        const play = await io.prompt('Play? [N]: ', [{key: 'Y', label: 'Play'}, {key: 'N', label: 'Leave'}], 'aratime_enter', {defaultKey: 'N'});
        if (play !== 'Y') return;
        if (player.gold < 1) {
            await io.lln('You have no gold to wager.');
            await io.moreNoMail();
            return;
        }
        let wager = 0;
        while (!Number.isSafeInteger(wager) || wager < 1 || wager > player.gold) {
            await io.lw('Wager (1 to ' + player.gold + '): ');
            io.emitPrompt('aratime_wager', [], 'number');
            const raw = await io.getstr({len: 10, integer: true});
            wager = /^\d+$/.test(raw) ? Number(raw) : 0;
        }
        record.played[player.Record] = true;
        record.put();
        // Charge before presenting guesses, so a disconnected session cannot
        // abandon a losing wager. A win restores the wager plus the prize.
        player.gold -= wager;
        player.put();
        const answer = random(1000) + 1;
        for (let attempt = 1; attempt <= 15; attempt++) {
            await io.lw('Guess ' + attempt + ' of 15: ');
            io.emitPrompt('aratime_guess', [], 'number');
            const raw = await io.getstr({len: 4, integer: true});
            const guess = /^\d+$/.test(raw) ? Number(raw) : 0;
            if (guess === answer) {
                const winnings = Math.round(wager / 2);
                player.gold += wager + winnings;
                player.put();
                await io.lln('Correct! You win ' + winnings + ' gold.');
                await io.moreNoMail();
                return;
            }
            if (attempt < 15) await io.lln(guess > answer ? 'Too high.' : 'Too low.');
        }
        await io.lln('No guesses left. The number was ' + answer + '. You lose ' + wager + ' gold.');
        await io.moreNoMail();
    }
}
