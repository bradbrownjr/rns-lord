/**
 * The Grab Bag - IGM for LORD.ts
 *
 * Ported from The Grab Bag v1.1 by Mortifis, a Synchronet LORD add-on in xtrn/lord/grabbag
 * (sbbs v3.21e). Differences from the original:
 * - The sexual scenes and their picture are left out. Those visits have other endings.
 * - Fights offer attack, stats and run. LORD.ts add-ons can't reach the game's class skills.
 * - Sleeping over is remembered until the next visit. LORD.ts has no way to wake a player
 *   up somewhere else.
 * - LORD.ts doesn't keep a fairy caught in an add-on, so the fairy heals you instead.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { IgmDeps } from '@lordts/igm';
import type { Monster } from '@lordts/core/types';
import { prettyInt, random } from '@lordts/util/Util';
import { RIDDLES } from './words';

interface Visit { day?: number; sleptAt?: string }
type Choice = [key: string, text: string];
/** Seth and Jennie have the same cabin scenes. */
interface Host { name: string; he: string; him: string; his: string; weapon: string }

const SETH: Host = { name: 'Seth Able', he: 'He', him: 'him', his: 'his', weapon: 'Battle Axe' };
const JENNIE: Host = { name: 'Jennie', he: 'She', him: 'her', his: 'her', weapon: 'Crystal Shard' };
const VIOLET: Host = { name: 'Violet', he: 'She', him: 'her', his: 'her', weapon: 'Serving Tray' };

/** Thrown to go back to town from any scene. */
class Leave extends Error {}

export default class GrabBag {
    static get desc(): string { return '`$T`0he `$G`0rab `$B`0ag'; }

    private man = 0;

    constructor(private readonly deps: IgmDeps) {}

    async run(): Promise<void> {
        try {
            await this.enter();
        } catch (e) {
            if (!(e instanceof Leave)) throw e;
        }
        this.deps.player.put();
    }

    // -- Text -----------------------------------------------------------------

    private async say(...lines: string[]): Promise<void> {
        for (const line of lines) await this.deps.io.lln(line);
        await this.deps.io.sln();
    }

    private async more(): Promise<void> { await this.deps.io.moreNoMail(); }

    private async head(title: string): Promise<void> {
        await this.deps.io.lln('`r0`0`2`c  `%' + title, 0);
        await this.say(this.deps.io.divider(0, '`0'));
    }

    private async slow(text: string, ms = 10): Promise<void> {
        if (!this.deps.io.ansi) return this.deps.io.lw(text);
        for (const ch of text) {
            this.deps.io.sw(ch);
            await this.pause(ms);
        }
    }

    /** Pages have nobody watching the letters arrive, so only a terminal waits. */
    private async pause(ms: number): Promise<void> {
        if (this.deps.io.ansi) await this.deps.io.mswait(ms);
    }

    /** "...A HORSE!" one letter at a time. */
    private async reveal(before: string, text: string): Promise<void> {
        const { io } = this.deps;
        await io.lw(before + ' `%', 2);
        for (let i = 0; i < 3; i++) {
            await this.pause(600);
            io.sw('.');
        }
        await this.slow(' ' + text);
        await io.sln();
        await io.sln();
    }

    /** Any key that isn't listed picks the default. */
    private async ask(id: string, fallback: string, choices: Choice[]): Promise<string> {
        const { io } = this.deps;
        for (const [key, text] of choices) await io.lln('`2(`0' + key + '`2) ' + text);
        return io.prompt('  `2You decide to ... (`$' + fallback + '`2) `%',
            choices.map(([key, label]) => ({ key, label })), 'grabbag_' + id, { defaultKey: fallback });
    }

    private drawMan(x: number): void {
        const { io } = this.deps;
        const y = 20;
        if (this.man) {
            for (const [dx, dy, blank] of [[0, -1, ' '], [-1, 0, '   '], [-1, 1, '   ']] as const) {
                io.gotoxy(this.man + dx, y + dy);
                io.sw(blank);
            }
        }
        io.gotoxy(x, y - 1); io.foreground(14); io.sw('o');
        io.gotoxy(x - 1, y); io.sw('<'); io.foreground(4); io.sw('█'); io.foreground(14); io.sw('>');
        io.gotoxy(x - 1, y + 1); io.sw("/'>");
        this.man = x;
    }

    private async walk(): Promise<void> {
        const { io } = this.deps;
        if (!io.ansi) return;
        for (let x = 5; x <= 50; x += 5) {
            this.drawMan(x);
            await io.mswait(300);
        }
        this.man = 0;
        for (const y of [21, 20, 19]) {
            io.gotoxy(1, y);
            io.cleareol();
        }
    }

    // -- Going home -----------------------------------------------------------

    private async home(kind = 'fun'): Promise<never> {
        const { io } = this.deps;
        await io.lln('`2You have had a `$' + kind + '`2 visit to the Grab Bag today.');
        await io.lw('`2You continue on your way back to `4', 2);
        await this.slow('... The Realm!', 40);
        await io.sln();
        await this.pause(800);
        throw new Leave();
    }

