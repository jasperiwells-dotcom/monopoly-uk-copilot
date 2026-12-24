import { describe, expect, it } from 'vitest';
import { CHANCE_CARDS, COMMUNITY_CHEST_CARDS, getGoojfCardId } from '../../src/data/cards.ts';
import {
  BANK_TOTAL_HOTELS,
  BANK_TOTAL_HOUSES,
  FREE_PARKING_SPACE_ID,
  GO_SALARY,
  INCOME_TAX_SPACE_ID,
  JAIL_FINE,
  JAIL_SPACE_ID,
  SUPER_TAX_SPACE_ID,
  UK_BOARD,
  getSpace,
  mortgageTransferFee,
  mortgageValue,
  unmortgageCost,
} from '../../src/data/ukBoard.ts';
import {
  applyAction,
  bankSupply,
  calculateRent,
  canBuildHouse,
  canMortgage,
  canSellHouse,
  canUnmortgage,
  createHistoryStack,
  createInitialState,
  getMaxSellableFromHotel,
  pushHistory,
  redoState,
  undoState,
  validateInvariants,
} from '../../src/engine/rules.ts';
import type { GameState } from '../../src/types/game.ts';

function make4PState(): GameState {
  return createInitialState(
    [
      { id: 'p1', name: 'Alice', token: '🎩', colour: '#143326', isUser: true, archetype: 'shark' },
      { id: 'p2', name: 'Bob', token: '🚗', colour: '#9B2226', isUser: false, archetype: 'traditionalist' },
      { id: 'p3', name: 'Carol', token: '🐕', colour: '#1D4E89', isUser: false, archetype: 'hoarder' },
      { id: 'p4', name: 'Dave', token: '⛵', colour: '#B68A2E', isUser: false, archetype: 'diplomat' },
    ],
    'precision',
    'winmax',
  );
}

function own(state: GameState, playerId: string, spaceId: number, houses: 0 | 1 | 2 | 3 | 4 | 5 = 0, mortgaged = false): GameState {
  return {
    ...state,
    ownership: {
      ...state.ownership,
      [spaceId]: { ownerId: playerId, houses, mortgaged },
    },
  };
}

