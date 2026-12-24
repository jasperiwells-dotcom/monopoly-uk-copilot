import { evaluateCounterfactual, runSimulation } from './simulator.ts';
import type { CounterfactualResult } from './simulator.ts';
import type { WorkerRequest, WorkerResponse } from './worker.ts';
import type { GameState, SimulationSummary } from '../types/game.ts';

export interface SimulateCallbacks {
  iterations?: number;
  seed?: number;
  maxTurns?: number;
  onProgress?: (summary: SimulationSummary) => void;
  onDone?: (summary: SimulationSummary) => void;
  onError?: (error: Error) => void;
}

interface PendingCounterfactual {
  resolve: (result: CounterfactualResult) => void;
  reject: (err: Error) => void;
}

function canUseWebWorker(): boolean {
  return typeof Worker !== 'undefined';
}

/**
 * Browser-safe client wrapping the Monte Carlo Web Worker.
 * Automatically falls back to synchronous `runSimulation` / `evaluateCounterfactual`
 * when running outside a browser (e.g., Node/SSR/Vitest tests).
 */
export class SimulationClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private nextJobId = 1;
  private activeSimJobId = 0;
  private simCallbacks = new Map<number, SimulateCallbacks>();
  private cfCallbacks = new Map<number, PendingCounterfactual>();

  private ensureWorker(): Worker | null {
    if (this.workerFailed || !canUseWebWorker()) return null;
    if (this.worker) return this.worker;

    try {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        this.handleMessage(event.data);
      };
      worker.onerror = (event) => {
        this.workerFailed = true;
        const err = new Error(event.message || 'Simulation worker failed');
        for (const cb of this.simCallbacks.values()) {
          cb.onError?.(err);
        }
        this.simCallbacks.clear();
        for (const pending of this.cfCallbacks.values()) {
          pending.reject(err);
        }
        this.cfCallbacks.clear();
        worker.terminate();
        this.worker = null;
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  private handleMessage(msg: WorkerResponse): void {
    if (!msg) return;

    if (msg.type === 'PROGRESS') {
      if (msg.jobId !== this.activeSimJobId) return;
      this.simCallbacks.get(msg.jobId)?.onProgress?.(msg.summary);
      return;
    }

    if (msg.type === 'DONE') {
      const cb = this.simCallbacks.get(msg.jobId);
      this.simCallbacks.delete(msg.jobId);
      if (msg.jobId !== this.activeSimJobId) return;
      cb?.onDone?.(msg.summary);
      return;
    }

    if (msg.type === 'COUNTERFACTUAL_DONE') {
      const pending = this.cfCallbacks.get(msg.jobId);
      this.cfCallbacks.delete(msg.jobId);
      pending?.resolve(msg.result);
      return;
    }

    if (msg.type === 'ERROR') {
      const err = new Error(msg.message);
      const simCb = this.simCallbacks.get(msg.jobId);
      if (simCb) {
        this.simCallbacks.delete(msg.jobId);
        simCb.onError?.(err);
      }
      const cfCb = this.cfCallbacks.get(msg.jobId);
      if (cfCb) {
        this.cfCallbacks.delete(msg.jobId);
        cfCb.reject(err);
      }
    }
  }

  /**
   * Starts a progressive Monte Carlo simulation.
   * Returns a cancellation function that suppresses callbacks for this job.
   */
  simulate(state: GameState, opts: SimulateCallbacks = {}): () => void {
    const jobId = this.nextJobId++;
    this.activeSimJobId = jobId;
    const iterations = opts.iterations ?? 2500;
    const worker = this.ensureWorker();

    if (worker) {
      this.simCallbacks.set(jobId, opts);
      const request: WorkerRequest = {
        type: 'SIMULATE',
        jobId,
        state,
        iterations,
        seed: opts.seed,
        maxTurns: opts.maxTurns,
      };
      worker.postMessage(request);

      return () => {
        this.simCallbacks.delete(jobId);
        if (this.activeSimJobId === jobId) {
          this.activeSimJobId = 0;
        }
      };
    }

    // Synchronous fallback (Node / SSR / environments without Worker)
    let cancelled = false;
    const runSync = () => {
      if (cancelled || this.activeSimJobId !== jobId) return;
      try {
        const firstChunk = Math.min(350, iterations);
        if (firstChunk < iterations && opts.onProgress) {
          opts.onProgress(
            runSimulation(state, {
              iterations: firstChunk,
              seed: opts.seed,
              maxTurns: opts.maxTurns,
            }),
          );
        }
        if (cancelled || this.activeSimJobId !== jobId) return;
        const summary = runSimulation(state, {
          iterations,
          seed: opts.seed,
          maxTurns: opts.maxTurns,
        });
        if (!cancelled && this.activeSimJobId === jobId) {
          opts.onDone?.(summary);
        }
      } catch (err) {
        if (!cancelled && this.activeSimJobId === jobId) {
          opts.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
    };

    queueMicrotask(runSync);

    return () => {
      cancelled = true;
      if (this.activeSimJobId === jobId) {
        this.activeSimJobId = 0;
      }
    };
  }

  /**
   * Runs a paired Common Random Numbers counterfactual comparison between
   * `baseState` and `altState` for `viewerId`.
   */
  evaluateAction(
    baseState: GameState,
    altState: GameState,
    viewerId: string,
    iterations = 1200,
    seed?: number,
    maxTurns?: number,
  ): Promise<CounterfactualResult> {
    const worker = this.ensureWorker();
    if (worker) {
      const jobId = this.nextJobId++;
      return new Promise<CounterfactualResult>((resolve, reject) => {
        this.cfCallbacks.set(jobId, { resolve, reject });
        const request: WorkerRequest = {
          type: 'COUNTERFACTUAL',
          jobId,
          baseState,
          altState,
          viewerId,
          iterations,
          seed,
          maxTurns,
        };
        worker.postMessage(request);
      });
    }

    try {
      return Promise.resolve(
        evaluateCounterfactual(baseState, altState, viewerId, {
          iterations,
          seed,
          maxTurns,
        }),
      );
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  dispose(): void {
    this.activeSimJobId = 0;
    this.simCallbacks.clear();
    for (const pending of this.cfCallbacks.values()) {
      pending.reject(new Error('SimulationClient disposed'));
    }
    this.cfCallbacks.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

let singletonClient: SimulationClient | null = null;

export function createSimulationClient(): SimulationClient {
  if (!singletonClient) {
    singletonClient = new SimulationClient();
  }
  return singletonClient;
}