    private tenth(): number { return Math.round(this.deps.player.exp / 10); }

    private trainer() {
        return this.deps.equipment.getTrainer(Math.min(this.deps.player.level, 11));
    }

    // -- Fighting -------------------------------------------------------------

    private monster(): Monster {
        const all = JSON.parse(fs.readFileSync(path.join(this.deps.dataDir, 'monsters.json'), 'utf8')) as Monster[];
        const { level } = this.deps.player;
        const tier = level === 1 || random(6) !== 2 ? level - 1 : random(level);
        return { ...all[Math.min(tier * 11 + random(10), all.length - 1)] };
    }

    private async enemyHits(op: Monster): Promise<void> {
        const { io, player } = this.deps;
        const half = Math.floor(op.str / 2);
        const hit = random(half) + half - player.def;
        if (hit < 1) {
            await io.lln('`%** `0' + op.name + '`2 misses you completely! `%**');
            return;
        }
        player.hp = Math.max(0, player.hp - hit);
        await io.lln('`4** `0' + op.name + ' `2hits with its `0' + op.weapon + ' `2for `4' + prettyInt(hit) + ' `2damage! `4**');
    }

    /** True if the player is still standing: they won, or ran. */
    private async fight(op: Monster): Promise<'won' | 'ran' | 'lost'> {
        const { io, player } = this.deps;
        if (random(99) + 1 > 90) {
            await io.lln('`0' + op.name + ' `2surprises you.');
            await this.enemyHits(op);
        } else {
            await io.lln('`2Your skill allows you to get the first strike.');
        }
        while (player.hp > 0) {
            await io.sln();
            await io.lln('`2Your Hitpoints : `0' + prettyInt(player.hp));
            await io.lln('`2' + op.name + "`2's Hitpoints : `0" + prettyInt(op.hp));
            await io.sln();
            const ch = await io.prompt('  `2(`5A`2)ttack  (`5S`2)tats  (`5R`2)un  [`5A`2] : `%', [
                { key: 'A', label: 'Attack' }, { key: 'S', label: 'Stats' }, { key: 'R', label: 'Run' },
            ], 'battle', { defaultKey: 'A', leadingBlank: false });
            if (ch === 'S') {
                await io.showStats();
                continue;
            }
            if (ch === 'R') {
                if (random(9) !== 1) {
                    await this.say('`2You run for it, and get away!');
                    return 'ran';
                }
                await io.lln('`0' + op.name + ' `2sees you!');
                await this.enemyHits(op);
                continue;
            }
            const half = Math.floor(player.str / 2);
            let hit = random(half) + half;
            if (random(10) + 1 + (player.amulet ? 2 : 0) > 9) {
                hit *= 3;
                await io.lln('`%**POWER MOVE**');
            }
            hit = Math.max(1, hit);
            op.hp -= hit;
            await io.lln('`2You hit `0' + op.name + '`2 for `0' + prettyInt(hit) + ' `2damage!');
            if (op.hp < 1) {
                await io.sln();
                if (op.death) await io.lln(op.death.trim());
                if (op.exp) {
                    await io.lln('`2You receive `%' + prettyInt(op.gold) + ' `2gold and `%' + prettyInt(op.exp) + ' `2experience!');
                    player.gold += op.gold;
                    player.exp += op.exp;
                }
                await io.sln();
                return 'won';
            }
            await this.enemyHits(op);
        }
        return 'lost';
    }

    /** A lost fight costs what one in the forest does: your gold, a tenth of your experience and the day. */
    private async battle(op: Monster): Promise<boolean> {
        const { io, player, log } = this.deps;
        await this.more();
        const result = await this.fight(op);
        if (result !== 'lost') return result === 'won';
        player.dead = true;
        player.hp = 0;
        player.gold = 0;
        player.exp -= this.tenth();
        player.put();
        await io.deadScreen(op);
        await log.logLine('`5' + player.name + ' `2was killed by `0' + op.name + ' `2near `$The Grab Bag`2.');
        throw new Leave();
    }

    // -- The guessing game ----------------------------------------------------