describe('Official UK Board Data & Rents', () => {
  it('has 40 unique London spaces indexed 0..39 with exact taxes and Free Parking', () => {
    expect(UK_BOARD).toHaveLength(40);
    const ids = new Set(UK_BOARD.map((s) => s.id));
    expect(ids.size).toBe(40);
    for (let i = 0; i < 40; i += 1) {
      expect(UK_BOARD[i].id).toBe(i);
    }

    expect(UK_BOARD[INCOME_TAX_SPACE_ID].taxAmount).toBe(200);
    expect(UK_BOARD[SUPER_TAX_SPACE_ID].taxAmount).toBe(100);
    expect(UK_BOARD[FREE_PARKING_SPACE_ID].kind).toBe('free_parking');
    expect(UK_BOARD[FREE_PARKING_SPACE_ID].taxAmount).toBeUndefined();
    expect(GO_SALARY).toBe(200);
    expect(JAIL_FINE).toBe(50);
  });

  it('matches exact official UK street rents (spot checks)', () => {
    expect(getSpace(1).name).toBe('Old Kent Road');
    expect(getSpace(1).rents).toEqual([2, 10, 30, 90, 160, 250]);

    expect(getSpace(19).name).toBe('Vine Street');
    expect(getSpace(19).rents).toEqual([16, 80, 220, 600, 800, 1000]);

    expect(getSpace(24).name).toBe('Trafalgar Square');
    expect(getSpace(24).rents).toEqual([20, 100, 300, 750, 925, 1100]);

    expect(getSpace(29).name).toBe('Piccadilly');
    expect(getSpace(29).rents).toEqual([24, 120, 360, 850, 1025, 1200]);

    expect(getSpace(39).name).toBe('Mayfair');
    expect(getSpace(39).rents).toEqual([50, 200, 600, 1400, 1700, 2000]);
  });

  it('calculates exact station (1-4), Chance station 2x, and utility (4x/10x) rents', () => {
    let s = make4PState();
    s = own(s, 'p1', 5);
    expect(calculateRent(s, 5, 7)).toBe(25);
    expect(calculateRent(s, 5, 7, { chanceStation2x: true })).toBe(50);

    s = own(s, 'p1', 15);
    expect(calculateRent(s, 5, 7)).toBe(50);
    expect(calculateRent(s, 5, 7, { chanceStation2x: true })).toBe(100);

    s = own(s, 'p1', 25);
    expect(calculateRent(s, 5, 7)).toBe(100);
    expect(calculateRent(s, 5, 7, { chanceStation2x: true })).toBe(200);

    s = own(s, 'p1', 35);
    expect(calculateRent(s, 5, 7)).toBe(200);
    expect(calculateRent(s, 5, 7, { chanceStation2x: true })).toBe(400);

    // Utilities: 1 owned = 4x, 2 owned = 10x, Chance utility = 10x even with 1 owned
    s = own(s, 'p2', 12);
    expect(calculateRent(s, 12, 8)).toBe(32);
    expect(calculateRent(s, 12, 8, { chanceUtility10x: true })).toBe(80);
    s = own(s, 'p2', 28);
    expect(calculateRent(s, 12, 8)).toBe(80);
    expect(calculateRent(s, 28, 12)).toBe(120);
  });

  it('uses exact integer mortgage rounding m + Math.ceil(m / 10)', () => {
    expect(unmortgageCost(getSpace(12))).toBe(83);  // £75 -> £75 + £8 = £83
    expect(mortgageTransferFee(getSpace(12))).toBe(8);
    expect(unmortgageCost(getSpace(19))).toBe(110); // £100 -> £100 + £10 = £110
    expect(mortgageTransferFee(getSpace(19))).toBe(10);
    expect(unmortgageCost(getSpace(37))).toBe(193); // £175 -> £175 + £18 = £193
    expect(mortgageTransferFee(getSpace(37))).toBe(18);
    expect(unmortgageCost(getSpace(39))).toBe(220); // £200 -> £200 + £20 = £220
    expect(mortgageTransferFee(getSpace(39))).toBe(20);
  });

  it('calculates Free Parking £0, Income Tax £200, and Super Tax £100 via reducer', () => {
    let s = make4PState();
    s = applyAction(s, { type: 'SET_POSITION', playerId: 'p1', spaceId: INCOME_TAX_SPACE_ID, resolveLanding: true });
    expect(s.pendingPrompt?.type).toBe('pay_tax');
    if (s.pendingPrompt?.type === 'pay_tax') {
      expect(s.pendingPrompt.amount).toBe(200);
    }
    s = applyAction(s, { type: 'PAY_TAX', playerId: 'p1', spaceId: INCOME_TAX_SPACE_ID, amount: 200 });
    expect(s.players[0].cash).toBe(1300);

    s = applyAction(s, { type: 'SET_POSITION', playerId: 'p1', spaceId: SUPER_TAX_SPACE_ID, resolveLanding: true });
    expect(s.pendingPrompt?.type).toBe('pay_tax');
    if (s.pendingPrompt?.type === 'pay_tax') {
      expect(s.pendingPrompt.amount).toBe(100);
    }
    s = applyAction(s, { type: 'PAY_TAX', playerId: 'p1', spaceId: SUPER_TAX_SPACE_ID, amount: 100 });
    expect(s.players[0].cash).toBe(1200);

    s = applyAction(s, { type: 'SET_POSITION', playerId: 'p1', spaceId: FREE_PARKING_SPACE_ID, resolveLanding: true });
    expect(s.pendingPrompt).toBeNull();
    expect(s.players[0].cash).toBe(1200);
  });
});

