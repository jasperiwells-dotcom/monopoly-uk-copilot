import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { BarChart3, ArrowLeftRight, LayoutGrid, RotateCcw } from 'lucide-react';
import './theme.css';
import './index.css';
import { ActionSheet } from './components/ActionSheet.tsx';
import type { ActionMode } from './components/ActionSheet.tsx';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import { AuctionModal } from './components/AuctionModal.tsx';
import { BoardMap } from './components/BoardMap.tsx';
import type { HeatmapMode } from './components/BoardMap.tsx';
import { CardDrawer } from './components/CardDrawer.tsx';
import { HeroAdvisor } from './components/HeroAdvisor.tsx';
import { LiquidationModal } from './components/LiquidationModal.tsx';
import { PlayerBar } from './components/PlayerBar.tsx';
import { PropertySheet } from './components/PropertySheet.tsx';
import { SetupScreen } from './components/SetupScreen.tsx';
import { TradeLab } from './components/TradeLab.tsx';
import { TurnDock } from './components/TurnDock.tsx';
import { WinProbStrip } from './components/WinProbStrip.tsx';
import type { LiquidityRiskLevel } from './components/WinProbStrip.tsx';
import { getHeroAdvice, getTableAlerts } from './engine/advisor.ts';
import { computeLiquidityRisk } from './engine/liquidation.ts';
import { computeMarkov } from './engine/markov.ts';
import {
  recordAuctionObservation,
  recordBigRentTilt,
  recordTradeOutcome,
} from './engine/psychology.ts';
import {
  applyAction,
  clearStoredState,
  createHistoryStack,
  createInitialState,
  loadStateFromStorage,
  pushHistory,
  redoState,
  saveStateToStorage,
  undoState,
} from './engine/rules.ts';
import type { HistoryStack, InitialPlayerConfig } from './engine/rules.ts';
import { estimateQuickWinStats } from './engine/simulator.ts';
import { createSimulationClient } from './engine/workerClient.ts';
import type {
  ArchetypeId,
  CardDeckKind,
  FrictionMode,
  GameAction,
  GameState,
  LiquidationStep,
  PlayStyle,
  PlayerWinStats,
  SuggestedAction,
  TradeProposal,
} from './types/game.ts';

type ActiveTab = 'play' | 'trades' | 'analytics';

const POCKET_KEY = 'mayfair_mind_pocket_v1';

class ErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'Unexpected error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Mayfair Mind ErrorBoundary:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            minHeight: '100dvh',
            background: 'var(--felt-deep)',
            color: 'var(--on-felt)',
            display: 'grid',
            placeItems: 'center',
            padding: 24,
            textAlign: 'center',
          }}
        >
          <div className="mm-card" style={{ maxWidth: 420, padding: 24 }}>
            <h1 style={{ fontFamily: 'var(--font-serif)', margin: '0 0 8px' }}>
              Mayfair Mind hit a snag
            </h1>
            <p style={{ fontSize: 13, opacity: 0.8, marginBottom: 16 }}>{this.state.message}</p>
            <button
              type="button"
              className="mm-btn mm-btn-primary"
              onClick={() => {
                clearStoredState();
                window.location.reload();
              }}
            >
              Reset &amp; Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function getViewerId(state: GameState): string {
  return (
    state.players.find((p) => p.isUser && !p.bankrupt)?.id ??
    state.players.find((p) => p.isUser)?.id ??
    state.players.find((p) => !p.bankrupt)?.id ??
    state.players[0]?.id ??
    ''
  );
}