    private async guessing(who: string): Promise<void> {
        const { io, player } = this.deps;
        await io.lln('`2Since you are here, would you like to play a little game?');
        if (await this.ask('game', 'Y', [['Y', 'Yes'], ['N', 'No']]) === 'N') return;
        await this.head('Playing a game with ' + who);
        await this.say('`2Excellent. This is a Guessing Game.',
            '`2I will give you clues and you try to guess what I am thinking of.');
        const left = [...RIDDLES];
        const total = 5;
        let points = 0;
        let played = 0;
        while (played < total) {
            const [answer, clues, quick, slow, worth] = left.splice(random(left.length), 1)[0];
            played += 1;
            let right = false;
            for (let n = 0; n < clues.length && !right; n++) {
                await io.lw('`$' + clues[n] + '. `2Your guess? `%', 2);
                io.emitPrompt('grabbag_guess', [], 'line');
                const guess = (await io.getstr({ len: 25, c: 1, c1: 15 })).trim().toUpperCase();
                await io.sln();
                if (guess.includes(answer)) {
                    right = true;
                    points += player.level * worth;
                    await this.say('`0CORRECT!', '`6' + (n < 3 ? quick : slow));
                } else {
                    await io.lln('`4NOPE!' + (n < clues.length - 1 ? ' `0Try again' : ''));
                }
            }
            if (!right) await this.say('`0The answer is `%' + answer);
            if (played === total) {
                await this.say('`%"I am very tired,"`0 ' + who + ' says. `%"I think you should leave now! '
                    + "Come visit me at Turgon's.\"");
                break;
            }
            await io.lln('`2There are ' + (total - played) + ' remaining. Play again?');
            if (await this.ask('again', 'Y', [['Y', 'Yes'], ['N', 'No']]) === 'N') break;
        }
        points *= 6;
        player.exp += points;
        await this.say('`0You gained `%' + prettyInt(points) + ' `0Experience!');
        if (played === total) {
            const gold = player.level * 1000;
            player.gold += gold;
            await this.say('`2You played every question!', '`0You gain an extra `%' + prettyInt(gold) + ' Gold Coins');
        }
        await this.more();
    }

    // -- Cabins ---------------------------------------------------------------

    private async sleep(where: string): Promise<never> {
        this.save({ sleptAt: where });
        await this.say('`0You feel very tired and drift off into a deep sleep!');
        await this.pause(1000);
        await this.home('restful');
        throw new Leave();
    }

    private async wake(where: string): Promise<void> {
        const { player, log } = this.deps;
        await this.head('Waking up at ' + where + "'s");
        await this.say('`2You slowly open your eyes, and see ' + where + ' making coffee.',
            '`2After a pleasant chat, you get up, don your `$' + player.arm + '`2, pick up your `$'
            + player.weapon + ' `2and head back to `8The `$Grab Bag`2.', '', '`%YOU GAIN 2 FOREST FIGHTS');
        player.forest_fights += 2;
        await log.logLine('`5' + player.name + ' `0slept at ' + where + "'s Cabin");
        await this.more();
    }

    /** Knock, walk in or go home, for every cabin. */
    private async door(name: string): Promise<'K' | 'W'> {
        const { player } = this.deps;
        await this.head('Going to ' + name + "'s Cabin");
        await this.say("`2You decide that making an uninvited visit to `%" + name + "'s Cabin `2seems like a good idea.");
        await this.walk();
        await this.head('Arriving at ' + name + "'s Cabin");
        await this.deps.io.lln('`2When you finally arrive you stop and contemplate whether you should ...');
        const ch = await this.ask('door', 'H', [
            ['K', 'Knock on the door'], ['W', "Walk in like you're best friends"], ['H', 'Head back to town'],
        ]);
        if (ch !== 'H') return ch as 'K' | 'W';
        const exp = Math.round(player.exp / 20);
        player.cha += 1;
        player.exp += exp;
        await this.say('`2You figure that perhaps you should have been a little more courteous '
            + 'and not have just shown up uninvited.', '', '`0You gained `$' + prettyInt(exp) + ' Experience `2and `$1 Charm!');
        await this.more();
        return this.home();
    }

    private async tea(host: Host): Promise<void> {
        await this.say('`2' + host.he + ' invites you in and pours you a cup of tea.',
            '`2After a pleasant visit you decide to head back to town.');
        await this.more();
    }

    private async cabin(host: Host): Promise<never> {
        const { player, storage, log } = this.deps;
        const seen = host === SETH ? JENNIE : SETH;
        if (await this.door(host.name) === 'K') {
            await this.head('Knocking on ' + host.name + "'s Door");
            await this.deps.io.lln('`2You politely knock on ' + host.name + "'s door.");
            switch (random(3)) {
                case 0: {
                    const exp = this.tenth();
                    await this.reveal('`2Moments later, the door opens and you are greeted by', 'a smiling ' + host.name + '!');
                    await this.tea(host);
                    player.exp += exp;
                    player.cha += 2;
                    await this.say('`2For being polite you receive `%' + prettyInt(exp) + ' Experience.',
                        '`2Your Charm increases by `$2');
                    if (player.cha > 50) {
                        player.gold += 1000;
                        player.forest_fights += 2;
                        await this.say('`2On your way back to town you find `$1000 Gold Coins');
                        storage.appendConversation('bar', ['  `%' + seen.name + ':',
                            '  `2' + player.name + ', why were you visiting ' + host.name + ' today?'], 18);
                    }
                    return this.home();
                }
                case 1:
                    await this.reveal('`2Moments later, the door opens and you are greeted by', 'a very angry ' + host.name + '!');
                    await this.say('`%' + host.name + ' `2promptly kicks you in the shins, and you fall to the ground '
                        + 'crying like a baby!', '`2' + host.he + ' then grabs you by your ' + player.arm
                        + ' and drags you off of ' + host.his + ' porch!');
                    await this.more();
                    player.gold += 100;
                    await this.say('`2After you recover, you get up and head back to town.',
                        '`2On the way, you find `$100 Gold Coins');
                    return this.home('painful');
                default:
                    await this.reveal('`2You are greeted by', 'deafening silence!');
                    player.forest_fights += 2;
                    player.exp += 100;
                    player.cha += 1;
                    await this.say('`2' + host.name + ' is not home!',
                        '`2You turn away from the door and head back to town with a glum feeling.',
                        '', '`%SOMEWHERE MAGIC HAS HAPPENED!');
                    return this.home('disappointing');
            }
        }
        await this.head('Breaking into ' + host.name + "'s Cabin");
        await this.say('`2You decide that knocking is above you so you just open the door and walk in.');
        if (random(2) === 0) {
            await this.tea(host);
            player.exp += 10;
            player.cha -= 1;
            await this.say('`2For being so rude, you only receive `%10 Experience.', '`2Your Charm decreases by `$1');
            return this.home();
        }
        await this.say('`%' + host.name + ' `0sees you, screams and grabs ' + host.his + ' `$' + host.weapon + '!',
            '`0' + host.he + ' lunges at you and strikes your `%' + player.arm);
        await this.more();
        const lost = Math.max(0, player.hp - 1);
        player.hp = 1;
        await this.say('`2You quickly turn and run out through the open door.', '', '`%YOU LOSE ' + prettyInt(lost) + ' HIT POINTS');
        await log.logLine('`%' + host.name + ' `0chased `$' + player.name + ' `0out of ' + host.his + ' cabin!');
        return this.home('painful');
    }

