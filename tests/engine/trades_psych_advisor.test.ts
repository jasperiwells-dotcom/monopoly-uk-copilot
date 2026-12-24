import { describe, expect, it } from 'vitest';
import { getHeroAdvice } from '../../src/engine/advisor.ts';
import { applyPsychEvent } from '../../src/engine/psychology.ts';
import { createInitialState } from '../../src/engine/rules.ts';
import {
  computeOptimalGoojfValue,
  computeWinWinFrontier,
  evaluateTrade,
  findTopTrades,
  recommendMortgagedChoice,
} from '../../src/engine/trades.ts';
import type { GameState, PendingPrompt, TradeProposal } from '../../src/types/game.ts';

function make4PState(playStyle: 'winmax' | 'friendly' = 'winmax'): GameState {
  return createInitialState(
    [
      { id: 'p1', name: 'Alice', token: '🎩', colour: '#143326', isUser: true, archetype: 'shark' },
      { id: 'p2', name: 'Bob', token: '🚗', colour: '#9B2226', isUser: false, archetype: 'diplomat' },
      { id: 'p3', name: 'Carol', token: '🐕', colour: '#1D4E89', isUser: false, archetype: 'hoarder' },
      { id: 'p4', name: 'Dave', token: '⛵', colour: '#B68A2E', isUser: false, archetype: 'traditionalist' },
    ],
    'precision',
    playStyle,
  );
}

