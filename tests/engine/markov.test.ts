import { describe, expect, it } from 'vitest';
import {
  MARKOV_STATE_COUNT,
  buildTransitionMatrix,
  computeMarkov,
  getChanceMultiplierBonus,
  getPlayerHorizonDistribution,
  getPlayerLandingDistribution,
  stateIndex,
} from '../../src/engine/markov.ts';
import { applyAction, createInitialState } from '../../src/engine/rules.ts';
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

describe('Markov Chain (123x123 UK Monopoly)', () => {
  it('builds a valid 123x123 row-stochastic matrix with non-negative entries', () => {
    for (const regime of ['short_stay', 'long_stay'] as const) {
      const mat = buildTransitionMatrix(undefined, regime);
      expect(mat).toHaveLength(MARKOV_STATE_COUNT);
      expect(MARKOV_STATE_COUNT).toBe(123);

      for (let i = 0; i < MARKOV_STATE_COUNT; i += 1) {
        expect(mat[i]).toHaveLength(MARKOV_STATE_COUNT);
        let rowSum = 0;
        for (let j = 0; j < MARKOV_STATE_COUNT; j += 1) {
          expect(mat[i][j]).toBeGreaterThanOrEqual(0);
          rowSum += mat[i][j];
        }
        expect(Math.abs(rowSum - 1)).toBeLessThan(1e-10);
      }
    }
  });

  it('stationary distribution sums to 1.0 ± 1e-10 in both regimes', () => {
    for (const regime of ['short_stay', 'long_stay'] as const) {
      const m = computeMarkov(undefined, regime);
      expect(m.probabilities).toHaveLength(40);
      const sum = m.probabilities.reduce((a, b) => a + b, 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-10);
      for (const p of m.probabilities) {
        expect(p).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('reproduces published UK Monopoly landing frequency benchmarks', () => {
    const shortM = computeMarkov(undefined, 'short_stay');
    const longM = computeMarkov(undefined, 'long_stay');

    // Jail (10) is highest visit frequency in both regimes
    const jailIdx = 10;
    const maxShort = Math.max(...shortM.probabilities);
    const maxLong = Math.max(...longM.probabilities);
    expect(shortM.probabilities[jailIdx]).toBe(maxShort);
    expect(longM.probabilities[jailIdx]).toBe(maxLong);

    // long_stay Jail > short_stay Jail
    expect(longM.probabilities[jailIdx]).toBeGreaterThan(shortM.probabilities[jailIdx]);

    // Trafalgar Square (24) > Mayfair (39)
    expect(shortM.probabilities[24]).toBeGreaterThan(shortM.probabilities[39]);

    // Vine Street (19) > Old Kent Road (1)
    expect(shortM.probabilities[19]).toBeGreaterThan(shortM.probabilities[1]);

    // Go To Jail (30) is never an ending steady-state square (teleports straight to Jail)
    expect(shortM.probabilities[30]).toBeLessThan(1e-10);
  });

  it('reflects dynamic card deck depletion (removing ch_mayfair drops Mayfair prob)', () => {
    const baseState = make4PState();
    const baseM = computeMarkov(baseState, 'short_stay');

    const depleted: GameState = {
      ...baseState,
      decks: {
        ...baseState.decks,
        chance: {
          ...baseState.decks.chance,
          remaining: baseState.decks.chance.remaining.filter((id) => id !== 'ch_mayfair'),
          discard: ['ch_mayfair'],
        },
      },
    };
    const depM = computeMarkov(depleted, 'short_stay');

    expect(depM.probabilities[39]).toBeLessThan(baseM.probabilities[39]);
    const sum = depM.probabilities.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - 1)).toBeLessThan(1e-10);

    // Holding GOOJF changes remaining Chance cards from 16 -> 15, boosting multiplier odds
    const baseBonus = getChanceMultiplierBonus(baseState);
    const withGoojf = applyAction(baseState, {
      type: 'DRAW_CARD',
      playerId: 'p1',
      deck: 'chance',
      cardId: 'ch_goojf',
    });
    const goojfBonus = getChanceMultiplierBonus(withGoojf);
    expect(goojfBonus.station2xProb).toBeGreaterThan(baseBonus.station2xProb);
    expect(goojfBonus.utility10xProb).toBeGreaterThan(baseBonus.utility10xProb);
  });

  it('falls back to steady-state when position is unknown, and exact 1-roll when known', () => {
    const state = make4PState();
    const m = computeMarkov(state, 'short_stay');

    // Known position = 0 (GO)
    const known = getPlayerLandingDistribution(state, 'p1', m);
    expect(known.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    // From GO, rolling 2d6=3..12 cannot land on Old Kent Road (1)
    expect(known[1]).toBe(0);
    // Square 6 (Angel) reachable by roll 6 (5/36)
    expect(known[6]).toBeCloseTo(5 / 36, 10);

    // Unknown position
    const unkState = applyAction(state, { type: 'MARK_POSITION_UNKNOWN', playerId: 'p1' });
    const unk = getPlayerLandingDistribution(unkState, 'p1', m);
    for (let i = 0; i < 40; i += 1) {
      expect(unk[i]).toBeCloseTo(m.probabilities[i], 12);
    }

    const unkHorizon = getPlayerHorizonDistribution(unkState, 'p1', 3, m);
    for (let i = 0; i < 40; i += 1) {
      expect(unkHorizon[i]).toBeCloseTo(m.probabilities[i], 12);
    }
  });

  it('mathematically chains Chance sq 36 "Go back 3 spaces" into Community Chest sq 33', () => {
    // Isolate state (sq 34, streak 0) rolling 2 -> lands on Chance 36.
    // Force Chance deck = [ch_back_3] and CC deck = [cc_go] so 100% of Chance 36 flows to GO (0) via CC 33!
    const state = make4PState();
    const forced: GameState = {
      ...state,
      decks: {
        chance: {
          remaining: ['ch_back_3'],
          discard: state.decks.chance.remaining.filter((id) => id !== 'ch_back_3'),
          goojfHeldBy: null,
        },
        community_chest: {
          remaining: ['cc_go'],
          discard: state.decks.community_chest.remaining.filter((id) => id !== 'cc_go'),
          goojfHeldBy: null,
        },
      },
    };
    const mat = buildTransitionMatrix(forced, 'short_stay');
    const row = mat[stateIndex(34, 0)];
    // Probability of rolling 2 (1+1) = 1/36 -> streak becomes 1 -> lands on Chance 36 -> ch_back_3 -> CC 33 -> cc_go -> sq 0 (streak 1)
    expect(row[stateIndex(0, 1)]).toBeGreaterThanOrEqual(1 / 36 - 1e-12);
    // And cannot remain directly on CC 33 (streak 1) since CC deck is 100% cc_go
    expect(row[stateIndex(33, 1)]).toBe(0);
  });
});