    /** Violet or Seth finds you selling the map. */
    private async invited(host: Host): Promise<never> {
        const { player, log } = this.deps;
        await this.head(host.name + ' invited you to ' + host.his + ' Cabin');
        await this.say('`%' + host.name + ' `0invites you to ' + host.his + ' nearby Cabin for supper.',
            '`0You trade stories by the fire until long after dark.');
        player.exp += 1000;
        player.cha += 1;
        await this.say('`%YOU GAIN 1000 EXPERIENCE AND 1 CHARM!', '', '`%' + host.name + ' `0offers you the spare bed for the night.');
        await log.logLine('`5' + player.name + ' `0was invited to ' + host.name + "'s Cabin");
        if (await this.ask('stay', 'D', [['A', 'Accept'], ['D', 'Decline']]) === 'A') await this.sleep(host.name);
        const work = ['adventuring', 'Death Knight business', 'Magic Casting', 'Thieving'][player.clss] ?? 'adventuring';
        await this.say('`%"Thank you, ' + host.name + ', but I have to be getting back to my ' + work + '."`0, you say as you head back to town.');
        await this.more();
        return this.home('good');
    }

    /** The trainer turns out to be a monster. */
    private async changeling(name: string, mood: string): Promise<never> {
        const { player, log } = this.deps;
        const op = this.monster();
        await this.say('`%"WHAT IN TARNATION DO YOU WANT, KID?"`0, ' + name + ' yells.');
        await this.more();
        await this.say('`0Suddenly, right before your eyes, ' + name + ' changes and turns into `6' + op.name + '`0!',
            '`0It draws its `$' + op.weapon + ' `0and lunges at you.',
            '`0You draw your `$' + player.weapon + ' `0and prepare to battle.');
        if (await this.battle(op)) {
            await this.say('`0' + name + ', er, I mean `6' + op.name + '`0, falls backwards.');
        }
        await this.say('`0You take the opportunity to get out of there as fast as you can!');
        await log.logLine('`5' + player.name + ' `0battled the ' + mood + ' monster `6' + op.name);
        await this.more();
        return this.home('frightening');
    }

    private async drinks(name: string): Promise<never> {
        const { player } = this.deps;
        await this.say('`0' + name + ' says `%"Hey, ' + player.name + ', come on in and have a drink."');
        if (await this.ask('drink', 'S', [['A', 'Accept'], ['S', 'Say thank you but leave']]) === 'A') {
            await this.head('Having a Drink with ' + name);
            await this.say('`2After a few drinks and some laughs ' + name + ' says, `%"Hey, kid, what do you want to do now?"');
            const ch = await this.ask('after', 'S', [
                ['A', 'Ask for a place to sleep it off'], ['P', 'Play a game'], ['S', 'Say thank you and leave'],
            ]);
            if (ch === 'A') {
                await this.say('`2You ask if he has a comfortable place to lie down.',
                    '`%"Ya, sure, out in the barn if you want,"`2 he says.');
                await this.more();
                await this.sleep(name);
            }
            if (ch === 'P') {
                await this.guessing(name);
                return this.home();
            }
        }
        const exp = player.level * 10;
        player.exp += exp;
        await this.say('`%"Sorry, but I really have to go, thank you!"`0 you say as you turn around and leave.',
            '', '`$You gain ' + prettyInt(exp) + ' Experience!');
        return this.home();
    }