describe('Bank Supply, Even Building, Mortgaged Monopoly Rent, & Hotel Downgrade Lock', () => {
  it('enforces 32 green houses and 12 red hotels supply invariant', () => {
    let s = make4PState();
    expect(bankSupply(s)).toEqual({
      housesLeft: BANK_TOTAL_HOUSES,
      hotelsLeft: BANK_TOTAL_HOTELS,
      housesInUse: 0,
      hotelsInUse: 0,
    });
    expect(BANK_TOTAL_HOUSES).toBe(32);
    expect(BANK_TOTAL_HOTELS).toBe(12);

    // Put 32 houses in play across several sets
    s = own(s, 'p1', 1, 4);
    s = own(s, 'p1', 3, 4); // 8
    s = own(s, 'p1', 6, 4);
    s = own(s, 'p1', 8, 4);
    s = own(s, 'p1', 9, 4); // 20
    s = own(s, 'p1', 11, 4);
    s = own(s, 'p1', 13, 4);
    s = own(s, 'p1', 14, 4); // 32
    s = own(s, 'p2', 37, 0);
    s = own(s, 'p2', 39, 0);

    expect(bankSupply(s).housesLeft).toBe(0);
    expect(canBuildHouse(s, 'p2', 37).allowed).toBe(false);
    // Hotel upgrade IS allowed when 0 houses left (returns 4 houses to bank!)
    expect(canBuildHouse(s, 'p1', 1).allowed).toBe(true);
    expect(canBuildHouse(s, 'p1', 1).isHotelUpgrade).toBe(true);
    const s2 = applyAction(s, { type: 'BUILD_HOUSE', playerId: 'p1', spaceId: 1 });
    expect(bankSupply(s2).housesLeft).toBe(4);
    expect(bankSupply(s2).hotelsLeft).toBe(11);
    expect(validateInvariants(s2)).toEqual([]);
  });

  it('enforces even building/selling, blocks building when sibling mortgaged, and keeps 2x unimproved monopoly rent', () => {
    let s = make4PState();
    s = own(s, 'p1', 37, 0, true); // Park Lane mortgaged
    s = own(s, 'p1', 39, 0, false); // Mayfair unmortgaged

    // Official UK rule: 2x base rent STILL applies on unmortgaged Mayfair even when Park Lane is mortgaged
    expect(calculateRent(s, 39, 7)).toBe(100);
    expect(calculateRent(s, 37, 7)).toBe(0);

    // Cannot build on Mayfair while Park Lane is mortgaged
    expect(canBuildHouse(s, 'p1', 39).allowed).toBe(false);

    // Unmortgage Park Lane -> building allowed, must stay even
    s = applyAction(s, { type: 'UNMORTGAGE', playerId: 'p1', spaceId: 37 });
    expect(s.players[0].cash).toBe(1500 - 193);
    s = applyAction(s, { type: 'BUILD_HOUSE', playerId: 'p1', spaceId: 37 });
    expect(s.ownership[37].houses).toBe(1);
    expect(canBuildHouse(s, 'p1', 37).allowed).toBe(false); // must build on Mayfair first
    expect(canBuildHouse(s, 'p1', 39).allowed).toBe(true);

    // Cannot mortgage Mayfair while Park Lane has a house
    expect(canMortgage(s, 'p1', 39).allowed).toBe(false);

    // Even selling: build Mayfair to 1, Park Lane to 2 -> cannot sell from Mayfair first
    s = applyAction(s, { type: 'BUILD_HOUSE', playerId: 'p1', spaceId: 39 });
    s = applyAction(s, { type: 'BUILD_HOUSE', playerId: 'p1', spaceId: 37 });
    expect(canSellHouse(s, 'p1', 39).allowed).toBe(false);
    expect(canSellHouse(s, 'p1', 37).allowed).toBe(true);
    expect(validateInvariants(s)).toEqual([]);
  });

  it('enforces Hotel Downgrade Lock when bank has < 4 houses left', () => {
    let s = make4PState();
    // Tie up 30 houses so only 2 green houses remain in bank
    s = own(s, 'p1', 1, 4);
    s = own(s, 'p1', 3, 4); // 8
    s = own(s, 'p1', 6, 4);
    s = own(s, 'p1', 8, 4);
    s = own(s, 'p1', 9, 4); // 20
    s = own(s, 'p1', 11, 4);
    s = own(s, 'p1', 13, 3);
    s = own(s, 'p1', 14, 3); // 30
    // Hotels on Dark Blue
    s = own(s, 'p2', 37, 5);
    s = own(s, 'p2', 39, 5);

    expect(bankSupply(s).housesLeft).toBe(2);
    const info = getMaxSellableFromHotel(s, 39);
    expect(info.isHotel).toBe(true);
    expect(info.canDowngradeTo4).toBe(false);
    expect(info.maxHousesRestored).toBe(2);

    // Selling 1 level (hotel -> 4 houses) blocked
    expect(canSellHouse(s, 'p2', 39, 1).allowed).toBe(false);
    // Selling 2 levels (hotel -> 3 houses) blocked (only 2 in bank)
    expect(canSellHouse(s, 'p2', 39, 2).allowed).toBe(false);
    // Selling 3 levels (hotel -> 2 houses) allowed (uses the 2 bank houses)
    const sell3 = canSellHouse(s, 'p2', 39, 3);
    expect(sell3.allowed).toBe(true);
    expect(sell3.targetLevel).toBe(2);
    expect(sell3.refund).toBe(300);
    // Selling 5 levels (hotel -> 0) allowed
    const sell5 = canSellHouse(s, 'p2', 39, 5);
    expect(sell5.allowed).toBe(true);
    expect(sell5.targetLevel).toBe(0);
    expect(sell5.refund).toBe(500);

    // Selling 5 from both Park Lane & Mayfair yields valid invariant state
    s = applyAction(s, { type: 'SELL_HOUSE', playerId: 'p2', spaceId: 39, sellCount: 5 });
    s = applyAction(s, { type: 'SELL_HOUSE', playerId: 'p2', spaceId: 37, sellCount: 5 });
    expect(validateInvariants(s)).toEqual([]);
  });

  it('blocks unmortgaging without sufficient cash', () => {
    let s = make4PState();
    s = own(s, 'p1', 39, 0, true);
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 219 } : p)) };
    expect(canUnmortgage(s, 'p1', 39).allowed).toBe(false);
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 220 } : p)) };
    expect(canUnmortgage(s, 'p1', 39).allowed).toBe(true);
  });
});

