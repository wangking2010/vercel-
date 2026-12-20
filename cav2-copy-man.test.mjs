import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL(`./games/cav2/${path}`, import.meta.url), 'utf8');
const bundle = read('src/project.js');
const feature = read('src/copy-man.js');
const mimic = 'copyManMimic';
const plain = value => JSON.parse(JSON.stringify(value));

function setup() {
    const entry = function () {};
    const sprite = {};
    const ctx = {setTimeout: setImmediate, clearTimeout: clearImmediate,
        cc: {_RF: {push() {}, pop() {}}, js: {getClassByName: () => entry}, log() {}}};
    ctx.window = ctx;
    // Run the original module loader without starting the Cocos scene components.
    vm.runInNewContext(bundle.slice(0, bundle.lastIndexOf('},{},[')) + '},{},[]);', ctx);
    const load = ctx.require;
    const state = load('state');
    const lib = load('lib');
    const effects = load('D_EFFECT');
    const timeline = load('D_TIMELINE');
    timeline.LOAD_RESOURCE = done => {
        ctx.characterImg = {};
        ctx.cardImg = {copyMan: sprite};
        done();
    };
    ctx.main = {};
    lib.render = lib.play = () => {};
    lib.showSkillUsed = lib.showTokenEffect = (...args) => args.at(-1)();
    vm.runInNewContext(feature, ctx);
    ctx.installCav2CopyMan(load);
    state.className = 'copyMan';
    state.currentScene = 'battle';
    timeline.GAME_START_STATE(state);
    timeline.GAME_START_FEATURE(state);
    timeline.GAME_START_DECK(state);
    timeline.INIT_TOKEN('player');
    state.playerState.player.skill = lib.clone(state.playerState.player.skillSource);
    Object.assign(state.playerState.player, {hp: 66, hpMax: 66, mp: 6, mpMax: 6});
    effects.LOAD_MONSTER({monster: 'bat'});
    timeline.INIT_DECK('opponent');
    timeline.INIT_TOKEN('opponent');
    return {ctx, entry, sprite, load, state, effects, timeline, lib, skills: load('D_SKILL'), cards: load('D_CARD')};
}

async function startMimic(game) {
    assert.ok(game.lib.checkSkillCanUseImmediately(mimic, 'player'));
    game.effects.USE_SKILL({skill: mimic, realTarget: 'player'});
    for (let i = 0; !game.state.chooseEffect.choices.opponent && i < 20; ++i) {
        await new Promise(setImmediate);
    }
    assert.equal(game.state.settlingCard, mimic);
    game.state.chooseEffect.callback('opponent');
}

test('original portrait, starter deck, passives and class selection are reused', async () => {
    const {ctx, sprite, entry, state, load, timeline} = setup();
    const original = load('D_MONSTER').copyMan;
    assert.deepEqual(plain(state.deck.player), plain(original.deck));
    assert.notEqual(state.deck.player, original.deck);
    assert.deepEqual(plain(state.token.player), plain(original.feature));
    timeline.LOAD_RESOURCE(() => {});
    assert.equal(ctx.characterImg.copyMan, sprite);
    assert.equal(ctx.characterImg.copyMan_large, sprite);
    assert.equal(ctx.cardImg[mimic], sprite);
    state.className = 'witch';
    entry.prototype.arrowLeft();
    assert.equal(state.className, 'copyMan');
    entry.prototype.arrowRight();
    assert.equal(state.className, 'witch');
    await new Promise(resolve => timeline.ON_START(resolve));
    assert.equal(state.playerState.player.hp, state.playerState.opponent.hp);
    assert.equal(state.playerState.player.mp, state.playerState.opponent.mp);
});

test('three cards are copied, retained in the source deck, and respect one-turn cooldown', async () => {
    const game = setup();
    const {state, timeline, lib} = game;
    const before = plain(state.card.opponentDeck);
    const initialIds = new Set(state.card.playerDeck.map(card => card.id));
    await startMimic(game);
    assert.deepEqual(Object.keys(state.chooseEffect.choices), ['deck', 'cancel']);
    state.chooseEffect.callback('deck');
    const additions = state.card.playerDeck.filter(card => !initialIds.has(card.id));
    assert.equal(additions.length, 3);
    assert.ok(additions.every(card => card.belong === 'player' && before.some(source => source.card === card.card)));
    assert.deepEqual(plain(state.card.opponentDeck), before);
    assert.equal(Object.values(state.deck.player).reduce((a,b) => a+b, 0), initialIds.size + 3);
    assert.equal(state.playerState.player.skill[mimic].cold, 1);
    assert.equal(lib.checkSkillCanUseImmediately(mimic, 'player'), false);
    timeline.TURN_START = () => {};
    timeline.TURN_END();
    assert.equal(state.playerState.player.skill[mimic].cold, 0);
    for (let i = 0; i < 20 && state.playing === 'player'; ++i) await new Promise(setImmediate);
});

test('copies weapons, not shields; cancellation preserves the skill', async () => {
    const game = setup();
    const {state, lib} = game;
    const sword = lib.initCard('duelSword', 'opponent');
    state.card.opponentDeck = [sword];
    state.card.opponentEquip = [lib.initCard('blackShield', 'opponent')];
    await startMimic(game);
    assert.deepEqual(Object.keys(state.chooseEffect.choices), ['weapon', 'cancel']);
    state.chooseEffect.callback('cancel');
    assert.equal(state.playerState.player.skill[mimic].cold, 0);
    assert.equal(state.settlingCard, false);
    await startMimic(game);
    state.chooseEffect.callback('weapon');
    assert.equal(state.deck.player.duelSword, 1);
    assert.equal(state.deck.player.blackShield, undefined);
    assert.equal(state.card.opponentDeck[0], sword);
});

test('enemy skill enters the hand as a single-use card with the original effect', async () => {
    const game = setup();
    const {state, effects, lib, cards, timeline} = game;
    effects.LOAD_MONSTER({monster: 'graveKeeper'});
    state.playerState.opponent.skill = {ceremonyPreparation: {cold: 1}};
    await startMimic(game);
    state.chooseEffect.callback('skill');
    for (let i = 0; !state.card.playerHand.length && i < 20; ++i) await new Promise(setImmediate);
    const card = state.card.playerHand[0];
    assert.equal(card.card, 'copyManSkill_ceremonyPreparation');
    assert.equal(card.temporary, true);
    assert.equal(cards[card.card].cost, 4);
    assert.equal(state.playerState.player.skill.ceremonyPreparation, undefined);
    timeline.START_CARD(card.id);
    for (let i = 0; state.settlingCard && i < 50; ++i) await new Promise(setImmediate);
    assert.equal(state.playerState.player.mpMax, 8);
    assert.equal(state.playerState.player.mp, 2);
    assert.equal(lib.getCardSourceById(card.id), 'playerRemoved');
    assert.equal(state.settlingCard, false);
    assert.equal(state.deck.player[card.card], undefined);
});