    private async trainerCabin(): Promise<never> {
        const { player, log } = this.deps;
        const { name, weapon } = this.trainer();
        const small = player.level * 10;
        if (await this.door(name) === 'K') {
            await this.head('Knocking on ' + name + "'s Door");
            await this.deps.io.lln('`2As a courteous Warrior, you politely knock on ' + name + "'s door.");
            const seen = '`2After some time, the large wooden door slowly opens and you can tell immediately that ' + name + ' is';
            switch (random(5)) {
                case 0:
                    await this.reveal(seen, 'drunk!');
                    return this.changeling(name, 'drunk');
                case 1: {
                    await this.reveal(seen, 'annoyed!');
                    await this.deps.io.lln('`0' + name + ' looks at you, perturbed, and asks `%"What in tarnation do you want, kid?"');
                    const ch = await this.ask('annoyed', 'J', [
                        ['J', 'Just wanted to say hello'], ['T', 'To challenge you to a fight, ' + name], ['S', 'Sorry, I made a wrong turn'],
                    ]);
                    if (ch === 'T') {
                        const foe = this.trainer();
                        const won = await this.battle({ name, weapon, str: foe.str, hp: foe.hp, gold: 0, exp: 0, death: '' });
                        await this.say(won ? '`0' + name + ' `0falls backwards and hits his head on the table.'
                            : '`0' + name + ' `0shakes his head as you go.');
                        await log.logLine('`5' + player.name + ' `0broke into `6' + name + "'s `0cabin and attacked him");
                        return this.home('great');
                    }
                    if (ch === 'S') {
                        player.forest_fights += 1;
                        player.exp += small;
                        await this.say('`%"Sorry, ' + name + ', I thought you were someone else!"`2, you say as you turn and walk away.',
                            '', '`0You earned ' + prettyInt(small) + ' Experience');
                        return this.home();
                    }
                    await this.say('`6' + name + ' `0looks at you oddly, then points at the table in the corner of the room.');
                    await this.guessing(name);
                    return this.home();
                }
                case 2:
                    await this.reveal(seen, 'happy to see you!');
                    return this.drinks(name);
                case 3:
                    await this.reveal(seen, 'angry!');
                    return this.changeling(name, 'angry');
                default:
                    await this.reveal(seen, 'busy!');
                    player.exp += small;
                    await this.say('`%"Hey, ' + player.name + ", nice to see you but I am very busy! Come visit me at Turgon's.\"",
                        '', '`$You gain ' + prettyInt(small) + ' Experience');
                    return this.home('disappointing');
            }
        }
        await this.head('Breaking into ' + name + "'s Cabin");
        await this.deps.io.lln("`2You decide that knocking on a Warrior's door is beneath you, so you walk in like you own the place.");
        const seen = '`2As you stand in the small front room you see that `6' + name + '`2 is';
        switch (random(5)) {
            case 0:
                await this.reveal(seen, 'not even at home!');
                await this.deps.io.lln('`0You take a minute to rummage through his belongings and find');
                await this.treasure(random(3));
                await log.logLine('`%' + name + ' `0reported a break in at his cabin');
                return this.home();
            case 1:
                await this.reveal(seen, 'drunk!');
                return this.changeling(name, 'drunk');
            case 2:
                await this.reveal(seen, 'busy honing his ' + weapon + '.');
                player.exp += small;
                await this.say('`%"Oh, sorry, I didn\'t mean to disturb you,"`0 you say as you turn to leave.',
                    '`%"HEY!"`0, ' + name + ' yells, `%"Thanks for dropping by. I have a big training session tomorrow. '
                    + 'Here, take something for your troubles!"', '', '`0You gain `$' + prettyInt(small) + ' `0Experience!');
                return this.home();
            case 3:
                await this.reveal(seen, 'happy to see you!');
                return this.drinks(name);
            default:
                await this.reveal(seen, 'pleasantly surprised!');
                await this.say('`6' + name + ' `0looks at you oddly, then points at a table in the corner of the room.');
                await this.guessing(name);
                player.forest_fights += 3;
                await this.say('`$YOU GAIN 3 FOREST FIGHTS');
                return this.home();
        }
    }

    /** Things found lying around: a tooth, an amulet or a fairy. */
    private async treasure(which: number): Promise<void> {
        const { player, log } = this.deps;
        if (which === 0) {
            const hp = Math.max(1, Math.round(player.hp / 2));
            player.hp += hp;
            await this.reveal('', "A DRAGON'S TOOTH!");
            await this.say('`2YOUR HIT POINTS INCREASE BY `$' + prettyInt(hp));
        } else if (which === 1) {
            player.amulet = true;
            await this.reveal('', 'AN AMULET OF ACCURACY!');
            await log.logLine('`5' + player.name + ' `0found an `$Amulet of Accuracy');
        } else {
            player.hp = Math.max(player.hp, player.hp_max);
            await this.reveal('', 'A SLEEPING FAIRY!');
            await this.say('`0It wakes, blows you a kiss and flies away. `%YOU FEEL MUCH BETTER!');
        }
    }