describe('Official 16-card UK Decks, GOOJF, Chance 36 -> CC 33 Chain, & Repairs', () => {
  it('has exactly 16 unique Chance and 16 unique Community Chest cards', () => {
    expect(CHANCE_CARDS).toHaveLength(16);
    expect(COMMUNITY_CHEST_CARDS).toHaveLength(16);
    expect(new Set(CHANCE_CARDS.map((c) => c.id)).size).toBe(16);
    expect(new Set(COMMUNITY_CHEST_CARDS.map((c) => c.id)).size).toBe(16);
  });

  it('keeps held GOOJF outside deck (15 remaining) and returns on use', () => {
    let s = make4PState();
    s = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: getGoojfCardId('chance') });
    expect(s.players[0].goojfCards).toBe(1);
    expect(s.decks.chance.goojfHeldBy).toBe('p1');
    expect(s.decks.chance.remaining).toHaveLength(15);
    expect(s.decks.chance.remaining).not.toContain('ch_goojf');
    expect(s.decks.chance.discard).not.toContain('ch_goojf');
    expect(validateInvariants(s)).toEqual([]);

    // Send to jail and use GOOJF -> returns to deck
    s = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: 'ch_jail' });
    expect(s.players[0].inJail).toBe(true);
    s = applyAction(s, { type: 'JAIL_USE_GOOJF', playerId: 'p1', deck: 'chance' });
    expect(s.players[0].inJail).toBe(false);
    expect(s.players[0].goojfCards).toBe(0);
    expect(s.decks.chance.goojfHeldBy).toBeNull();
    expect(s.decks.chance.remaining).toContain('ch_goojf');
    expect(validateInvariants(s)).toEqual([]);
  });

  it('chains Chance sq 36 "Go back 3 spaces" to Community Chest sq 33', () => {
    let s = make4PState();
    s = applyAction(s, { type: 'SET_POSITION', playerId: 'p1', spaceId: 36, resolveLanding: true });
    expect(s.pendingPrompt?.type).toBe('draw_card');
    s = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: 'ch_back_3' });
    expect(s.players[0].position).toBe(33);
    expect(s.pendingPrompt).toEqual({
      type: 'draw_card',
      playerId: 'p1',
      deck: 'community_chest',
      spaceId: 33,
    });
  });

  it('charges exact UK repairs: Chance £25/£100 and CC £40/£115', () => {
    let s = make4PState();
    // 2 houses + 1 hotel (Wait: hotel needs even building so 1,3=5, 6=2,8=2,9=2 -> 6 houses, 2 hotels)
    s = own(s, 'p1', 1, 5);
    s = own(s, 'p1', 3, 5);
    s = own(s, 'p1', 6, 2);
    s = own(s, 'p1', 8, 2);
    s = own(s, 'p1', 9, 2);

    const startCash = s.players[0].cash;
    const ch = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: 'ch_repairs' });
    expect(ch.players[0].cash).toBe(startCash - (6 * 25 + 2 * 100)); // -£350

    const cc = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'community_chest', cardId: 'cc_repairs' });
    expect(cc.players[0].cash).toBe(startCash - (6 * 40 + 2 * 115)); // -£470
  });

  it('applies Chance Nearest Station 2x and Nearest Utility 10x', () => {
    let s = make4PState();
    s = own(s, 'p2', 15);
    s = own(s, 'p2', 25); // 2 stations -> £50 normal, £100 Chance 2x
    s = applyAction(s, { type: 'SET_POSITION', playerId: 'p1', spaceId: 7, resolveLanding: true });
    s = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: 'ch_nearest_station_1' });
    expect(s.players[0].position).toBe(15);
    expect(s.pendingPrompt?.type).toBe('pay_rent');
    if (s.pendingPrompt?.type === 'pay_rent') {
      expect(s.pendingPrompt.amount).toBe(100);
      expect(s.pendingPrompt.chanceStation2x).toBe(true);
    }

    // Nearest Utility 10x from sq 7 -> Electric Company (12), fresh dice 9 -> £90
    s = own(s, 'p3', 12);
    s = applyAction(s, { type: 'SET_POSITION', playerId: 'p1', spaceId: 7, resolveLanding: true });
    s = applyAction(s, {
      type: 'DRAW_CARD',
      playerId: 'p1',
      deck: 'chance',
      cardId: 'ch_nearest_utility',
      utilityDiceRoll: 9,
    });
    expect(s.players[0].position).toBe(12);
    expect(s.pendingPrompt?.type).toBe('pay_rent');
    if (s.pendingPrompt?.type === 'pay_rent') {
      expect(s.pendingPrompt.amount).toBe(90);
      expect(s.pendingPrompt.chanceUtility10x).toBe(true);
    }
  });
});

