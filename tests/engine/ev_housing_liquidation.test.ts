import { describe, expect, it } from 'vitest';
import {
  computeAuctionAdvice,
  computeJailAdvice,
} from '../../src/engine/ev.ts';
import { computeBuildRecommendations } from '../../src/engine/housing.ts';
import {
  computeLiquidationPlan,
  computeLiquidityRisk,
} from '../../src/engine/liquidation.ts';
import { computeMarkov } from '../../src/engine/markov.ts';
import {
  applyAction,
  createInitialState,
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

function own(
  state: GameState,
  playerId: string,
  spaceId: number,
  houses: 0 | 1 | 2 | 3 | 4 | 5 = 0,
  mortgaged = false,
): GameState {
  return {
    ...state,
    ownership: {
      ...state.ownership,
      [spaceId]: { ownerId: playerId, houses, mortgaged },
    },
  };
}

describe('EV: Jail Advice & Auction Advice', () => {
  it('recommends pay/goojf early game, stay in lethal late game, and always caps GOOJF in [0, 50]', () => {
    // Early game: empty board
    const early = make4PState();
    const earlyAdvice = computeJailAdvice(early, 'p1', 1);
    expect(['pay', 'use_goojf']).toContain(earlyAdvice.action);
    expect(earlyAdvice.goojfValue).toBeGreaterThanOrEqual(0);
    expect(earlyAdvice.goojfValue).toBeLessThanOrEqual(50);

    // Early game with GOOJF held
    const earlyGoojf = applyAction(early, {
      type: 'DRAW_CARD',
      playerId: 'p1',
      deck: 'chance',
      cardId: 'ch_goojf',
    });
    const earlyGoojfAdvice = computeJailAdvice(earlyGoojf, 'p1', 1);
    expect(['pay', 'use_goojf']).toContain(earlyGoojfAdvice.action);
    expect(earlyGoojfAdvice.goojfValue).toBeGreaterThanOrEqual(0);
    expect(earlyGoojfAdvice.goojfValue).toBeLessThanOrEqual(50);

    // Lethal late game: opponent owns hotels on Oranges, Reds, and Dark Blues
    let late = make4PState();
    for (const id of [16, 18, 19, 21, 23, 24, 37, 39]) {
      late = own(late, 'p2', id, 5);
    }
    const lateAdvice1 = computeJailAdvice(late, 'p1', 1);
    const lateAdvice2 = computeJailAdvice(late, 'p1', 2);
    const lateAdvice3 = computeJailAdvice(late, 'p1', 3);
    expect(lateAdvice1.action).toBe('stay');
    expect(lateAdvice2.action).toBe('stay');
    for (const a of [lateAdvice1, lateAdvice2, lateAdvice3]) {
      expect(a.goojfValue).toBeGreaterThanOrEqual(0);
      expect(a.goojfValue).toBeLessThanOrEqual(50);
    }
  });

  it('respects player cash cap, rival cash cap, and standalone Strand sanity check (< £350)', () => {
    const s = make4PState();
    // Standalone Strand (£220) with £1500 cash for everyone
    const strand = computeAuctionAdvice(s, 'p1', 21);
    expect(strand.recommendedMaxBid).toBeLessThan(350);
    expect(strand.recommendedMaxBid).toBeLessThanOrEqual(s.players[0].cash);
    expect(strand.recommendedMaxBid).toBeGreaterThan(0);

    // Low cash player cap
    const lowCash: GameState = {
      ...s,
      players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 85 } : p)),
    };
    const lowAdvice = computeAuctionAdvice(lowCash, 'p1', 21);
    expect(lowAdvice.recommendedMaxBid).toBeLessThanOrEqual(85);

    // Rival cash cap when completing monopoly (not overbidding wildly past rivals)
    let rivalCapped = own(s, 'p1', 16);
    rivalCapped = own(rivalCapped, 'p1', 18);
    rivalCapped = {
      ...rivalCapped,
      players: rivalCapped.players.map((p) =>
        p.id === 'p1' ? { ...p, cash: 1500 } : { ...p, cash: 90 },
      ),
    };
    const capAdvice = computeAuctionAdvice(rivalCapped, 'p1', 19);
    expect(capAdvice.completesUserMonopoly).toBe(true);
    expect(capAdvice.recommendedMaxBid).toBeLessThanOrEqual(95);
    expect(capAdvice.recommendedMaxBid).toBeLessThanOrEqual(1500);
  });
});