function MayfairMindApp() {
  const [savedGame, setSavedGame] = useState<GameState | null>(() => loadStateFromStorage());
  const [stack, setStack] = useState<HistoryStack | null>(null);
  const [pocketMode, setPocketMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(POCKET_KEY) === '1';
    } catch {
      return false;
    }
  });

  const [tab, setTab] = useState<ActiveTab>('play');
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMode>('ownership');
  const [teleportPlayerId, setTeleportPlayerId] = useState<string | null>(null);
  const [inspectSpaceId, setInspectSpaceId] = useState<number | null>(null);
  const [auctionSpaceId, setAuctionSpaceId] = useState<number | null>(null);
  const [cardDrawerOpen, setCardDrawerOpen] = useState(false);
  const [liquidationOpen, setLiquidationOpen] = useState(false);
  const [confirmNewGame, setConfirmNewGame] = useState(false);
  const [actionSheet, setActionSheet] = useState<{
    mode: ActionMode;
    playerId: string;
    tradeProposal?: TradeProposal;
  } | null>(null);

  // Simulation state (instant quick estimate -> progressive Web Worker refinement)
  const [workerResult, setWorkerResult] = useState<{
    signature: string;
    stats: PlayerWinStats[];
    ci: number;
    done: boolean;
  } | null>(null);
  const simClientRef = useRef<ReturnType<typeof createSimulationClient> | null>(null);
  const lastRecordedTurnRef = useRef<number>(-1);

  const state = stack?.present ?? null;

  // Apply Pocket Mode attribute on <html>
  useEffect(() => {
    document.documentElement.dataset.theme = pocketMode ? 'pocket' : 'classic';
    try {
      localStorage.setItem(POCKET_KEY, pocketMode ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [pocketMode]);

  // Register offline service worker (relative path for GitHub Pages subpath)
  useEffect(() => {
    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Ignore SW errors in restricted browsers
      });
    }
  }, []);

  // Cleanup Web Worker on unmount
  useEffect(() => {
    simClientRef.current = createSimulationClient();
    return () => {
      simClientRef.current?.dispose();
      simClientRef.current = null;
    };
  }, []);

  // Auto-save active game state to localStorage
  useEffect(() => {
    if (state) {
      saveStateToStorage(state);
    }
  }, [state]);

  // Progressive non-blocking Monte Carlo updates whenever board state materially changes
  const simSignature = useMemo(() => {
    if (!state) return '';
    return JSON.stringify({
      turn: state.turn,
      idx: state.currentPlayerIndex,
      players: state.players.map((p) => [p.id, p.cash, p.position, p.inJail, p.bankrupt, p.goojfCards]),
      own: state.ownership,
      ch: state.decks.chance.remaining.length,
      cc: state.decks.community_chest.remaining.length,
    });
  }, [state]);

  const quickStats = useMemo<PlayerWinStats[]>(
    () => (state ? estimateQuickWinStats(state) : []),
    [state],
  );

  const hasCurrentWorkerResult = workerResult !== null && workerResult.signature === simSignature;
  const simStats = hasCurrentWorkerResult ? workerResult.stats : quickStats;
  const simCI = hasCurrentWorkerResult ? workerResult.ci : 0.05;
  const isRefining = Boolean(state && (!hasCurrentWorkerResult || !workerResult.done));

  useEffect(() => {
    if (!state || !simSignature) return;
    const client = simClientRef.current;
    if (!client) return;

    const sig = simSignature;
    const turnAtStart = state.turn;

    const cancel = client.simulate(state, {
      iterations: 2500,
      onProgress: (summary) => {
        setWorkerResult({
          signature: sig,
          stats: summary.winStats,
          ci: summary.confidenceMargin,
          done: false,
        });
      },
      onDone: (summary) => {
        setWorkerResult({
          signature: sig,
          stats: summary.winStats,
          ci: summary.confidenceMargin,
          done: true,
        });

        // Snapshot win% history once per turn increment (or initial turn)
        if (summary.winStats.length > 0 && lastRecordedTurnRef.current !== turnAtStart) {
          lastRecordedTurnRef.current = turnAtStart;
          setStack((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              present: applyAction(prev.present, {
                type: 'UPDATE_WIN_HISTORY',
                stats: summary.winStats,
              }),
            };
          });
        }
      },
      onError: () => {
        setWorkerResult({
          signature: sig,
          stats: quickStats,
          ci: 0.05,
          done: true,
        });
      },
    });

    return () => {
      cancel();
    };
    // Intentionally keyed on simSignature so winHistory updates don't retrigger Monte Carlo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simSignature]);

  const dispatchAction = useCallback((action: GameAction, transform?: (s: GameState) => GameState) => {
    setStack((prev) => {
      if (!prev) return prev;
      let next = applyAction(prev.present, action);
      if (transform) next = transform(next);
      return pushHistory(prev, next);
    });
  }, []);

  const handleStartGame = (
    players: InitialPlayerConfig[],
    frictionMode: FrictionMode,
    playStyle: PlayStyle,
  ) => {
    const initial = createInitialState(players, frictionMode, playStyle);
    lastRecordedTurnRef.current = -1;
    setStack(createHistoryStack(initial));
    setSavedGame(initial);
    setTab('play');
    setTeleportPlayerId(null);
  };

  const handleResumeGame = () => {
    if (!savedGame) return;
    lastRecordedTurnRef.current = savedGame.winHistory.at(-1)?.turn ?? -1;
    setStack(createHistoryStack(savedGame));
    setTab('play');
  };

  const handleNewGameConfirmed = () => {
    clearStoredState();
    setSavedGame(null);
    setStack(null);
    setConfirmNewGame(false);
    setInspectSpaceId(null);
    setAuctionSpaceId(null);
    setCardDrawerOpen(false);
    setLiquidationOpen(false);
    setTeleportPlayerId(null);
  };

  const markov = useMemo(() => (state ? computeMarkov(state) : null), [state]);
  const viewerId = state ? getViewerId(state) : '';

  const liquidityRisks = useMemo<Record<string, LiquidityRiskLevel>>(() => {
    if (!state || !markov) return {};
    const out: Record<string, LiquidityRiskLevel> = {};
    for (const p of state.players) {
      if (!p.bankrupt) {
        out[p.id] = computeLiquidityRisk(state, p.id, 3, markov).status;
      }
    }
    return out;
  }, [state, markov]);

  const verdict = useMemo(() => {
    if (!state || !markov) return null;
    return getHeroAdvice(state, viewerId, markov, simStats);
  }, [state, viewerId, markov, simStats]);

  const alerts = useMemo(() => {
    if (!state || !markov) return [];
    return getTableAlerts(state, viewerId, markov);
  }, [state, viewerId, markov]);

  if (!state || !markov || !verdict) {
    return (
      <SetupScreen
        savedGame={savedGame}
        pocketMode={pocketMode}
        onTogglePocketMode={() => setPocketMode((p) => !p)}
        onResumeGame={handleResumeGame}
        onStartGame={handleStartGame}
      />
    );
  }

  const prompt = state.pendingPrompt;

  const handleBoardSpaceSelect = (spaceId: number) => {
    if (teleportPlayerId) {
      dispatchAction({
        type: 'SET_POSITION',
        playerId: teleportPlayerId,
        spaceId,
        resolveLanding: state.frictionMode !== 'board',
      });
      setTeleportPlayerId(null);
      return;
    }
    setInspectSpaceId(spaceId);
  };

  const handleAssignOwner = (spaceId: number, ownerId: string | null) => {
    setStack((prev) => {
      if (!prev) return prev;
      const nextOwnership = { ...prev.present.ownership };
      if (!ownerId) {
        delete nextOwnership[spaceId];
      } else {
        nextOwnership[spaceId] = {
          ownerId,
          houses: nextOwnership[spaceId]?.houses ?? 0,
          mortgaged: nextOwnership[spaceId]?.mortgaged ?? false,
        };
      }
      return pushHistory(prev, { ...prev.present, ownership: nextOwnership });
    });
  };

  const handleHeroPrimaryAction = () => {
    if (!prompt) {
      setTab('trades');
      return;
    }
    switch (prompt.type) {
      case 'buy_or_auction':
        dispatchAction({ type: 'BUY_PROPERTY', playerId: prompt.playerId, spaceId: prompt.spaceId });
        break;
      case 'auction':
        setAuctionSpaceId(prompt.spaceId);
        break;
      case 'draw_card':
        setCardDrawerOpen(true);
        break;
      case 'liquidation_required':
        setLiquidationOpen(true);
        break;
      case 'pay_rent': {
        const payer = state.players.find((p) => p.id === prompt.fromPlayerId);
        if ((payer?.cash ?? 0) < prompt.amount) {
          setLiquidationOpen(true);
        } else {
          dispatchAction(
            {
              type: 'PAY_RENT',
              fromPlayerId: prompt.fromPlayerId,
              toPlayerId: prompt.toPlayerId,
              spaceId: prompt.spaceId,
              amount: prompt.amount,
            },
            (next) => recordBigRentTilt(next, prompt.fromPlayerId, prompt.amount),
          );
        }
        break;
      }
      case 'pay_tax': {
        const payer = state.players.find((p) => p.id === prompt.playerId);
        if ((payer?.cash ?? 0) < prompt.amount) {
          setLiquidationOpen(true);
        } else {
          dispatchAction({
            type: 'PAY_TAX',
            playerId: prompt.playerId,
            spaceId: prompt.spaceId,
            amount: prompt.amount,
          });
        }
        break;
      }
      case 'jail_decision':
        dispatchAction({ type: 'JAIL_PAY', playerId: prompt.playerId });
        break;
      default:
        break;
    }
  };

  const handleExecuteTrade = (proposal: TradeProposal, fairGapTo: number) => {
    dispatchAction({ type: 'EXECUTE_TRADE', proposal }, (next) =>
      recordTradeOutcome(next, proposal.fromPlayerId, proposal.toPlayerId, true, fairGapTo),
    );
  };

  const handleRejectTrade = (
    fromPlayerId: string,
    toPlayerId: string,
    fairGapTo: number,
    reason: string,
  ) => {
    dispatchAction(
      { type: 'RECORD_TRADE_REJECTED', fromPlayerId, toPlayerId, reason },
      (next) => recordTradeOutcome(next, fromPlayerId, toPlayerId, false, fairGapTo),
    );
  };

  const handleRecordAuction = (spaceId: number, winnerId: string, price: number) => {
    dispatchAction({ type: 'RECORD_AUCTION', spaceId, winnerId, price }, (next) =>
      recordAuctionObservation(next, winnerId, spaceId, price),
    );
  };

  const handleApplyLiquidation = (playerId: string, steps: LiquidationStep[]) => {
    dispatchAction({ type: 'APPLY_LIQUIDATION', playerId, steps });
  };

  const handleDeclareBankruptcy = (
    playerId: string,
    creditorId: string | 'bank',
    mortgagedChoices?: Record<number, 'unmortgage_now' | 'keep_mortgaged'>,
  ) => {
    dispatchAction({
      type: 'DECLARE_BANKRUPTCY',
      playerId,
      creditorId,
      mortgagedChoices,
    });
  };

  const handleResolveMortgagedTransfer = (choice: 'unmortgage_now' | 'keep_mortgaged') => {
    if (!prompt || prompt.type !== 'mortgaged_transfer_choice') return;
    setStack((prev) => {
      if (!prev) return prev;
      let next: GameState = { ...prev.present, pendingPrompt: null };
      for (const id of prompt.spaceIds) {
        if (choice === 'unmortgage_now') {
          next = applyAction(next, { type: 'UNMORTGAGE', playerId: prompt.newOwnerId, spaceId: id });
        }
      }
      return pushHistory(prev, next);
    });
  };

  const activeCardDeck: CardDeckKind =
    prompt?.type === 'draw_card' ? prompt.deck : 'chance';
  const activeCardPlayerId =
    prompt?.type === 'draw_card'
      ? prompt.playerId
      : state.players[state.currentPlayerIndex]?.id ?? viewerId;

  const liquidationTarget =
    prompt?.type === 'liquidation_required'
      ? {
          playerId: prompt.playerId,
          amountOwed: prompt.amountOwed,
          creditorId: prompt.creditorId,
          reason: prompt.reason,
        }
      : prompt?.type === 'pay_rent'
        ? {
            playerId: prompt.fromPlayerId,
            amountOwed: prompt.amount,
            creditorId: prompt.toPlayerId,
            reason: `Rent payment due`,
          }
        : prompt?.type === 'pay_tax'
          ? {
              playerId: prompt.playerId,
              amountOwed: prompt.amount,
              creditorId: 'bank' as const,
              reason: `Official UK tax payment`,
            }
          : {
              playerId: viewerId,
              amountOwed: 200,
              creditorId: 'bank' as const,
              reason: 'Manual cash shortfall planner',
            };

  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', background: 'var(--felt-deep)' }}>
      {/* Top Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px 6px',
          gap: 10,
          maxWidth: 1440,
          width: '100%',
          margin: '0 auto',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
          <img
            src="./icon.svg"
            alt="Mayfair Mind"
            width={30}
            height={30}
            style={{ borderRadius: 8, flexShrink: 0 }}
          />
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontFamily: 'var(--font-serif)',
                fontSize: 18,
                fontWeight: 700,
                color: 'var(--brass-bright)',
                lineHeight: 1.05,
                whiteSpace: 'nowrap',
              }}
            >
              Mayfair Mind
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--on-felt-muted)', fontWeight: 600 }}>
              Official UK · Turn {state.turn}
            </div>
          </div>
        </div>

        <nav className="mm-tabs" aria-label="Workspace views" style={{ flexShrink: 0 }}>
          {[
            { id: 'play' as const, label: 'Play', Icon: LayoutGrid },
            { id: 'trades' as const, label: 'Trades', Icon: ArrowLeftRight },
            { id: 'analytics' as const, label: 'Stats', Icon: BarChart3 },
          ].map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`mm-tab ${tab === id ? 'is-active' : ''}`}
              aria-current={tab === id ? 'page' : undefined}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <button
          type="button"
          onClick={() => setConfirmNewGame(true)}
          aria-label="New Game"
          title="New Game / Reset Table"
          className="mm-btn mm-btn-ghost"
          style={{
            minHeight: 38,
            minWidth: 38,
            padding: '0 9px',
            borderRadius: 10,
            color: 'var(--brass-bright)',
            border: '1px solid var(--felt-border)',
            background: 'rgba(255,255,255,0.05)',
            display: 'grid',
            placeItems: 'center',
            cursor: 'pointer',
          }}
        >
          <RotateCcw size={15} />
        </button>
      </header>

      {/* Main Responsive Shell (1 col portrait phone, 2 col laptop/tablet >= 960px with full board above fold) */}
      <main className="mm-shell" style={{ flex: 1 }}>
        <div className="mm-win-slot">
          <WinProbStrip
            players={state.players}
            winStats={simStats}
            confidenceMargin={simCI}
            winHistory={state.winHistory}
            isRefining={isRefining}
            viewerId={viewerId}
            liquidityRisks={liquidityRisks}
            onSelectPlayer={(id) => {
              const p = state.players.find((pl) => pl.id === id);
              if (p && p.position !== null && p.positionKnown) {
                setInspectSpaceId(p.position);
              }
            }}
          />
        </div>

        <div className="mm-board-slot">
          <BoardMap
            state={state}
            markov={markov}
            viewerId={viewerId}
            heatmapMode={heatmapMode}
            onChangeHeatmapMode={setHeatmapMode}
            teleportPlayerId={teleportPlayerId}
            onSelectSpace={handleBoardSpaceSelect}
            onCancelTeleport={() => setTeleportPlayerId(null)}
          />
        </div>

        <div className="mm-side-slot">
          <HeroAdvisor
            verdict={verdict}
            alerts={alerts}
            onPrimaryAction={handleHeroPrimaryAction}
            onExecuteSuggestion={(sug: SuggestedAction) => {
              if (sug.kind === 'build') {
                dispatchAction({ type: 'BUILD_HOUSE', playerId: sug.playerId, spaceId: sug.spaceId });
              } else if (sug.kind === 'unmortgage') {
                dispatchAction({ type: 'UNMORTGAGE', playerId: sug.playerId, spaceId: sug.spaceId });
              } else if (sug.kind === 'trade') {
                handleExecuteTrade(sug.proposal, sug.fairGapTo);
              }
            }}
            onDismissSuggestion={(sug: SuggestedAction) => {
              if (sug.kind === 'trade') {
                handleRejectTrade(
                  sug.proposal.fromPlayerId,
                  sug.proposal.toPlayerId,
                  sug.fairGapTo,
                  'Declined suggested trade',
                );
              }
              dispatchAction({ type: 'DISMISS_SUGGESTION', key: sug.key });
            }}
            onTweakTrade={(proposal) =>
              setActionSheet({ mode: 'trade', playerId: proposal.fromPlayerId, tradeProposal: proposal })
            }
          />

          {/* Smart Decision-Driven Turn Card (sticky bottom dock on phones, clean right-column card on desktop) */}
          <TurnDock
            state={state}
            markov={markov}
            viewerId={viewerId}
            canUndo={Boolean(stack && stack.past.length > 0)}
            canRedo={Boolean(stack && stack.future.length > 0)}
            pocketMode={pocketMode}
            onUndo={() => setStack((prev) => (prev ? undoState(prev) : prev))}
            onRedo={() => setStack((prev) => (prev ? redoState(prev) : prev))}
            onTogglePocketMode={() => setPocketMode((p) => !p)}
            onChangeFrictionMode={(mode) => dispatchAction({ type: 'SET_FRICTION_MODE', mode })}
            onChangePlayStyle={(style) => dispatchAction({ type: 'SET_PLAY_STYLE', style })}
            onRollDice={(playerId, die1, die2) =>
              dispatchAction({ type: 'ROLL_DICE', playerId, die1, die2 })
            }
            onNextTurn={() => dispatchAction({ type: 'NEXT_TURN' })}
            onSelectTurnPlayer={(playerId) => dispatchAction({ type: 'NEXT_TURN', nextPlayerId: playerId })}
            onBuyProperty={(playerId, spaceId) =>
              dispatchAction({ type: 'BUY_PROPERTY', playerId, spaceId })
            }
            onDeclineToAuction={(playerId, spaceId) =>
              dispatchAction({ type: 'DECLINE_TO_AUCTION', playerId, spaceId })
            }
            onOpenAuction={(spaceId) => setAuctionSpaceId(spaceId)}
            onPayRent={(fromPlayerId, toPlayerId, spaceId, amount) =>
              dispatchAction(
                { type: 'PAY_RENT', fromPlayerId, toPlayerId, spaceId, amount },
                (next) => recordBigRentTilt(next, fromPlayerId, amount),
              )
            }
            onPayTax={(playerId, spaceId, amount) =>
              dispatchAction({ type: 'PAY_TAX', playerId, spaceId, amount })
            }
            onOpenCardDrawer={() => setCardDrawerOpen(true)}
            onSkipCard={(playerId, deck) => dispatchAction({ type: 'SKIP_CARD', playerId, deck })}
            onOpenLiquidation={() => setLiquidationOpen(true)}
            onApplyLiquidation={handleApplyLiquidation}
            onJailPay={(playerId) => dispatchAction({ type: 'JAIL_PAY', playerId })}
            onJailUseGoojf={(playerId) => dispatchAction({ type: 'JAIL_USE_GOOJF', playerId })}
            onJailRollFail={(playerId) => dispatchAction({ type: 'JAIL_ROLL_FAIL', playerId })}
            onResolveMortgagedTransfer={handleResolveMortgagedTransfer}
            onOpenTrades={() => setTab('trades')}
            onOpenActionSheet={(mode, playerId) =>
              setActionSheet({
                mode,
                playerId: playerId ?? state.players[state.currentPlayerIndex]?.id ?? viewerId,
              })
            }
          />

          {tab === 'play' && (
            <PlayerBar
              state={state}
              winStats={simStats}
              viewerId={viewerId}
              teleportPlayerId={teleportPlayerId}
              onStartTeleport={setTeleportPlayerId}
              onMarkUnknown={(playerId) => dispatchAction({ type: 'MARK_POSITION_UNKNOWN', playerId })}
              onAdjustCash={(playerId, delta, reason) =>
                dispatchAction({ type: 'ADJUST_CASH', playerId, delta, reason })
              }
              onSelectPlayer={(id) => {
                const hasDebt = Boolean(state.debts?.[id]);
                setActionSheet({ mode: hasDebt ? 'mortgage' : 'build', playerId: id });
              }}
            />
          )}

          {tab === 'trades' && (
            <TradeLab
              state={state}
              markov={markov}
              viewerId={viewerId}
              onExecuteTrade={handleExecuteTrade}
              onRejectTrade={handleRejectTrade}
              onDismissSuggestion={(key) => dispatchAction({ type: 'DISMISS_SUGGESTION', key })}
            />
          )}

          {tab === 'analytics' && (
            <AnalyticsView
              state={state}
              markov={markov}
              viewerId={viewerId}
              winStats={simStats}
              onBuildHouse={(playerId, spaceId) =>
                dispatchAction({ type: 'BUILD_HOUSE', playerId, spaceId })
              }
              onUnmortgage={(playerId, spaceId) =>
                dispatchAction({ type: 'UNMORTGAGE', playerId, spaceId })
              }
              onChangeArchetype={(playerId, archetype: ArchetypeId) =>
                dispatchAction({ type: 'SET_PLAYER_ARCHETYPE', playerId, archetype })
              }
            />
          )}
        </div>
      </main>

      {/* Modals */}
      {inspectSpaceId !== null && (
        <PropertySheet
          state={state}
          markov={markov}
          viewerId={viewerId}
          spaceId={inspectSpaceId}
          onBuildHouse={(playerId, spaceId) =>
            dispatchAction({ type: 'BUILD_HOUSE', playerId, spaceId })
          }
          onSellHouse={(playerId, spaceId, sellCount) =>
            dispatchAction({ type: 'SELL_HOUSE', playerId, spaceId, sellCount })
          }
          onMortgage={(playerId, spaceId) =>
            dispatchAction({ type: 'MORTGAGE', playerId, spaceId })
          }
          onUnmortgage={(playerId, spaceId) =>
            dispatchAction({ type: 'UNMORTGAGE', playerId, spaceId })
          }
          onAssignOwner={handleAssignOwner}
          onOpenAuction={(spaceId) => setAuctionSpaceId(spaceId)}
          onClose={() => setInspectSpaceId(null)}
        />
      )}

      {auctionSpaceId !== null && (
        <AuctionModal
          state={state}
          markov={markov}
          viewerId={viewerId}
          spaceId={auctionSpaceId}
          onRecordAuction={handleRecordAuction}
          onClose={() => setAuctionSpaceId(null)}
        />
      )}

      {cardDrawerOpen && (
        <CardDrawer
          state={state}
          initialDeck={activeCardDeck}
          playerId={activeCardPlayerId}
          onDrawCard={(deck, cardId, utilityDiceRoll) =>
            dispatchAction({
              type: 'DRAW_CARD',
              playerId: activeCardPlayerId,
              deck,
              cardId,
              utilityDiceRoll,
            })
          }
          onSkipCard={(deck) =>
            dispatchAction({ type: 'SKIP_CARD', playerId: activeCardPlayerId, deck })
          }
          onClose={() => setCardDrawerOpen(false)}
        />
      )}

      {actionSheet && (
        <ActionSheet
          state={state}
          markov={markov}
          viewerId={viewerId}
          mode={actionSheet.mode}
          playerId={actionSheet.playerId}
          tradeProposal={actionSheet.tradeProposal}
          onChangeMode={(mode) => setActionSheet((prev) => (prev ? { ...prev, mode } : prev))}
          onChangePlayer={(playerId) =>
            setActionSheet((prev) => (prev ? { ...prev, playerId } : prev))
          }
          onBuildHouse={(playerId, spaceId) =>
            dispatchAction({ type: 'BUILD_HOUSE', playerId, spaceId })
          }
          onSellHouse={(playerId, spaceId) =>
            dispatchAction({ type: 'SELL_HOUSE', playerId, spaceId })
          }
          onMortgage={(playerId, spaceId) =>
            dispatchAction({ type: 'MORTGAGE', playerId, spaceId })
          }
          onUnmortgage={(playerId, spaceId) =>
            dispatchAction({ type: 'UNMORTGAGE', playerId, spaceId })
          }
          onApplyLiquidation={handleApplyLiquidation}
          onTransferCash={(fromId, toId, amount, reason) =>
            dispatchAction({ type: 'TRANSFER_CASH', fromId, toId, amount, reason })
          }
          onAdjustCash={(playerId, delta, reason) =>
            dispatchAction({ type: 'ADJUST_CASH', playerId, delta, reason })
          }
          onExecuteTrade={handleExecuteTrade}
          onRejectTrade={handleRejectTrade}
          onDismissSuggestion={(key) => dispatchAction({ type: 'DISMISS_SUGGESTION', key })}
          onClose={() => setActionSheet(null)}
        />
      )}

      {liquidationOpen && (
        <LiquidationModal
          state={state}
          markov={markov}
          playerId={liquidationTarget.playerId}
          amountOwed={liquidationTarget.amountOwed}
          creditorId={liquidationTarget.creditorId}
          reason={liquidationTarget.reason}
          onApplyLiquidation={handleApplyLiquidation}
          onDeclareBankruptcy={handleDeclareBankruptcy}
          onClose={() => setLiquidationOpen(false)}
        />
      )}

      {confirmNewGame && (
        <div
          className="mm-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmNewGame(false);
          }}
        >
          <div className="mm-sheet" style={{ maxWidth: 380, padding: 20 }}>
            <h2 style={{ fontFamily: 'var(--font-serif)', margin: '0 0 8px', fontSize: 20 }}>
              Start a new game?
            </h2>
            <p style={{ fontSize: 13, margin: '0 0 16px', opacity: 0.8 }}>
              This clears the current saved table from this device. You can’t undo a reset.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mm-btn"
                style={{ flex: 1, minHeight: 44 }}
                onClick={() => setConfirmNewGame(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="mm-btn"
                style={{
                  flex: 1,
                  minHeight: 44,
                  background: 'var(--crimson)',
                  color: '#fffdf9',
                  border: 'none',
                  fontWeight: 800,
                }}
                onClick={handleNewGameConfirmed}
              >
                Reset Table
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <MayfairMindApp />
    </ErrorBoundary>
  );
}