describe('Jail State Machine & Triple Doubles', () => {
  it('sends player to Jail on triple doubles with NO £200 GO salary', () => {
    let s = make4PState();
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, position: 38, cash: 1000 } : p)) };
    s = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 3, die2: 3 }); // wraps past GO
    expect(s.players[0].cash).toBe(1200);
    expect(s.players[0].doublesStreak).toBe(1);
    s = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 2, die2: 2 });
    expect(s.players[0].doublesStreak).toBe(2);
    const cashBefore3rd = s.players[0].cash;
    s = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 5, die2: 5 });
    expect(s.players[0].inJail).toBe(true);
    expect(s.players[0].position).toBe(JAIL_SPACE_ID);
    expect(s.players[0].doublesStreak).toBe(0);
    expect(s.players[0].cash).toBe(cashBefore3rd);
  });

  it('exits Jail on turn 1-2 doubles without rolling again (streak reset), forces pay £50 on turn 3', () => {
    let s = make4PState();
    s = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: 'ch_jail' });
    expect(s.players[0].inJail).toBe(true);
    expect(s.players[0].inJailTurns).toBe(0);

    // Turn 1 fail
    s = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 2, die2: 4 });
    expect(s.players[0].inJail).toBe(true);
    expect(s.players[0].inJailTurns).toBe(1);

    // Turn 2 doubles exits immediately, moves 6 to Bow St (16), doublesStreak = 0 (no extra roll)
    const exitS = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 3, die2: 3 });
    expect(exitS.players[0].inJail).toBe(false);
    expect(exitS.players[0].inJailTurns).toBe(0);
    expect(exitS.players[0].doublesStreak).toBe(0);
    expect(exitS.players[0].position).toBe(16);

    // Turn 2 fail -> Turn 3 fail forces £50 pay and move
    s = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 1, die2: 2 });
    expect(s.players[0].inJail).toBe(true);
    expect(s.players[0].inJailTurns).toBe(2);
    const cashBefore = s.players[0].cash;
    s = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 1, die2: 4 });
    expect(s.players[0].inJail).toBe(false);
    expect(s.players[0].position).toBe(15);
    expect(s.players[0].cash).toBe(cashBefore - JAIL_FINE);
  });

  it('allows building, collecting rent, and trading while in Jail', () => {
    let s = make4PState();
    s = own(s, 'p1', 1);
    s = own(s, 'p1', 3);
    s = own(s, 'p2', 6);
    s = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: 'ch_jail' });
    expect(s.players[0].inJail).toBe(true);

    expect(canBuildHouse(s, 'p1', 1).allowed).toBe(true);
    s = applyAction(s, { type: 'BUILD_HOUSE', playerId: 'p1', spaceId: 1 });
    expect(s.ownership[1].houses).toBe(1);

    // Rent collected while in Jail
    expect(calculateRent(s, 1, 7)).toBe(10);
    const p1Cash = s.players[0].cash;
    s = applyAction(s, { type: 'PAY_RENT', fromPlayerId: 'p2', toPlayerId: 'p1', spaceId: 1, amount: 10 });
    expect(s.players[0].cash).toBe(p1Cash + 10);

    // Trading allowed on unbuilt property while in Jail
    s = own(s, 'p1', 11);
    s = applyAction(s, {
      type: 'EXECUTE_TRADE',
      proposal: {
        id: 't1',
        fromPlayerId: 'p1',
        toPlayerId: 'p2',
        offering: { cash: 0, propertyIds: [11], goojfCards: 0 },
        requesting: { cash: 0, propertyIds: [6], goojfCards: 0 },
      },
    });
    expect(s.ownership[6].ownerId).toBe('p1');
    expect(s.ownership[11].ownerId).toBe('p2');
    expect(validateInvariants(s)).toEqual([]);
  });
});

