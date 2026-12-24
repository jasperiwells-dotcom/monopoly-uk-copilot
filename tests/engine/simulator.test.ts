import { describe, expect, it } from 'vitest';
import { OWNABLE_SPACES } from '../../src/data/ukBoard.ts';
import { applyAction, createInitialState } from '../../src/engine/rules.ts';
import {
  estimateQuickWinStats,
  evaluateCounterfactual,
  runSimulation,
} from '../../src/engine/simulator.ts';
import type { ArchetypeId, GameState } from '../../src/types/game.ts';

const ARCHETYPES: ArchetypeId[] = ['shark', 'traditionalist', 'hoarder', 'diplomat', 'chaotic'];

function makePlayers(count: number) {
  const names = ['Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank'];
  const colours = ['#143326', '#9B2226', '#1D4E89', '#B68A2E', '#6B3FA0', '#1E6F5C'];
  const tokens = ['🎩', '🚗', '🐕', '⛵', '🐈', '👢'];
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i + 1}`,
    name: names[i],
    token: tokens[i],
    colour: colours[i],
    isUser: i === 0,
    archetype: ARCHETYPES[i % ARCHETYPES.length],
  }));
}

function makeMidGame4P(): GameState {
  let s = createInitialState(makePlayers(4), 'board', 'winmax');
  const assign: Array<[number, string, 0 | 1 | 2 | 3 | 4 | 5, boolean]> = [
    [16, 'p1', 3, false],
    [18, 'p1', 3, false],
    [19, 'p1', 3, false],
    [5, 'p1', 0, false],
    [15, 'p1', 0, false],
    [21, 'p2', 2, false],
    [23, 'p2', 2, false],
    [24, 'p2', 2, false],
    [37, 'p3', 0, true],
    [39, 'p3', 0, false],
    [6, 'p4', 1, false],
    [8, 'p4', 1, false],
    [9, 'p4', 1, false],
  ];
  const ownership = { ...s.ownership };
  for (const [id, ownerId, houses, mortgaged] of assign) {
    ownership[id] = { ownerId, houses, mortgaged };
  }
  s = {
    ...s,
    turn: 18,
    ownership,
    players: s.players.map((p, idx) => ({
      ...p,
      cash: [650, 520, 400, 720][idx],
      position: [10, 22, 33, 5][idx],
    })),
  };
  return s;
}

describe('Monte Carlo Simulator', () => {
  it('is strictly deterministic with the same seed', () => {
    const state = makeMidGame4P();
    const r1 = runSimulation(state, { iterations: 300, seed: 424242 });
    const r2 = runSimulation(state, { iterations: 300, seed: 424242 });
    expect(r1.avgTurnsRemaining).toBe(r2.avgTurnsRemaining);
    expect(r1.winStats.map((w) => w.winProbability)).toEqual(
      r2.winStats.map((w) => w.winProbability),
    );
  });

  it('win probabilities across active players sum to 1.0 ± 1e-9 and bankrupt = 0', () => {
    let state = makeMidGame4P();
    state = applyAction(state, {
      type: 'DECLARE_BANKRUPTCY',
      playerId: 'p3',
      creditorId: 'p2',
      mortgagedChoices: { 37: 'keep_mortgaged' },
    });
    const res = runSimulation(state, { iterations: 400, seed: 1337 });
    const sum = res.winStats.reduce((a, b) => a + b.winProbability, 0);
    expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
    const bk = res.winStats.find((w) => w.playerId === 'p3');
    expect(bk?.winProbability).toBe(0);
  });

  it('produces zero NaNs across 20 randomised states (2p/3p/4p/6p, unknown positions, hotel-lock)', () => {
    let seed = 98765;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const playerCounts = [2, 3, 4, 6];
    for (let i = 0; i < 20; i += 1) {
      const count = playerCounts[i % playerCounts.length];
      let s = createInitialState(makePlayers(count), 'quick', 'winmax');

      // Randomly assign some ownables
      const ownership: GameState['ownership'] = {};
      for (const sp of OWNABLE_SPACES) {
        if (rand() < 0.45) {
          const ownerIdx = Math.floor(rand() * count);
          ownership[sp.id] = {
            ownerId: s.players[ownerIdx].id,
            houses: 0,
            mortgaged: rand() < 0.15,
          };
        }
      }

      // Inject hotel-lock pattern on a couple states
      if (i % 7 === 0) {
        ownership[1] = { ownerId: 'p1', houses: 4, mortgaged: false };
        ownership[3] = { ownerId: 'p1', houses: 4, mortgaged: false };
        ownership[37] = { ownerId: 'p2', houses: 5, mortgaged: false };
        ownership[39] = { ownerId: 'p2', houses: 5, mortgaged: false };
      }

      s = {
        ...s,
        ownership,
        players: s.players.map((p, idx) => ({
          ...p,
          cash: Math.floor(150 + rand() * 1400),
          position: i % 3 === 0 && idx % 2 === 0 ? null : Math.floor(rand() * 40),
          positionKnown: !(i % 3 === 0 && idx % 2 === 0),
          inJail: rand() < 0.2,
          inJailTurns: (rand() < 0.2 ? 1 : 0) as 0 | 1 | 2 | 3,
        })),
      };

      const res = runSimulation(s, { iterations: 80, seed: 1000 + i });
      expect(Number.isNaN(res.avgTurnsRemaining)).toBe(false);
      expect(Number.isNaN(res.confidenceMargin)).toBe(false);
      const sum = res.winStats.reduce((a, b) => a + b.winProbability, 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
      for (const w of res.winStats) {
        expect(Number.isFinite(w.winProbability)).toBe(true);
        expect(Number.isFinite(w.netWorth)).toBe(true);
        expect(Number.isFinite(w.expectedIncomePerTurn)).toBe(true);
        expect(Number.isFinite(w.bankruptcyRisk)).toBe(true);
      }
    }
  });

  it('paired CRN evaluateCounterfactual shows positive/non-negative ΔWin% for completing Orange monopoly', () => {
    const base = createInitialState(makePlayers(4), 'board', 'winmax');
    const withTwo: GameState = {
      ...base,
      ownership: {
        16: { ownerId: 'p1', houses: 0, mortgaged: false },
        18: { ownerId: 'p1', houses: 0, mortgaged: false },
      },
      players: base.players.map((p, i) => ({ ...p, cash: i === 0 ? 1140 : 1500 })),
    };
    const withMonopoly: GameState = {
      ...withTwo,
      ownership: {
        ...withTwo.ownership,
        19: { ownerId: 'p1', houses: 0, mortgaged: false },
      },
      players: withTwo.players.map((p, i) => ({ ...p, cash: i === 0 ? 940 : 1500 })),
    };
    const cf = evaluateCounterfactual(withTwo, withMonopoly, 'p1', {
      iterations: 600,
      seed: 7777,
    });
    expect(cf.delta).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(cf.confidenceMargin)).toBe(true);
  });

  it('meets performance targets: 2,500 mid-game rollouts < 1,500ms & estimateQuickWinStats < 20ms', () => {
    const state = makeMidGame4P();
    const t0 = performance.now();
    const sim = runSimulation(state, { iterations: 2500, seed: 2026 });
    const simMs = performance.now() - t0;
    expect(sim.iterations).toBe(2500);
    expect(simMs).toBeLessThan(1500);

    const t1 = performance.now();
    const quick = estimateQuickWinStats(state);
    const quickMs = performance.now() - t1;
    expect(quick).toHaveLength(4);
    expect(quickMs).toBeLessThan(20);
    const sum = quick.reduce((a, b) => a + b.winProbability, 0);
    expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
  });
});
