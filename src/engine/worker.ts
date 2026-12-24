import { evaluateCounterfactual, runSimulation } from './simulator.ts';
import type { CounterfactualResult } from './simulator.ts';
import type { GameState, SimulationSummary } from '../types/game.ts';

export type WorkerRequest =
  | {
      type: 'SIMULATE';
      jobId: number;
      state: GameState;
      iterations: number;
      seed?: number;
      maxTurns?: number;
    }
  | {
      type: 'COUNTERFACTUAL';
      jobId: number;
      baseState: GameState;
      altState: GameState;
      viewerId: string;
      iterations: number;
      seed?: number;
      maxTurns?: number;
    };

export type WorkerResponse =
  | {
      type: 'PROGRESS';
      jobId: number;
      summary: SimulationSummary;
    }
  | {
      type: 'DONE';
      jobId: number;
      summary: SimulationSummary;
    }
  | {
      type: 'COUNTERFACTUAL_DONE';
      jobId: number;
      result: CounterfactualResult;
    }
  | {
      type: 'ERROR';
      jobId: number;
      message: string;
    };

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
}

const workerScope = self as unknown as WorkerScopeLike;

let latestSimJobId = 0;
let latestCfJobId = 0;

function post(msg: WorkerResponse): void {
  workerScope.postMessage(msg);
}

workerScope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (!req) return;

  if (req.type === 'SIMULATE') {
    const { jobId, state, iterations, seed, maxTurns } = req;
    latestSimJobId = jobId;

    try {
      const totalIters = Math.max(1, Math.floor(iterations || 2500));
      const baseSeed = seed ?? 0x51a9c3d7;

      // First fast progressive chunk (~350 iterations) so UI updates instantly
      const firstChunk = Math.min(350, totalIters);
      if (firstChunk < totalIters) {
        const fastSummary = runSimulation(state, {
          iterations: firstChunk,
          seed: baseSeed,
          maxTurns,
        });
        if (latestSimJobId !== jobId) return;
        post({ type: 'PROGRESS', jobId, summary: fastSummary });
      }

      // Full high-precision simulation (streams intermediate progress if large)
      const fullSummary = runSimulation(state, {
        iterations: totalIters,
        seed: baseSeed,
        maxTurns,
        batchSize: totalIters >= 1500 ? Math.max(500, Math.floor(totalIters / 3)) : 0,
        onProgress: (partial) => {
          if (latestSimJobId !== jobId) return;
          if (partial.iterations > firstChunk) {
            post({ type: 'PROGRESS', jobId, summary: partial });
          }
        },
      });

      if (latestSimJobId !== jobId) return;
      post({ type: 'DONE', jobId, summary: fullSummary });
    } catch (err) {
      if (latestSimJobId !== jobId) return;
      post({
        type: 'ERROR',
        jobId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (req.type === 'COUNTERFACTUAL') {
    const { jobId, baseState, altState, viewerId, iterations, seed, maxTurns } = req;
    latestCfJobId = jobId;

    try {
      const result = evaluateCounterfactual(baseState, altState, viewerId, {
        iterations: Math.max(1, Math.floor(iterations || 1200)),
        seed,
        maxTurns,
      });
      if (latestCfJobId !== jobId) return;
      post({ type: 'COUNTERFACTUAL_DONE', jobId, result });
    } catch (err) {
      if (latestCfJobId !== jobId) return;
      post({
        type: 'ERROR',
        jobId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