describe('Position Tracking, Undo/Redo, & Bankruptcy Transfers', () => {
  it('handles SET_POSITION, MARK_POSITION_UNKNOWN, and undo/redo round-trip', () => {
    const initial = make4PState();
    let stack = createHistoryStack(initial);

    const s1 = applyAction(stack.present, { type: 'SET_POSITION', playerId: 'p1', spaceId: 24, passedGo: false });
    expect(s1.players[0].position).toBe(24);
    expect(s1.players[0].positionKnown).toBe(true);
    stack = pushHistory(stack, s1);

    const s2 = applyAction(stack.present, { type: 'MARK_POSITION_UNKNOWN', playerId: 'p1' });
    expect(s2.players[0].position).toBeNull();
    expect(s2.players[0].positionKnown).toBe(false);
    stack = pushHistory(stack, s2);

    stack = undoState(stack);
    expect(stack.present.players[0].position).toBe(24);
    expect(stack.present.players[0].positionKnown).toBe(true);

    stack = undoState(stack);
    expect(stack.present.players[0].position).toBe(0);

    stack = redoState(stack);
    expect(stack.present.players[0].position).toBe(24);

    stack = redoState(stack);
    expect(stack.present.players[0].position).toBeNull();
    expect(stack.present.players[0].positionKnown).toBe(false);
    expect(validateInvariants(stack.present)).toEqual([]);
  });

  it('handles bankruptcy to player (with 10% mortgaged transfer choice) and to bank', () => {
    let s = make4PState();
    s = own(s, 'p1', 37, 0, true); // Park Lane mortgaged (£175): keep=£18, unmortgage_now=£193
    s = own(s, 'p1', 39, 0, true); // Mayfair mortgaged (£200): keep=£20, unmortgage_now=£220
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 50 } : p)) };

    const toPlayer = applyAction(s, {
      type: 'DECLARE_BANKRUPTCY',
      playerId: 'p1',
      creditorId: 'p2',
      mortgagedChoices: { 37: 'keep_mortgaged', 39: 'unmortgage_now' },
    });
    expect(toPlayer.players[0].bankrupt).toBe(true);
    expect(toPlayer.ownership[37]).toEqual({ ownerId: 'p2', houses: 0, mortgaged: true });
    expect(toPlayer.ownership[39]).toEqual({ ownerId: 'p2', houses: 0, mortgaged: false });
    // p2 starts £1500 + £50 cash - £18 (37 keep 10%) - £220 (39 unmortgage 55%) = £1312
    expect(toPlayer.players[1].cash).toBe(1500 + 50 - 18 - 220);
    expect(validateInvariants(toPlayer)).toEqual([]);

    // Bankruptcy to bank releases properties and returns GOOJF to deck
    let sb = applyAction(s, { type: 'DRAW_CARD', playerId: 'p1', deck: 'chance', cardId: 'ch_goojf' });
    sb = applyAction(sb, { type: 'DECLARE_BANKRUPTCY', playerId: 'p1', creditorId: 'bank' });
    expect(sb.players[0].bankrupt).toBe(true);
    expect(sb.ownership[37]).toBeUndefined();
    expect(sb.ownership[39]).toBeUndefined();
    expect(sb.decks.chance.goojfHeldBy).toBeNull();
    expect(sb.decks.chance.remaining).toContain('ch_goojf');
    expect(validateInvariants(sb)).toEqual([]);
  });

  it('rejects negative mortgage values or building mismatch in validateInvariants', () => {
    let s = make4PState();
    s = own(s, 'p1', 37, 0);
    s = own(s, 'p1', 39, 3);
    expect(validateInvariants(s).length).toBeGreaterThan(0);
    expect(mortgageValue(getSpace(39))).toBe(200);
  });

  it('counts mortgaged peers for utility (10x) and station (full tier) rents', () => {
    let s = make4PState();
    s = own(s, 'p1', 12, 0, true);
    s = own(s, 'p1', 28, 0, false);
    expect(calculateRent(s, 28, 7)).toBe(70);
    expect(calculateRent(s, 12, 7)).toBe(0);

    s = own(s, 'p1', 5, 0, true);
    s = own(s, 'p1', 15, 0, true);
    s = own(s, 'p1', 25, 0, false);
    s = own(s, 'p1', 35, 0, false);
    expect(calculateRent(s, 25, 7)).toBe(200);
    expect(calculateRent(s, 5, 7)).toBe(0);
  });

  it('clamps GOOJF card transfer in EXECUTE_TRADE so player counts never go negative', () => {
    const s = make4PState(); // p1 has 0 GOOJF cards
    const next = applyAction(s, {
      type: 'EXECUTE_TRADE',
      proposal: {
        id: 'goojf_overoffer',
        fromPlayerId: 'p1',
        toPlayerId: 'p2',
        offering: { cash: 0, propertyIds: [], goojfCards: 1 },
        requesting: { cash: 0, propertyIds: [], goojfCards: 0 },
      },
    });
    expect(next.players[0].goojfCards).toBe(0);
    expect(next.players[1].goojfCards).toBe(0);
    expect(validateInvariants(next)).toEqual([]);
  });

  it('triggers liquidation_required on Jail turn 3 failed doubles when cash < £50', () => {
    let s = make4PState();
    s = {
      ...s,
      players: s.players.map((p) =>
        p.id === 'p1' ? { ...p, cash: 10, position: JAIL_SPACE_ID, inJail: true, inJailTurns: 2 } : p,
      ),
    };
    s = applyAction(s, { type: 'ROLL_DICE', playerId: 'p1', die1: 1, die2: 3 });
    expect(s.players[0].cash).toBe(-40);
    expect(s.pendingPrompt?.type).toBe('liquidation_required');
    if (s.pendingPrompt?.type === 'liquidation_required') {
      expect(s.pendingPrompt.amountOwed).toBe(40);
      expect(s.pendingPrompt.creditorId).toBe('bank');
    }
  });
});
