/** The guessing game's words: answer, five clues, praise for a quick answer, a slow one, and points. */
export type Riddle = [answer: string, clues: string[], quick: string, slow: string, points: number];

const SMART = "You know, you're a pretty smart kid";
const WOW = "Wow, check you out, you're pretty smart";
const SLOW = 'Wow, it took you long enough!';
const OBVIOUS = 'Wow, I thought that was obvious!';

export const RIDDLES: Riddle[] = [
    ['HORSE', ["It's an animal", "It's tall", 'It is usually friendly', 'It eats hay', 'You might have one'], SMART, SLOW, 10],
    ['FAIRY', ["It's a living thing", "It's very small", 'It is usually friendly', 'It has wings', 'You might have one'], 'Wow, you sure are a smart kid', SLOW, 15],
    ['WEAPON', ["It's an object", "It's very heavy", 'It is a tool', 'It has blood on it', 'It is used to win the game'], SMART, SLOW, 10],
    ['GEM', ["It's an object", 'It is shiny', 'It is found in the Forest', 'It has value', 'It is often given as a reward'], SMART, SLOW, 5],
    ['GOLD', ["It's an object", 'It is shiny', 'It is found in the Forest', 'It has coin value', 'It is often given as a reward'], "You know, you're not as dumb as they say you are", SLOW, 5],
    ['SETH', ["It's a person", 'This person has always been in The Realm', 'This person can be found in the Inn', 'This person sings', 'This person is called The Bard'], "You know, kid, you're alright", SLOW, 25],
    ['WOOD NYMPH', ["It's a person", 'It is a mystical creature', 'It lives among the trees', 'It charms warriors', 'It is made of wood'], WOW, SLOW, 25],
    ['JENNIE', ["It's a person", 'It is a seldom mentioned person', 'Warriors whisper her name in the Forest', 'She has a cabin in the Forest', 'Seth Able is in love with her'], WOW, 'Wow, do you even play LORD?', 25],
    ['VIOLET', ["It's a person", 'Many warriors have asked her to marry them', 'It is also a color', 'She works at the Inn', 'She serves the drinks'], WOW, 'Wow, have you ever played LORD before?', 25],
    ['ARMOUR', ["It's an object", 'It helps protect you', 'It is very heavy', 'It is very expensive', 'It helps stop warriors\' weapons'], WOW, OBVIOUS, 25],
    ['TAVERN', ["It's a place in the Forest", 'It is not a castle', 'It is very smokey', 'Chance works there', 'You can drink and gamble there'], WOW, OBVIOUS, 25],
    ['STEPHEN HURD', ["It's a person", 'This person is a real human', 'This person is a programmer', 'This person goes by Deuce', 'This person ported LORD to JavaScript'], WOW, OBVIOUS, 50],
    ['TROLL', ["It's a creature", 'It is not human', 'It lives in the Forest', 'It is a thief', 'It might live under a bridge'], WOW, OBVIOUS, 15],
];
