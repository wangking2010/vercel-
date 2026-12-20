/* Playable Copy Man. Reuse the original monster's data and sprite without changing it. */
(function (root) {
    'use strict';

    root.installCav2CopyMan = function (load) {
        const id = 'copyMan';
        const mimic = 'copyManMimic';
        const state = load('state');
        const lib = load('lib');
        const classes = load('D_CLASS');
        const monster = load('D_MONSTER')[id];
        const cards = load('D_CARD');
        const skills = load('D_SKILL');
        const effects = load('D_EFFECT');
        const timeline = load('D_TIMELINE');
        if (classes[id]) return;

        // CAV2 labels weapons, armour and accessories alike as equipment.
        const weapons = new Set(('arondight caliburn excalibur sabertooth trident longiculnis vampireKiller laevatain gungnir ' +
            'rapidFire changeableStaff waterWand breathStick thriftStaff starWand prophet broom firebrand bambooStick wand immortal ' +
            'fairyBow dartleBow creese sword longSword hugeSword axe heavyAxe temperingAxe bestAxe flyingAxe dualFlyingAxe ' +
            'mjollnir blessedHammer twilightHammer resurrectionWand buryWand summoningWand eliteWand duelSword ghostblade reaper').split(' '));
        const borrowedCards = Object.create(null);
        Object.keys(skills).forEach(function (skillId) {
            const skill = skills[skillId];
            const cardId = 'copyManSkill_' + skillId;
            borrowedCards[skillId] = cardId;
            cards[cardId] = {
                name: '拟态·' + skill.name,
                engName: 'Mimic: ' + skill.engName,
                desc: '技能卡，仅本场战斗有效。打出后移除。\n' + skill.desc,
                engDesc: 'Single-use skill card for this battle.\n' + skill.engDesc,
                type: 'normal', element: 'dark', cost: skill.cost, value: 0,
                requireClass: {}, unAvailable: true, shouldNotDoubleEffect: true,
                filter: skill.filter,
                effect: function (cardUid, done) {
                    const player = state.playing;
                    effects.USE({ cardId: cardUid, cantBeCountered: true }, function () {
                        // Keep it addressable in Removed for the engine's END_CARD bookkeeping.
                        effects.MOVE_CARD_TO_SOMEWHERE_BY_ID({ cardId: cardUid, realTarget: player, place: 'Removed' }, function () {
                            skill.effect(done);
                        });
                    });
                }
            };
        });

        function opponentChoices(target, player) {
            return {
                deck: state.card[target + 'Deck'].filter(function (card) {
                    return cards[card.card] && !card.temporary;
                }),
                weapon: state.card[target + 'Equip'].concat(state.card[target + 'Deck']).filter(function (card) {
                    return cards[card.card] && cards[card.card].type === 'equipment' && weapons.has(card.card) && !card.temporary;
                }),
                skill: state.card[player + 'Hand'].length < lib.getMaxHand(player)
                    ? Object.keys(state.playerState[target].skill || {}).filter(function (key) { return borrowedCards[key]; })
                    : []
            };
        }

        function addToDeck(player, copied) {
            copied.forEach(function (card) {
                effects.CHANGE_SOURCE_DECK({ card: card.card, amount: 1, realTarget: player });
                state.card[player + 'Deck'].push(lib.initCard(card.card, player));
            });
            effects.SHUFFLE_DECK({ realTarget: player });
        }

        function option(name, engName, desc, engDesc) {
            return { name: name, engName: engName, desc: desc, engDesc: engDesc };
        }
        const cancelOption = option('取消', 'Cancel', '不复制，保留技能。', 'Keep the skill ready.');
        function select(choices, onPick) {
            // The existing choice panel only shows when unlocked. The settling flag
            // independently disables regular cards, skills and the End Turn button.
            state.settlingCard = mimic;
            const selection = { cardId: null, choices: choices, callback: function (key) {
                if (state.chooseEffect !== selection || !Object.prototype.hasOwnProperty.call(choices, key)) return;
                state.chooseEffect = { cardId: null, choices: [], callback: null };
                onPick(key);
            } };
            state.chooseEffect = selection;
            effects.UNLOCK('等待选择拟态目标');
            lib.render();
        }

        skills[mimic] = {
            name: '拟态复制', engName: 'Mimic Copy', cost: 0, cold: 1,
            desc: '选中当前对手，随机复制其牌组中的(3)张牌或一张武器，洗入自己的牌组；也可以复制对手的一个技能，变成一张一次性技能卡加入手牌。',
            engDesc: 'Select the current opponent. Shuffle three random cards from its draw pile or a random weapon into your deck, or add a random enemy skill to your hand as a single-use card.',
            filter: function () {
                const player = state.playing;
                const choices = opponentChoices(lib.getTheOpponent(player), player);
                return choices.deck.length >= 3 || choices.weapon.length > 0 || choices.skill.length > 0;
            },
            effect: function (done) {
                const player = state.playing;
                const target = lib.getTheOpponent(player);
                const enemy = load('D_MONSTER')[state.playerState[target].name];
                const choices = opponentChoices(target, player);
                function finish() {
                    state.settlingCard = false;
                    done();
                }
                function cancel() {
                    state.playerState[player].skill[mimic].cold = 0;
                    finish();
                }
                const modes = {};
                if (choices.deck.length >= 3) modes.deck = option('复制三张牌', 'Copy 3 cards', '随机复制，洗入自己的牌组。', 'Copy at random into your deck.');
                if (choices.weapon.length) modes.weapon = option('复制武器', 'Copy a weapon', '从对手装备区或牌组随机复制一张武器。', 'Copy a random weapon from the opponent’s equipment or deck.');
                if (choices.skill.length) modes.skill = option('复制技能', 'Copy a skill', '随机复制一个技能，化为一次性手牌。', 'Add a random skill as a single-use card.');
                if (!Object.keys(modes).length) return cancel();
                modes.cancel = cancelOption;
                select({ opponent: option(enemy.name, enemy.engName, '选中这个对手。', 'Select this opponent.'), cancel: cancelOption }, function (choice) {
                    if (choice === 'cancel') return cancel();
                    select(modes, function (mode) {
                        if (mode === 'cancel') return cancel();
                        if (mode === 'skill') {
                            effects.PUT_CARDS_TO_HAND({ realTarget: player, card: borrowedCards[lib.getRandom(choices.skill)], temporary: true }, finish);
                            return;
                        }
                        addToDeck(player, lib.randomSort(mode === 'deck' ? choices.deck : choices.weapon).slice(0, mode === 'deck' ? 3 : 1));
                        finish();
                    });
                });
            }
        };

        load('D_DECK')[id] = lib.clone(monster.deck);
        classes[id] = {
            name: monster.name, engName: monster.engName, deck: id, liteClass: true,
            tool: lib.clone(monster.tool), equip: lib.clone(monster.equip), ability: {},
            startState: {
                name: id, hpMaxSource: monster.hpMax, mpMaxSource: monster.mpMax,
                level: 1, equipMax: 1, toolMax: monster.toolMax, skill: {},
                skillSource: { [mimic]: { cold: 0 } }, feature: lib.clone(monster.feature)
            },
            onLevelUp: function (level) {
                effects.CHANGE_HP_SOURCE({ amount: 5 });
                if ([1, 4, 7].indexOf(level) >= 0) effects.CHANGE_MANA_SOURCE({ amount: 1 });
                const pool = lib.getCardListByClassRandomly({ className: id, valueMin: 15, valueMax: Math.min(100, 30 + 8 * level),
                    filter: function (card) { return card.type === 'normal' || card.type === 'counter'; } });
                const choices = [level % 3 === 0 ? { effect: ['EQUIP', 1] } : { effect: ['MP', 1] }];
                pool.slice(0, 2).forEach(function (card) { choices.push({ card: card, effect: ['CARD', card] }); });
                state.levelUpMenu.choices.push(choices);
                lib.render();
            }
        };
        // Reuse a modest themed reward pool so the new class can visit normal shops.
        'attack bash fireBlast frostbolt meditation magicTrial parry dispelAttack shadowBolt energyDrain mindSteal copyMan mirror heal healingPotion manaPotion clothArmor silverWindbreaker sword longSword duelSword'.split(' ').forEach(function (card) {
            if (cards[card]) cards[card].requireClass = Object.assign({}, cards[card].requireClass, { [id]: true });
        });

        timeline.GAME_START_FEATURE = function (data) {
            state.feature.player = lib.clone(classes[data.className].startState.feature || {});
        };
        const loadResource = timeline.LOAD_RESOURCE;
        timeline.LOAD_RESOURCE = function (done) {
            return loadResource.call(this, function () {
                const portrait = root.cardImg[id];
                root.characterImg[id] = root.characterImg[id + '_large'] = root.cardImg[mimic] = portrait;
                Object.keys(borrowedCards).forEach(function (skill) {
                    root.cardImg[borrowedCards[skill]] = root.cardImg[skill] || portrait;
                });
                done();
            });
        };

        // The compiled Entry component snapshots the class keys at bundle load.
        const entry = root.cc.js.getClassByName('Entry').prototype;
        function cycle(direction) {
            const names = Object.keys(classes);
            state.className = names[(names.indexOf(state.className) + direction + names.length) % names.length];
            lib.play('open');
            lib.render();
        }
        entry.arrowLeft = function () { cycle(-1); };
        entry.arrowRight = function () { cycle(1); };
    };
}(window));
