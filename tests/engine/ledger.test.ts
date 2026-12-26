import { describe, expect, it } from 'vitest';
import { getSpace, mortgageValue } from '../../src/data/ukBoard.ts';
import { applyAction, createInitialState } from '../../src/engine/rules.ts';
import type { GameState } from '../../src/types/game.ts';

function make3P(): GameState {
  return createInitialState(
    [
      { id: 'lucy', name: 'Lucy', token: '🎩', colour: '#143326', isUser: false, archetype: 'shark' },
      { id: 'jasper', name: 'Jasper', token: '🚗', colour: '#9B2226', isUser: true, archetype: 'traditionalist' },
      { id: 'jay', name: 'Jay', token: '🐕', colour: '#1D4E89', isUser: false, archetype: 'hoarder' },
    ],
    'precision',
    'winmax',
  );
}

function withCash(state: GameState, id: string, cash: number): GameState {
  return { ...state, players: state.players.map((p) => (p.id === id ? { ...p, cash } : p)) };
}

function own(state: GameState, playerId: string, spaceId: number, houses: 0 | 1 | 2 | 3 | 4 | 5 = 0): GameState {
  return { ...state, ownership: { ...state.ownership, [spaceId]: { ownerId: playerId, houses, mortgaged: false } } };
}

const cashOf = (s: GameState, id: string) => s.players.find((p) => p.id === id)!.cash;

describe('Cash ledger & debt tracking', () => {
  it('liquidating against a rent prompt actually pays the rent (Lucy → Jay regression)', () => {
    let s = make3P();
    s = withCash(s, 'lucy', 20);
    s = withCash(s, 'jay', 500);
    s = own(s, 'lucy', 1); // Old Kent Road (mortgage £30)
    s = own(s, 'lucy', 3); // Whitechapel (mortgage £30)
    s = {
      ...s,
      pendingPrompt: { type: 'pay_rent', fromPlayerId: 'lucy', toPlayerId: 'jay', spaceId: 39, amount: 50, diceRoll: 7 },
    };

    const after = applyAction(s, {
      type: 'APPLY_LIQUIDATION',
      playerId: 'lucy',
      steps: [
        { kind: 'mortgage', spaceId: 1, cashRaised: 30, evLoss: 0, note: '' },
        { kind: 'mortgage', spaceId: 3, cashRaised: 30, evLoss: 0, note: '' },
      ],
    });

    const raised = mortgageValue(getSpace(1)) + mortgageValue(getSpace(3));
    expect(cashOf(after, 'lucy')).toBe(20 + raised - 50);
    expect(cashOf(after, 'jay')).toBe(550);
    expect(after.pendingPrompt).toBeNull();
    expect(after.ownership[1].mortgaged).toBe(true);
    expect(after.debts).toBeUndefined();
  });

  it('short rent credits the owner immediately and tracks a debt that survives Next Turn', () => {
    let s = make3P();
    s = withCash(s, 'lucy', 30);
    s = own(s, 'lucy', 1);
    s = applyAction(s, { type: 'PAY_RENT', fromPlayerId: 'lucy', toPlayerId: 'jay', spaceId: 39, amount: 100 });
    expect(cashOf(s, 'lucy')).toBe(-70);
    expect(cashOf(s, 'jay')).toBe(1600);
    expect(s.debts?.lucy?.creditorId).toBe('jay');

    s = applyAction(s, { type: 'NEXT_TURN' });
    expect(s.pendingPrompt?.type).not.toBe('liquidation_required');
    expect(s.debts?.lucy?.creditorId).toBe('jay');

    s = applyAction(s, { type: 'MORTGAGE', playerId: 'lucy', spaceId: 1 });
    expect(cashOf(s, 'lucy')).toBe(-40);
    expect(s.debts?.lucy).toBeDefined();

    s = applyAction(s, { type: 'TRANSFER_CASH', fromId: 'bank', toId: 'lucy', amount: 200, reason: 'Passed GO' });
    expect(cashOf(s, 'lucy')).toBe(160);
    expect(s.debts).toBeUndefined();
  });

  it('bankruptcy to a creditor nets out rent already credited (no double pay)', () => {
    let s = make3P();
    s = withCash(s, 'lucy', 30);
    s = withCash(s, 'jay', 0);
    s = applyAction(s, { type: 'PAY_RENT', fromPlayerId: 'lucy', toPlayerId: 'jay', spaceId: 39, amount: 100 });
    expect(cashOf(s, 'jay')).toBe(100);
    s = applyAction(s, { type: 'DECLARE_BANKRUPTCY', playerId: 'lucy', creditorId: 'jay' });
    expect(cashOf(s, 'jay')).toBe(30); // only what Lucy actually had
    expect(s.debts).toBeUndefined();
  });

  it('TRANSFER_CASH moves money between players and the bank as one ledger entry', () => {
    let s = make3P();
    s = applyAction(s, { type: 'TRANSFER_CASH', fromId: 'jasper', toId: 'jay', amount: 75, reason: 'Side deal' });
    expect(cashOf(s, 'jasper')).toBe(1425);
    expect(cashOf(s, 'jay')).toBe(1575);
    expect(s.history[0].actionType).toBe('TRANSFER_CASH');
    s = applyAction(s, { type: 'TRANSFER_CASH', fromId: 'jay', toId: 'bank', amount: 1600, reason: 'Fine' });
    expect(s.debts?.jay?.creditorId).toBe('bank');
  });

  it('trade cash moves both ways and dismissals persist', () => {
    let s = make3P();
    s = own(s, 'lucy', 1);
    s = applyAction(s, {
      type: 'EXECUTE_TRADE',
      proposal: {
        id: 't',
        fromPlayerId: 'jasper',
        toPlayerId: 'lucy',
        offering: { cash: 120, propertyIds: [], goojfCards: 0 },
        requesting: { cash: 0, propertyIds: [1], goojfCards: 0 },
      },
    });
    expect(cashOf(s, 'jasper')).toBe(1380);
    expect(cashOf(s, 'lucy')).toBe(1620);
    expect(s.ownership[1].ownerId).toBe('jasper');
    s = applyAction(s, { type: 'DISMISS_SUGGESTION', key: 'trade:x' });
    expect(s.dismissedSuggestions).toEqual(['trade:x']);
  });
});