    private async lostChild(): Promise<void> {
        const { player, log } = this.deps;
        player.kids += 1;
        await this.reveal('', 'A LOST CHILD!');
        await log.logLine('`5' + player.name + ' `2found a missing child in the forest!');
    }

    private async horse(): Promise<void> {
        this.deps.player.horse = true;
        await this.reveal('', 'A HORSE!');
    }

    // -- The map --------------------------------------------------------------

    private async map(who: string, visit: () => Promise<never>): Promise<never> {
        const { player } = this.deps;
        await this.head('Looking at a map to ' + who + "'s Cabin");
        await this.say('`2You pick up the map and are surprised at what you have found! You contemplate what you should do.');
        const ch = await this.ask('map', 'F', [
            ['F', 'Follow the map to ' + who + "'s Cabin"], ['L', 'Leave it there and look for something else'],
            ['T', 'Take the map and try to sell it'],
        ]);
        if (ch === 'F') return visit();
        if (ch === 'T') return this.sell(who);
        await this.deps.io.lln('`0You figure a map is useless so you discard it. You continue on your way and stumble across');
        switch (random(5)) {
            case 0:
                player.weapon = 'Rubber Chicken';
                await this.reveal('', 'A RUBBER CHICKEN');
                break;
            case 1: {
                const gold = player.level * 25;
                player.gold += gold;
                await this.reveal('', 'A BAG WITH ' + prettyInt(gold) + ' GOLD COINS');
                break;
            }
            case 2:
                player.gem += player.weapon_num;
                await this.reveal('', prettyInt(player.weapon_num) + ' GEMS');
                break;
            case 3:
                player.cha -= 1;
                await this.reveal('', 'A USED HANKY!');
                await this.say('`0YOU LOSE `$1 `0CHARM!');
                break;
            default: {
                const exp = this.tenth();
                player.exp += exp;
                await this.reveal('', prettyInt(exp) + ' EXPERIENCE POINTS');
            }
        }
        return this.home('good');
    }

    private async sell(who: string): Promise<never> {
        const { player, log } = this.deps;
        await this.head('Selling the Map to ' + who + "'s Cabin");
        await this.say('`2You decide that visiting `%' + who + ' `2is a waste of time, so you tuck the map away '
            + 'in your pocket and hope you find someone to sell it to!');
        await this.more();
        await this.say('`2You seem to walk for hours when you notice you made it all the way back to the edge of town!');
        switch (random(5)) {
            case 0:
                return this.troll(who);
            case 1:
                await this.say('`2Just as you are about to give up, an `6OLD HAG `2jumps out from behind a tree, '
                    + 'snatches the map from your pocket and runs away.');
                await this.deps.io.lln('`2You look down, and see that she dropped something.');
                if (!player.horse) await this.horse();
                else if (!player.amulet) await this.treasure(1);
                else {
                    player.forest_fights += player.level;
                    await this.reveal('', prettyInt(player.level) + ' FOREST FIGHTS');
                }
                return this.home('good');
            case 2:
                player.forest_fights += 2;
                await this.say('`2As you approach The Realm, you start to feel as though you should have visited `0'
                    + who + "'s Cabin!", '', '`%YOU WASTED YOUR TRIP INTO THE FOREST!');
                return this.home('disappointing');
            case 3:
                player.cha += 2;
                player.exp += 100;
                await this.say('`2A wood nymph steps out from between the trees. She is older than the forest and knows '
                    + 'every path in it, so she has no use for a map. She walks you to the edge of town and tells you '
                    + 'of the days before men turned into monsters.', '', '`0You gain `$100 `0Experience and `$2 `0Charm');
                return this.home('good');
            default: {
                const host = player.sex === 'M' ? VIOLET : SETH;
                await this.deps.io.lln('`2You hear rustling in the bushes, you turn around and see');
                if (random(3) === 0) return this.dream(player.sex === 'M' ? 'Barak' : 'Violet');
                await this.reveal('', host.name + '!');
                if (random(2) === 0) return this.invited(host);
                const exp = player.level * 10;
                player.exp += exp;
                player.forest_fights += 2;
                await this.say('`%"YOU LITTLE CHEAT!"`0, ' + host.name + ' yells as ' + host.he.toLowerCase()
                    + ' grabs the map from your pocket and runs off into the bushes.',
                    '`2Oh well, you think to yourself as you continue on your way back to town.',
                    '', '`%You gain ' + prettyInt(exp) + ' Experience');
                await log.logLine('`%' + host.name + ' `0took a map from `5' + player.name);
                return this.home('disappointing');
            }
        }
    }