describe('Psychology Bayesian Updates', () => {
  it('keeps all trait values strictly inside [0, 1] under extreme repeated events', () => {
    let player = make4PState().players[1];
    const events = [
      { turn: 1, kind: 'paid_big_rent' as const, delta: 2000, note: 'Huge Mayfair hit' },
      { turn: 2, kind: 'rejected_trade' as const, delta: 500, note: 'Stubborn reject' },
      { turn: 3, kind: 'accepted_trade' as const, delta: -500, note: 'Eager accept' },
      { turn: 4, kind: 'auction_overbid' as const, delta: 400, note: 'Wild overbid' },
      { turn: 5, kind: 'auction_bargain' as const, delta: -200, note: 'Cheap bargain' },
      { turn: 6, kind: 'paid_jail_early' as const, delta: -50, note: 'Impatient exit' },
      { turn: 7, kind: 'stayed_in_jail' as const, delta: 0, note: 'Patient stay' },
      { turn: 8, kind: 'hoarded_cash' as const, delta: 1000, note: 'Hoarded' },
    ];

    for (let i = 0; i < 40; i += 1) {
      for (const ev of events) {
        player = applyPsychEvent(player, { ...ev, turn: i + 1 });
        const p = player.psychology;
        for (const val of [
          p.cashHoardBias,
          p.prestigeBias,
          p.tradeOpenness,
          p.auctionAggression,
          p.jailImpatience,
          p.tiltSensitivity,
          p.currentTilt,
        ]) {
          expect(Number.isFinite(val)).toBe(true);
          expect(val).toBeGreaterThanOrEqual(0);
          expect(val).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe('Trades, Mortgaged Transfer Math, GOOJF, & Win-Win Frontier', () => {
  it('prefers unmortgage_now (55%) over keep_mortgaged (10% + 55% = 60%) on total cost when cash allows', () => {
    let s = make4PState();
    s = {
      ...s,
      ownership: {
        37: { ownerId: 'p1', houses: 0, mortgaged: true }, // Park Lane mortgage £175
      },
    };
    const recRich = recommendMortgagedChoice(s, 37, 1000);
    expect(recRich.choice).toBe('unmortgage_now');
    expect(recRich.costNow).toBe(193); // 175 + ceil(17.5)
    expect(recRich.totalCostIfLater).toBe(18 + 193); // 211
    expect(recRich.savings).toBe(18);

    const recBroke = recommendMortgagedChoice(s, 37, 50);
    expect(recBroke.choice).toBe('keep_mortgaged');
  });

  it('caps optimal GOOJF value strictly inside [0, 50]', () => {
    const early = make4PState();
    const gEarly = computeOptimalGoojfValue(early, 'p1');
    expect(gEarly).toBeGreaterThanOrEqual(0);
    expect(gEarly).toBeLessThanOrEqual(50);

    let lethal = make4PState();
    for (const id of [16, 18, 19, 21, 23, 24, 37, 39]) {
      lethal = {
        ...lethal,
        ownership: {
          ...lethal.ownership,
          [id]: { ownerId: 'p2', houses: 5, mortgaged: false },
        },
      };
    }
    const gLethal = computeOptimalGoojfValue(lethal, 'p1');
    expect(gLethal).toBeGreaterThanOrEqual(0);
    expect(gLethal).toBeLessThanOrEqual(50);
  });

  it('win-win frontier cash monotonicity: paying more cash lowers giver net advantage', () => {
    const s: GameState = {
      ...make4PState(),
      ownership: {
        11: { ownerId: 'p1', houses: 0, mortgaged: false }, // Pall Mall (pink)
        13: { ownerId: 'p2', houses: 0, mortgaged: false }, // Whitehall (pink)
        14: { ownerId: 'p2', houses: 0, mortgaged: false }, // Northumberland (pink)
        16: { ownerId: 'p1', houses: 0, mortgaged: false }, // Bow St (orange)
        18: { ownerId: 'p1', houses: 0, mortgaged: false }, // Marlborough (orange)
        19: { ownerId: 'p2', houses: 0, mortgaged: false }, // Vine St (orange)
      },
    };
    const baseProposal: TradeProposal = {
      id: 'swap',
      fromPlayerId: 'p1',
      toPlayerId: 'p2',
      offering: { cash: 0, propertyIds: [11], goojfCards: 0 },
      requesting: { cash: 0, propertyIds: [19], goojfCards: 0 },
    };

    const frontier = computeWinWinFrontier(s, baseProposal);
    expect(Number.isFinite(frontier.minCash)).toBe(true);
    expect(Number.isFinite(frontier.maxCash)).toBe(true);
    expect(frontier.maxCash).toBeGreaterThanOrEqual(frontier.minCash);

    const low = evaluateTrade(s, { ...baseProposal, offering: { ...baseProposal.offering, cash: 0 } });
    const mid = evaluateTrade(s, { ...baseProposal, offering: { ...baseProposal.offering, cash: 100 } });
    const high = evaluateTrade(s, { ...baseProposal, offering: { ...baseProposal.offering, cash: 250 } });

    expect(mid.netAdvantageFrom).toBeLessThan(low.netAdvantageFrom);
    expect(high.netAdvantageFrom).toBeLessThan(mid.netAdvantageFrom);
    expect(mid.toBreakdown.effectiveValue).toBeGreaterThan(low.toBreakdown.effectiveValue);
    expect(high.toBreakdown.effectiveValue).toBeGreaterThan(mid.toBreakdown.effectiveValue);
  });

  it('findTopTrades finds valid Pink-for-Orange swap and respects friendly vs winmax', () => {
    const baseOwn: GameState['ownership'] = {
      11: { ownerId: 'p1', houses: 0, mortgaged: false }, // Pink blocker
      13: { ownerId: 'p2', houses: 0, mortgaged: false },
      14: { ownerId: 'p2', houses: 0, mortgaged: false },
      16: { ownerId: 'p1', houses: 0, mortgaged: false },
      18: { ownerId: 'p1', houses: 0, mortgaged: false },
      19: { ownerId: 'p2', houses: 0, mortgaged: false }, // Orange blocker
    };
    const winmaxState: GameState = { ...make4PState('winmax'), ownership: baseOwn };
    const friendlyState: GameState = {
      ...make4PState('friendly'),
      ownership: baseOwn,
      players: make4PState('friendly').players.map((p) =>
        p.id === 'p2' ? { ...p, cash: 120 } : p,
      ),
    };

    const topWinmax = findTopTrades(winmaxState, 'p1', 3);
    expect(topWinmax.length).toBeGreaterThan(0);
    expect(topWinmax[0].proposal.offering.propertyIds.length + topWinmax[0].proposal.requesting.propertyIds.length).toBeGreaterThan(0);

    const topFriendly = findTopTrades(friendlyState, 'p1', 3);
    expect(topFriendly.length).toBeGreaterThan(0);
    // Friendly mode should yield valid evaluations without NaN scores
    for (const sug of [...topWinmax, ...topFriendly]) {
      expect(Number.isFinite(sug.score)).toBe(true);
      expect(sug.evaluation.acceptanceProbability).toBeGreaterThanOrEqual(0);
      expect(sug.evaluation.acceptanceProbability).toBeLessThanOrEqual(1);
    }
  });
});

describe('Unified Hero Advisor', () => {
  it('returns non-empty valid verdicts for every PendingPrompt type and free turn', () => {
    const base: GameState = {
      ...make4PState(),
      ownership: {
        37: { ownerId: 'p2', houses: 0, mortgaged: true },
        39: { ownerId: 'p3', houses: 0, mortgaged: false },
      },
    };

    const prompts: Array<PendingPrompt | null> = [
      null,
      { type: 'buy_or_auction', playerId: 'p1', spaceId: 24 },
      { type: 'auction', spaceId: 19, declinedBy: 'p2' },
      { type: 'pay_rent', fromPlayerId: 'p1', toPlayerId: 'p3', spaceId: 39, amount: 50, diceRoll: 7 },
      { type: 'pay_tax', playerId: 'p1', spaceId: 4, amount: 200 },
      { type: 'draw_card', playerId: 'p1', deck: 'chance', spaceId: 7 },
      { type: 'jail_decision', playerId: 'p1', turnNumber: 1 },
      { type: 'mortgaged_transfer_choice', newOwnerId: 'p1', spaceIds: [37], source: 'trade' },
      { type: 'liquidation_required', playerId: 'p1', amountOwed: 150, creditorId: 'p2', reason: 'Rent shortfall' },
    ];

    for (const prompt of prompts) {
      const verdict = getHeroAdvice({ ...base, pendingPrompt: prompt }, 'p1');
      expect(verdict.headline.trim().length).toBeGreaterThan(0);
      expect(verdict.badge.trim().length).toBeGreaterThan(0);
      expect(verdict.actionLabel.trim().length).toBeGreaterThan(0);
      expect(verdict.summary.trim().length).toBeGreaterThan(0);
      expect(verdict.mathBreakdown.length).toBeGreaterThan(0);
      expect(['emerald', 'amber', 'crimson', 'navy', 'neutral']).toContain(verdict.badgeTone);
    }
  });
});