describe('Housing Build Optimiser', () => {
  it('respects 32/12 scarcity and flags dangerous 4->5 hotel upgrade returning 4 houses to tight bank as avoid', () => {
    let s = make4PState();
    // p1 has Orange at 4 houses each (12 houses)
    s = own(s, 'p1', 16, 4);
    s = own(s, 'p1', 18, 4);
    s = own(s, 'p1', 19, 4);
    // Tie up 20 more houses so housesLeft === 0!
    s = own(s, 'p3', 1, 4);
    s = own(s, 'p3', 3, 4); // 8
    s = own(s, 'p3', 6, 4);
    s = own(s, 'p3', 8, 4);
    s = own(s, 'p3', 9, 4); // 20
    // Rival p2 owns complete Red monopoly with plenty of cash waiting for houses!
    s = own(s, 'p2', 21, 0);
    s = own(s, 'p2', 23, 0);
    s = own(s, 'p2', 24, 0);
    s = {
      ...s,
      players: s.players.map((p) => ({ ...p, cash: 2000 })),
    };

    const recs = computeBuildRecommendations(s, 'p1');
    const hotelUpgrades = recs.filter((r) => r.fromHouses === 4 && r.toHouses === 5);
    expect(hotelUpgrades.length).toBeGreaterThan(0);
    expect(hotelUpgrades.every((r) => r.priority === 'avoid')).toBe(true);
  });

  it('returns no builds when player owns no monopoly or bank has 0 houses for house upgrades', () => {
    let s = make4PState();
    s = own(s, 'p1', 16, 0);
    s = own(s, 'p1', 18, 0); // missing Vine St
    expect(computeBuildRecommendations(s, 'p1')).toHaveLength(0);

    // Exhaust bank houses with p1 having unbuilt Brown monopoly
    s = own(s, 'p1', 1, 0);
    s = own(s, 'p1', 3, 0);
    s = own(s, 'p2', 6, 4);
    s = own(s, 'p2', 8, 4);
    s = own(s, 'p2', 9, 4); // 12
    s = own(s, 'p3', 11, 4);
    s = own(s, 'p3', 13, 4);
    s = own(s, 'p3', 14, 4); // 24
    s = own(s, 'p4', 21, 3);
    s = own(s, 'p4', 23, 3);
    s = own(s, 'p4', 24, 2); // 32
    expect(computeBuildRecommendations(s, 'p1')).toHaveLength(0);
  });
});

describe('Liquidation Solver & Liquidity Risk', () => {
  it('prefers mortgaging lone monopoly-blocker over breaking an active monopoly or station pair', () => {
    let s = make4PState();
    // p1 holds: 2 stations (5,15), unbuilt Orange monopoly (16,18,19), and lone Red blocker (24)
    s = own(s, 'p1', 5, 0);
    s = own(s, 'p1', 15, 0);
    s = own(s, 'p1', 16, 0);
    s = own(s, 'p1', 18, 0);
    s = own(s, 'p1', 19, 0);
    s = own(s, 'p1', 24, 0); // Trafalgar mortgage £120
    // p2 owns the other two Reds (21, 23)
    s = own(s, 'p2', 21, 0);
    s = own(s, 'p2', 23, 0);
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 20 } : p)) };

    const plan = computeLiquidationPlan(s, 'p1', 120); // shortfall = £100
    expect(plan.isSolvable).toBe(true);
    expect(plan.totalRaised).toBeGreaterThanOrEqual(plan.shortfall);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].kind).toBe('mortgage');
    expect(plan.steps[0].spaceId).toBe(24);

    const applied = applyAction(s, { type: 'APPLY_LIQUIDATION', playerId: 'p1', steps: plan.steps });
    expect(validateInvariants(applied)).toEqual([]);
  });

  it('strictly obeys hotel downgrade lock and produces valid state via APPLY_LIQUIDATION', () => {
    let s = make4PState();
    // Tie up 30 houses -> only 2 green houses remain in bank
    s = own(s, 'p2', 1, 4);
    s = own(s, 'p2', 3, 4); // 8
    s = own(s, 'p2', 6, 4);
    s = own(s, 'p2', 8, 4);
    s = own(s, 'p2', 9, 4); // 20
    s = own(s, 'p2', 11, 4);
    s = own(s, 'p2', 13, 3);
    s = own(s, 'p2', 14, 3); // 30
    // p1 has hotels on Park Lane (37) and Mayfair (39)
    s = own(s, 'p1', 37, 5);
    s = own(s, 'p1', 39, 5);
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 0 } : p)) };

    const plan = computeLiquidationPlan(s, 'p1', 600);
    expect(plan.isSolvable).toBe(true);
    expect(plan.totalRaised).toBeGreaterThanOrEqual(600);

    const applied = applyAction(s, { type: 'APPLY_LIQUIDATION', playerId: 'p1', steps: plan.steps });
    expect(validateInvariants(applied)).toEqual([]);
    expect(applied.players[0].cash).toBeGreaterThanOrEqual(600);
  });

  it('accurately detects unsolvable bankruptcy', () => {
    let s = make4PState();
    s = own(s, 'p1', 1, 0, true); // already mortgaged
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 10 } : p)) };
    const plan = computeLiquidationPlan(s, 'p1', 500);
    expect(plan.isSolvable).toBe(false);
    expect(plan.bankruptcyRecommended).toBe(true);
    expect(plan.totalRaised).toBe(0);
  });

  it('computeLiquidityRisk is monotonically non-decreasing across 1, 3, 6 turns and bounded in [0, 1]', () => {
    let s = make4PState();
    s = own(s, 'p2', 16, 3);
    s = own(s, 'p2', 18, 3);
    s = own(s, 'p2', 19, 3);
    s = own(s, 'p3', 21, 3);
    s = own(s, 'p3', 23, 3);
    s = own(s, 'p3', 24, 3);
    s = { ...s, players: s.players.map((p) => (p.id === 'p1' ? { ...p, cash: 300, position: 10 } : p)) };

    const m = computeMarkov(s);
    const r1 = computeLiquidityRisk(s, 'p1', 1, m);
    const r3 = computeLiquidityRisk(s, 'p1', 3, m);
    const r6 = computeLiquidityRisk(s, 'p1', 6, m);

    for (const r of [r1, r3, r6]) {
      expect(r.risk).toBeGreaterThanOrEqual(0);
      expect(r.risk).toBeLessThanOrEqual(1);
      expect(Number.isFinite(r.risk)).toBe(true);
    }
    expect(r3.risk).toBeGreaterThanOrEqual(r1.risk - 1e-12);
    expect(r6.risk).toBeGreaterThanOrEqual(r3.risk - 1e-12);
  });
});