    private async troll(who: string): Promise<never> {
        const { player } = this.deps;
        const gold = player.level * 1000;
        const exp = this.tenth();
        await this.say('`2Just as you were losing hope, a squirrelly little troll jumps out of the bushes!');
        await this.more();
        await this.head('Selling the Map to a Squirrelly Troll');
        await this.deps.io.lln('`%"I saw you found a map to ' + who + "'s Cabin. Would you like to sell it for, say, `$"
            + prettyInt(gold) + ' `%GOLD COINS?"');
        if (await this.ask('troll', 'Y', [['Y', 'Yes'], ['N', 'No']]) === 'N') {
            player.gem += 3;
            await this.say('`%"FINE!"`2, he says as he slips away into the darkness.',
                '`2You look at the ground and see that he dropped `$3 GEMS!');
            return this.home('disappointing');
        }
        player.exp += exp;
        if (random(2) === 0) {
            await this.say('`2You accept the offer and reach into your pocket for the map. `%BUT?! `2IT\'S GONE!',
                '`0The freaky looking Troll sneers at you and disappears into the Forest.',
                '', '`2YOU GET `$' + prettyInt(exp) + ' `2EXPERIENCE ANYWAY!');
            return this.home('good');
        }
        player.gold += gold;
        await this.say('`2You accept the offer and hand the map over to the Troll!',
            '`2You head back to town `$' + prettyInt(gold) + ' `2GOLD COINS richer!',
            '`2You also get `$' + prettyInt(exp) + ' `2Experience.');
        return this.home('good');
    }

    /** A fight with the Red Dragon that turns out to be a dream, so losing it isn't the end. */
    private async dream(other: string): Promise<never> {
        const { player, log } = this.deps;
        const he = other === 'Barak' ? 'he' : 'she';
        await this.reveal('', other + '!');
        await this.say('`%"YOU CHEAT!"`0, ' + other + ' yells as ' + he + ' lunges at you!',
            '`0' + other + ' has so much rage that right before your eyes, ' + he + ' morphs into `4The Red Dragon`0!');
        await this.more();
        const dragon = JSON.parse(fs.readFileSync(path.join(this.deps.dataDir, 'dragon.json'), 'utf8')) as Monster;
        await this.fight({ ...dragon, gold: 0, exp: 0 });
        const exp = this.tenth();
        player.hp = 1;
        player.exp += exp;
        await this.say('`0You jolt awake. Was this just a dream?', '`0Is `%' + other.toUpperCase() + ' `0actually `4The Red Dragon`0?',
            '`0No one will ever know for sure!', '', "`$Just to be sure you're ok, you should go see the Healer!",
            '', '`%YOU GAINED ' + prettyInt(exp) + ' EXPERIENCE!');
        await log.logLine('`5' + player.name + ' `0realizes it was just a dream, or was it?');
        return this.home('frightening');
    }

    // -- The two ways to play -------------------------------------------------

    private async search(): Promise<never> {
        const { player, log } = this.deps;
        await this.head('Searching The Forest');
        await this.say("`2You decide that you'd rather take your chances searching for items other Warriors "
            + 'may have lost while trudging through The Forest.');
        await this.more();
        await this.walk();
        await this.deps.io.lln('`2After some time, you stumble across something. You stop, bend down and pick up');
        switch (random(11)) {
            case 0: await this.treasure(0); break;
            case 1: {
                const hp = Math.min(player.hp - 1, Math.round(player.hp / 10));
                player.hp -= hp;
                player.weapon = 'Rusty Sword';
                await this.reveal('', 'A RUSTY SWORD!');
                await this.say('`0YOU LOSE `%' + prettyInt(hp) + ' `0HIT POINTS');
                break;
            }
            case 2: await this.treasure(1); break;
            case 3: {
                const host = player.sex === 'M' ? JENNIE : SETH;
                await this.reveal('', 'A MAP TO ' + host.name.toUpperCase() + "'S CABIN!");
                await this.more();
                return this.map(host.name, () => this.cabin(host));
            }
            case 4: {
                const { name } = this.trainer();
                await this.reveal('', 'A MAP TO ' + name.toUpperCase() + "'S CABIN!");
                await this.more();
                return this.map(name, () => this.trainerCabin());
            }
            case 5: await (player.horse ? this.lostChild() : this.horse()); break;
            case 6: await this.lostChild(); break;
            case 7: await this.treasure(2); break;
            case 8: {
                const gold = player.hp_max * 5;
                player.gold += gold;
                await this.reveal('', 'A POUCH WITH ' + prettyInt(gold) + ' GOLD COINS');
                break;
            }
            case 9: {
                const gems = Math.max(3, player.level);
                player.gem += gems;
                await this.reveal('', 'A POUCH WITH ' + prettyInt(gems) + ' GEMS');
                break;
            }
            default: {
                const op = this.monster();
                await this.reveal('', 'A SLEEPING MONSTER!');
                await this.say('`0You startle the Monster awake. It jumps to its feet, draws its `6' + op.weapon
                    + ' `0and lunges at you yelling `%"Why you wake `6' + op.name + '`%?"');
                await log.logLine('`5' + player.name + ' `0startled the monster `6' + op.name);
                await this.battle(op);
            }
        }
        await this.more();
        return this.home();
    }

    private async climb(): Promise<never> {
        const { player, io } = this.deps;
        await this.head('Taking Your Chances');
        await this.say('`0You look up at the ominous set of stairs rising before you. '
            + 'As you take a deep breath you begin the strenuous climb.');
        await this.more();
        await this.say('`0After some time, you reach the platform at the top. You look over the railing, '
            + 'and the tree tops seem like small plants!');
        await this.more();
        await this.say('`0You take another deep breath and reach your hand into the bag! Suddenly, you feel something '
            + 'grab your arm and start pulling on it! You feel your arm stretch, like it was a `$Rubber Band!');
        await this.more();
        await io.lln('`2Just as you feel as though your arm is about to be pulled out of its socket, your hand touches something');
        switch (random(10)) {
            case 0: {
                const gold = 11 * player.hp_max;
                player.gold += gold;
                await this.reveal('', 'YOU FOUND A POUCH WITH ' + prettyInt(gold) + ' GOLD IN IT!');
                break;
            }
            case 1: {
                const gems = 2 + player.level;
                player.gem += gems;
                await this.reveal('', 'YOU FOUND A POUCH WITH ' + prettyInt(gems) + ' GEMS IN IT!');
                break;
            }
            case 2: {
                const exp = Math.round(player.exp / 5);
                player.exp += exp;
                await this.reveal('', 'YOU FOUND ' + prettyInt(exp) + ' EXPERIENCE POINTS!');
                break;
            }
            case 3:
                player.forest_fights += 3;
                await this.reveal('', 'YOU FOUND 3 FOREST FIGHTS');
                break;
            case 4:
                player.pvp_fights += 1;
                await this.reveal('', 'YOU SNATCHED UP 1 USER BATTLE');
                break;
            case 5: {
                const str = Math.max(0, Math.min(player.str - 1, Math.max(1, Math.round(player.str / 10))));
                player.str -= str;
                await this.reveal('', 'YOU GOT BITTEN BY A VENOMOUS SNAKE!');
                await this.say('`0YOU LOSE `%' + prettyInt(str) + ' `0STRENGTH');
                break;
            }
            case 6: {
                const exp = this.tenth();
                player.exp -= exp;
                await this.reveal('', 'YOU GRABBED AN EMPTY POUCH!');
                await this.say('`0YOU LOSE `%' + prettyInt(exp) + ' `0EXPERIENCE');
                break;
            }
            case 7: {
                const hp = player.hp + player.level;
                player.hp += hp;
                await this.reveal('', 'YOU FOUND ' + prettyInt(hp) + ' HIT POINTS');
                break;
            }
            case 8: {
                const host = player.sex === 'M' ? VIOLET : SETH;
                player.cha += player.level;
                await this.reveal('', 'YOU FOUND A DINNER INVITATION FROM ' + host.name.toUpperCase() + '!');
                await this.say('`0YOUR CHARM GOES UP BY `%' + prettyInt(player.level));
                break;
            }
            default: await (player.horse ? this.lostChild() : this.horse());
        }
        await this.more();
        return this.home();
    }

    private async about(): Promise<void> {
        await this.head('What is The Grab Bag');
        await this.say('`0The Grab Bag presents random events. It could be a very fast played game where all you get is a '
            + 'quick reward, or get hit with a penalty and lose something.', '',
            '`0If you are lucky, you will find a map, which then offers more rewards or a penalty, a place to stay '
            + 'for the night, a Monster to battle, or even `4T`%he `4R`%ed `4D`%ragon`0!', '',
            '`2By Mortifis. Converted for LORD.ts and edited for a family audience, so some scenes differ from the original.');
        await this.more();
    }

    private save(visit: Visit): void {
        const { storage, player, state } = this.deps;
        storage.setIgmData('grabbag', player.Record, { day: state.days, ...visit });
    }

    private async enter(): Promise<void> {
        const { io, player, state, storage } = this.deps;
        const last = (storage.getIgmData('grabbag', player.Record) ?? {}) as Visit;
        await this.head('`$The Grab Bag');
        if (last.day === state.days || player.forest_fights < 1) {
            await this.say('`2As you begin your journey, you suddenly feel confused. It seems you have forgotten how to '
                + 'get there. You turn around and head back to town.', '', "`$Maybe tomorrow `2you'll remember the way!");
            await this.more();
            return;
        }
        if (last.sleptAt) {
            await this.wake(last.sleptAt);
            storage.setIgmData('grabbag', player.Record, { day: last.day });
        }
        for (;;) {
            await this.head('The Grab Bag');
            await this.say('`3Edited for a family audience.');
            await this.say("`2Feeling lucky, you decide to take a chance to score some free stuff. It's a long journey "
                + 'and you are rather tired when you finally arrive at `$The Grab Bag.');
            const ch = await this.ask('main', 'C', [
                ['C', 'Climb the stairs'], ['S', 'Search the forest instead'], ['W', 'What is this'], ['H', 'Head back to town'],
            ]);
            if (ch === 'W') {
                await this.about();
                continue;
            }
            // One turn a day. Saved first, so hanging up doesn't give another.
            if (ch !== 'H') this.save({});
            if (ch === 'C') await this.climb();
            if (ch === 'S') await this.search();
            await io.lln("`2You decide maybe you should earn your rewards the Warrior's Way and head home.");
            return;
        }
    }
}
