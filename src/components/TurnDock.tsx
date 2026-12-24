import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronRight,
  Dices,
  Gavel,
  Landmark,
  Layers,
  Moon,
  Redo2,
  ShieldAlert,
  Sparkles,
  Sun,
  Undo2,
} from 'lucide-react';
import { JAIL_FINE, getSpace } from '../data/ukBoard.ts';
import { computeJailAdvice } from '../engine/ev.ts';
import type {
  FrictionMode,
  GameState,
  MarkovResult,
  PlayStyle,
} from '../types/game.ts';

export interface TurnDockProps {
  state: GameState;
  markov: MarkovResult;
  viewerId: string;
  canUndo: boolean;
  canRedo: boolean;
  pocketMode: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onTogglePocketMode: () => void;
  onChangeFrictionMode: (mode: FrictionMode) => void;
  onChangePlayStyle: (style: PlayStyle) => void;
  onRollDice: (playerId: string, die1: number, die2: number) => void;
  onNextTurn: () => void;
  onSelectTurnPlayer?: (playerId: string) => void;
  onBuyProperty: (playerId: string, spaceId: number) => void;
  onDeclineToAuction: (playerId: string, spaceId: number) => void;
  onOpenAuction: (spaceId: number) => void;
  onPayRent: (fromPlayerId: string, toPlayerId: string, spaceId: number, amount: number) => void;
  onPayTax: (playerId: string, spaceId: number, amount: number) => void;
  onOpenCardDrawer: () => void;
  onSkipCard: (playerId: string, deck: 'chance' | 'community_chest') => void;
  onOpenLiquidation: () => void;
  onJailPay: (playerId: string) => void;
  onJailUseGoojf: (playerId: string) => void;
  onJailRollFail: (playerId: string) => void;
  onResolveMortgagedTransfer: (choice: 'unmortgage_now' | 'keep_mortgaged') => void;
  onOpenTrades: () => void;
}

const SUM_TO_DICE: Record<number, { normal: [number, number]; double?: [number, number] }> = {
  2: { normal: [1, 1], double: [1, 1] },
  3: { normal: [1, 2] },
  4: { normal: [1, 3], double: [2, 2] },
  5: { normal: [2, 3] },
  6: { normal: [2, 4], double: [3, 3] },
  7: { normal: [3, 4] },
  8: { normal: [3, 5], double: [4, 4] },
  9: { normal: [4, 5] },
  10: { normal: [4, 6], double: [5, 5] },
  11: { normal: [5, 6] },
  12: { normal: [6, 6], double: [6, 6] },
};

const DICE_SUMS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

export function TurnDock({
  state,
  markov,
  viewerId,
  canUndo,
  canRedo,
  pocketMode,
  onUndo,
  onRedo,
  onTogglePocketMode,
  onChangeFrictionMode,
  onChangePlayStyle,
  onRollDice,
  onNextTurn,
  onSelectTurnPlayer,
  onBuyProperty,
  onDeclineToAuction,
  onOpenAuction,
  onPayRent,
  onPayTax,
  onOpenCardDrawer,
  onSkipCard,
  onOpenLiquidation,
  onJailPay,
  onJailUseGoojf,
  onJailRollFail,
  onResolveMortgagedTransfer,
  onOpenTrades,
}: TurnDockProps) {
  const [doublesMode, setDoublesMode] = useState(false);

  const activePlayer = state.players[state.currentPlayerIndex] ?? state.players[0];
  if (!activePlayer) return null;

  const prompt = state.pendingPrompt;
  const isBoardOnly = state.frictionMode === 'board';
  const showPrecisionDiePicker = state.frictionMode === 'precision';
  const jailTurnNum = Math.min(3, activePlayer.inJailTurns + 1) as 1 | 2 | 3;
  const jailAdvice = activePlayer.inJail
    ? computeJailAdvice(state, activePlayer.id, jailTurnNum, markov)
    : null;

  const cycleMode = () => {
    const order: FrictionMode[] = ['quick', 'board', 'precision'];
    const idx = order.indexOf(state.frictionMode);
    onChangeFrictionMode(order[(idx + 1) % order.length]);
  };

  const modeShort =
    state.frictionMode === 'quick'
      ? 'Quick'
      : state.frictionMode === 'board'
        ? 'Board'
        : 'Precision';

  const handleSumTap = (sum: number) => {
    const mapping = SUM_TO_DICE[sum];
    const pair = doublesMode && mapping.double ? mapping.double : mapping.normal;
    if (sum === 2 || sum === 12) {
      onRollDice(activePlayer.id, pair[0], pair[1]);
    } else {
      onRollDice(activePlayer.id, pair[0], pair[1]);
    }
    if (doublesMode) setDoublesMode(false);
  };

  // Determine context-aware prompt banner
  const renderPendingPrompt = () => {
    if (!prompt) return null;

    if (prompt.type === 'buy_or_auction') {
      const space = getSpace(prompt.spaceId);
      const buyer = state.players.find((p) => p.id === prompt.playerId) ?? activePlayer;
      const price = space.price ?? 0;
      const canAfford = buyer.cash >= price;
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            background: 'rgba(200, 162, 82, 0.16)',
            border: '1.5px solid var(--brass)',
            borderRadius: 12,
            padding: '8px 10px',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 140px' }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--ink)' }}>
              {buyer.token} {space.shortName} unowned
            </div>
            <div style={{ fontSize: 11, opacity: 0.78, fontVariantNumeric: 'tabular-nums' }}>
              Face £{price} · Cash £{buyer.cash}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              disabled={!canAfford}
              onClick={() => onBuyProperty(buyer.id, space.id)}
              style={{
                minHeight: 44,
                padding: '0 14px',
                borderRadius: 10,
                border: 'none',
                background: canAfford ? '#165b3d' : '#9aa8a0',
                color: '#f7f2e7',
                fontWeight: 800,
                fontSize: 13,
                cursor: canAfford ? 'pointer' : 'not-allowed',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              Buy £{price}
            </button>
            <button
              type="button"
              onClick={() => {
                onDeclineToAuction(buyer.id, space.id);
                onOpenAuction(space.id);
              }}
              style={{
                minHeight: 44,
                padding: '0 12px',
                borderRadius: 10,
                border: '1px solid rgba(18,49,36,0.28)',
                background: '#fffdf9',
                color: '#14261c',
                fontWeight: 800,
                fontSize: 12.5,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Gavel size={14} />
              Auction
            </button>
          </div>
        </div>
      );
    }

    if (prompt.type === 'auction') {
      const space = getSpace(prompt.spaceId);
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            background: 'rgba(200, 162, 82, 0.2)',
            border: '1.5px solid var(--brass)',
            borderRadius: 12,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 800 }}>
            Mandatory auction: {space.name} (starts £1)
          </div>
          <button
            type="button"
            onClick={() => onOpenAuction(space.id)}
            style={{
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 10,
              border: 'none',
              background: '#8f6c22',
              color: '#fffdf9',
              fontWeight: 800,
              fontSize: 13,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <Gavel size={14} />
            Open Auction
          </button>
        </div>
      );
    }

    if (prompt.type === 'pay_rent') {
      const space = getSpace(prompt.spaceId);
      const from = state.players.find((p) => p.id === prompt.fromPlayerId);
      const to = state.players.find((p) => p.id === prompt.toPlayerId);
      const short = (from?.cash ?? 0) < prompt.amount;
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            background: short ? 'rgba(159, 43, 43, 0.14)' : 'rgba(18, 49, 36, 0.08)',
            border: `1.5px solid ${short ? '#9f2b2b' : 'rgba(18,49,36,0.28)'}`,
            borderRadius: 12,
            padding: '8px 10px',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 140px' }}>
            <div style={{ fontSize: 12, fontWeight: 800 }}>
              {from?.token} pays {to?.token} {to?.name}
            </div>
            <div style={{ fontSize: 11, opacity: 0.78, fontVariantNumeric: 'tabular-nums' }}>
              {space.shortName}
              {prompt.chanceStation2x ? ' (Chance ×2)' : ''}
              {prompt.chanceUtility10x ? ' (Chance 10×)' : ''} · Rent £{prompt.amount}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={() =>
                short
                  ? onOpenLiquidation()
                  : onPayRent(prompt.fromPlayerId, prompt.toPlayerId, prompt.spaceId, prompt.amount)
              }
              style={{
                minHeight: 44,
                padding: '0 14px',
                borderRadius: 10,
                border: 'none',
                background: short ? '#9f2b2b' : '#123124',
                color: '#f7f2e7',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {short ? `Resolve Shortfall (£${prompt.amount - (from?.cash ?? 0)})` : `Pay £${prompt.amount}`}
            </button>
          </div>
        </div>
      );
    }

    if (prompt.type === 'pay_tax') {
      const space = getSpace(prompt.spaceId);
      const payer = state.players.find((p) => p.id === prompt.playerId);
      const short = (payer?.cash ?? 0) < prompt.amount;
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            background: short ? 'rgba(159, 43, 43, 0.14)' : 'rgba(18, 49, 36, 0.08)',
            border: `1.5px solid ${short ? '#9f2b2b' : 'rgba(18,49,36,0.28)'}`,
            borderRadius: 12,
            padding: '8px 10px',
          }}
        >
          <div>
            <div style={{ fontSize: 12, fontWeight: 800 }}>{space.name}</div>
            <div style={{ fontSize: 11, opacity: 0.78, fontVariantNumeric: 'tabular-nums' }}>
              Flat official UK tax: £{prompt.amount}
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              short ? onOpenLiquidation() : onPayTax(prompt.playerId, prompt.spaceId, prompt.amount)
            }
            style={{
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 10,
              border: 'none',
              background: short ? '#9f2b2b' : '#123124',
              color: '#f7f2e7',
              fontWeight: 800,
              fontSize: 13,
              cursor: 'pointer',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {short ? 'Resolve Shortfall' : `Pay £${prompt.amount}`}
          </button>
        </div>
      );
    }

    if (prompt.type === 'draw_card') {
      const label = prompt.deck === 'chance' ? 'Chance' : 'Community Chest';
      const remaining = state.decks[prompt.deck].remaining.length;
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            background: prompt.deck === 'chance' ? 'rgba(240,127,34,0.14)' : 'rgba(29,78,137,0.12)',
            border: `1.5px solid ${prompt.deck === 'chance' ? '#d96b1f' : '#265c96'}`,
            borderRadius: 12,
            padding: '8px 10px',
          }}
        >
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 800 }}>Draw {label}</div>
            <div style={{ fontSize: 11, opacity: 0.78, fontVariantNumeric: 'tabular-nums' }}>
              {remaining}/16 cards left in pile
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={onOpenCardDrawer}
              style={{
                minHeight: 44,
                padding: '0 14px',
                borderRadius: 10,
                border: 'none',
                background: prompt.deck === 'chance' ? '#c25711' : '#1e4e82',
                color: '#fffdf9',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <Layers size={14} />
              Pick Card
            </button>
            <button
              type="button"
              onClick={() => onSkipCard(prompt.playerId, prompt.deck)}
              style={{
                minHeight: 44,
                padding: '0 10px',
                borderRadius: 10,
                border: '1px solid rgba(18,49,36,0.22)',
                background: '#fffdf9',
                color: '#14261c',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Skip
            </button>
          </div>
        </div>
      );
    }

    if (prompt.type === 'mortgaged_transfer_choice') {
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            background: 'rgba(200, 162, 82, 0.16)',
            border: '1.5px solid var(--brass)',
            borderRadius: 12,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 800 }}>
            UK 10% mortgaged deed transfer ({prompt.spaceIds.length})
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={() => onResolveMortgagedTransfer('unmortgage_now')}
              style={{
                minHeight: 44,
                padding: '0 11px',
                borderRadius: 10,
                border: 'none',
                background: '#165b3d',
                color: '#f7f2e7',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Unmortgage 55%
            </button>
            <button
              type="button"
              onClick={() => onResolveMortgagedTransfer('keep_mortgaged')}
              style={{
                minHeight: 44,
                padding: '0 11px',
                borderRadius: 10,
                border: '1px solid rgba(18,49,36,0.24)',
                background: '#fffdf9',
                color: '#14261c',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Keep 10%
            </button>
          </div>
        </div>
      );
    }

    if (prompt.type === 'liquidation_required') {
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            background: 'rgba(159, 43, 43, 0.16)',
            border: '1.5px solid #9f2b2b',
            borderRadius: 12,
            padding: '8px 10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <ShieldAlert size={16} color="#9f2b2b" />
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: '#7a1c1c' }}>
                Shortfall £{prompt.amountOwed}
              </div>
              <div style={{ fontSize: 11, opacity: 0.8 }}>{prompt.reason}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenLiquidation}
            style={{
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 10,
              border: 'none',
              background: '#9f2b2b',
              color: '#fffdf9',
              fontWeight: 800,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            Resolve
          </button>
        </div>
      );
    }

    return null;
  };

  return (
    <footer
      aria-label="Turn controls dock"
      style={{
        position: 'sticky',
        bottom: 0,
        zIndex: 35,
        background: pocketMode
          ? 'rgba(15, 29, 23, 0.97)'
          : 'rgba(247, 242, 231, 0.97)',
        color: pocketMode ? '#e8dcc0' : '#14261c',
        borderTop: pocketMode
          ? '1px solid rgba(214, 195, 154, 0.28)'
          : '1.5px solid rgba(200, 162, 82, 0.55)',
        backdropFilter: 'blur(12px)',
        padding: '10px 12px calc(10px + env(safe-area-inset-bottom, 0px))',
        boxShadow: '0 -8px 26px rgba(0,0,0,0.2)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {/* Active player & doubles warning */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: activePlayer.colour,
              display: 'grid',
              placeItems: 'center',
              fontSize: 15,
              flexShrink: 0,
              boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
            }}
          >
            {activePlayer.token}
          </span>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontWeight: 800,
                fontSize: 13,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {activePlayer.name}
              {activePlayer.id === viewerId ? ' (You)' : ''}{' '}
              <span style={{ opacity: 0.65, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                · T{state.turn} · £{activePlayer.cash}
              </span>
            </div>
            {activePlayer.doublesStreak >= 2 && (
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 800,
                  color: '#b92b27',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <AlertTriangle size={11} />
                2nd double! Next double → Go To Jail
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            onClick={onOpenTrades}
            className="mm-btn"
            style={{
              minHeight: 38,
              padding: '0 10px',
              borderRadius: 9,
              border: '1px solid rgba(200,162,82,0.5)',
              background: pocketMode ? 'rgba(214,195,154,0.12)' : 'rgba(200,162,82,0.16)',
              color: pocketMode ? '#e2c27a' : '#5e440d',
              fontWeight: 800,
              fontSize: 11.5,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <ArrowLeftRight size={13} />
            Trade
          </button>
          <button
            type="button"
            onClick={onNextTurn}
            className="mm-btn"
            style={{
              minHeight: 38,
              padding: '0 12px',
              borderRadius: 9,
              border: 'none',
              background: pocketMode ? '#c8a252' : '#123124',
              color: pocketMode ? '#0d1a14' : '#f7f2e7',
              fontWeight: 800,
              fontSize: 12,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
            }}
          >
            Next Turn
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {/* 1-Tap Turn Switcher (jump straight to whoever actually rolled) */}
      {onSelectTurnPlayer && state.players.filter((p) => !p.bankrupt).length > 1 && (
        <div
          style={{
            display: 'flex',
            gap: 5,
            overflowX: 'auto',
            paddingBottom: 2,
          }}
          aria-label="Switch active turn player"
        >
          {state.players
            .filter((p) => !p.bankrupt)
            .map((p) => {
              const isAct = p.id === activePlayer.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    if (!isAct) onSelectTurnPlayer(p.id);
                  }}
                  aria-pressed={isAct}
                  style={{
                    minHeight: 30,
                    padding: '0 9px',
                    borderRadius: 999,
                    border: isAct
                      ? '1.5px solid var(--brass)'
                      : '1px solid rgba(18,49,36,0.18)',
                    background: isAct
                      ? pocketMode
                        ? '#c8a252'
                        : '#123124'
                      : pocketMode
                        ? 'rgba(255,255,255,0.06)'
                        : 'rgba(18,49,36,0.06)',
                    color: isAct
                      ? pocketMode
                        ? '#0d1a14'
                        : '#f7f2e7'
                      : 'inherit',
                    fontSize: 11.5,
                    fontWeight: isAct ? 800 : 600,
                    cursor: isAct ? 'default' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  <span style={{ fontSize: 12 }}>{p.token}</span>
                  <span>{p.name}</span>
                </button>
              );
            })}
        </div>
      )}

      {/* Context-aware Pending Prompt */}
      {renderPendingPrompt()}

      {/* Controls body adapted by frictionMode */}
      {!isBoardOnly && activePlayer.inJail && jailAdvice && (!prompt || prompt.type === 'jail_decision') && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: 8,
            borderRadius: 11,
            background: pocketMode ? 'rgba(255,255,255,0.05)' : 'rgba(18,49,36,0.06)',
            border: '1px solid rgba(200,162,82,0.35)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11.5,
              fontWeight: 700,
              gap: 6,
              flexWrap: 'wrap',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Landmark size={13} />
              In Jail — Turn {jailTurnNum}/3
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 800,
                padding: '2px 8px',
                borderRadius: 999,
                background:
                  jailAdvice.action === 'stay'
                    ? '#1e4e82'
                    : jailAdvice.action === 'pay'
                      ? '#165b3d'
                      : '#8f6c22',
                color: '#fffdf9',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              EV Best: {jailAdvice.action === 'stay' ? 'Stay' : jailAdvice.action === 'pay' ? 'Pay £50' : 'Use GOOJF'} (Stay £{Math.round(jailAdvice.evStay)} vs Pay £{Math.round(jailAdvice.evPay)})
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
            <button
              type="button"
              disabled={activePlayer.cash < JAIL_FINE}
              onClick={() => onJailPay(activePlayer.id)}
              style={{
                minHeight: 42,
                borderRadius: 9,
                border: jailAdvice.action === 'pay' ? '2px solid #c8a252' : '1px solid rgba(18,49,36,0.2)',
                background: '#165b3d',
                color: '#f7f2e7',
                fontWeight: 800,
                fontSize: 11.5,
                cursor: activePlayer.cash >= JAIL_FINE ? 'pointer' : 'not-allowed',
                opacity: activePlayer.cash >= JAIL_FINE ? 1 : 0.45,
              }}
            >
              Pay £50
            </button>
            <button
              type="button"
              disabled={activePlayer.goojfCards <= 0}
              onClick={() => onJailUseGoojf(activePlayer.id)}
              style={{
                minHeight: 42,
                borderRadius: 9,
                border: jailAdvice.action === 'use_goojf' ? '2px solid #c8a252' : '1px solid rgba(18,49,36,0.2)',
                background: activePlayer.goojfCards > 0 ? '#8f6c22' : 'rgba(128,128,128,0.2)',
                color: activePlayer.goojfCards > 0 ? '#fffdf9' : 'inherit',
                fontWeight: 800,
                fontSize: 11.5,
                cursor: activePlayer.goojfCards > 0 ? 'pointer' : 'not-allowed',
              }}
            >
              GOOJF ({activePlayer.goojfCards})
            </button>
            <button
              type="button"
              onClick={() => onRollDice(activePlayer.id, 3, 3)}
              title="Exits Jail immediately on doubles (no extra roll)"
              style={{
                minHeight: 42,
                borderRadius: 9,
                border: '1px solid rgba(18,49,36,0.2)',
                background: '#1e4e82',
                color: '#fffdf9',
                fontWeight: 800,
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              Roll 2×
            </button>
            <button
              type="button"
              onClick={() => onJailRollFail(activePlayer.id)}
              style={{
                minHeight: 42,
                borderRadius: 9,
                border: jailAdvice.action === 'stay' ? '2px solid #c8a252' : '1px solid rgba(18,49,36,0.2)',
                background: pocketMode ? '#22382e' : '#ebe3d0',
                color: pocketMode ? '#e8dcc0' : '#14261c',
                fontWeight: 800,
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              Failed Roll
            </button>
          </div>
        </div>
      )}

      {!isBoardOnly && !activePlayer.inJail && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                opacity: 0.78,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Dices size={13} />
              {showPrecisionDiePicker ? 'Precision 2d6 (tap sum or Doubles)' : '1-Tap 2d6 Sum'}
              {state.lastDice ? (
                <span style={{ fontVariantNumeric: 'tabular-nums', opacity: 0.85 }}>
                  · last {state.lastDice.die1}+{state.lastDice.die2}={state.lastDice.total}
                  {state.lastDice.isDouble ? ' (2×)' : ''}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              onClick={() => setDoublesMode((d) => !d)}
              style={{
                minHeight: 30,
                padding: '0 10px',
                borderRadius: 999,
                border: doublesMode
                  ? '1.5px solid #9f2b2b'
                  : '1px solid rgba(18,49,36,0.22)',
                background: doublesMode
                  ? '#9f2b2b'
                  : pocketMode
                    ? 'rgba(255,255,255,0.06)'
                    : '#fffdf9',
                color: doublesMode ? '#fffdf9' : 'inherit',
                fontWeight: 800,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              {doublesMode ? 'Doubles ON!' : 'Doubles?'}
            </button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(11, minmax(0, 1fr))',
              gap: 4,
            }}
          >
            {DICE_SUMS.map((sum) => {
              const hasDouble = Boolean(SUM_TO_DICE[sum].double);
              const highlight = doublesMode && hasDouble;
              const disabled = doublesMode && !hasDouble;
              return (
                <button
                  key={sum}
                  type="button"
                  disabled={disabled}
                  onClick={() => handleSumTap(sum)}
                  style={{
                    minHeight: 44,
                    padding: 0,
                    borderRadius: 9,
                    border: highlight
                      ? '2px solid #9f2b2b'
                      : pocketMode
                        ? '1px solid rgba(214,195,154,0.22)'
                        : '1px solid rgba(18,49,36,0.18)',
                    background: highlight
                      ? 'rgba(159,43,43,0.18)'
                      : pocketMode
                        ? '#172b22'
                        : '#fffdf9',
                    color: disabled ? 'rgba(128,128,128,0.45)' : 'inherit',
                    fontWeight: 800,
                    fontSize: 13.5,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    fontVariantNumeric: 'tabular-nums',
                    opacity: disabled ? 0.4 : 1,
                  }}
                >
                  {sum}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Always-accessible mini toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          paddingTop: 2,
          borderTop: pocketMode ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(18,49,36,0.08)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            aria-label="Undo"
            style={{
              minHeight: 34,
              minWidth: 38,
              borderRadius: 8,
              border: '1px solid rgba(18,49,36,0.18)',
              background: pocketMode ? 'rgba(255,255,255,0.05)' : '#fffdf9',
              color: 'inherit',
              opacity: canUndo ? 1 : 0.35,
              cursor: canUndo ? 'pointer' : 'not-allowed',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            aria-label="Redo"
            style={{
              minHeight: 34,
              minWidth: 38,
              borderRadius: 8,
              border: '1px solid rgba(18,49,36,0.18)',
              background: pocketMode ? 'rgba(255,255,255,0.05)' : '#fffdf9',
              color: 'inherit',
              opacity: canRedo ? 1 : 0.35,
              cursor: canRedo ? 'pointer' : 'not-allowed',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Redo2 size={14} />
          </button>
          <button
            type="button"
            onClick={onOpenCardDrawer}
            aria-label="Open card drawer"
            style={{
              minHeight: 34,
              padding: '0 9px',
              borderRadius: 8,
              border: '1px solid rgba(18,49,36,0.18)',
              background: pocketMode ? 'rgba(255,255,255,0.05)' : '#fffdf9',
              color: 'inherit',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Layers size={12} />
            Cards
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <button
            type="button"
            onClick={cycleMode}
            title="Cycle tracking mode"
            style={{
              minHeight: 34,
              padding: '0 9px',
              borderRadius: 999,
              border: '1px solid rgba(200,162,82,0.45)',
              background: pocketMode ? 'rgba(200,162,82,0.14)' : 'rgba(200,162,82,0.16)',
              color: pocketMode ? '#e2c27a' : '#5e440d',
              fontSize: 11,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            {modeShort}
          </button>
          <button
            type="button"
            onClick={() =>
              onChangePlayStyle(state.playStyle === 'winmax' ? 'friendly' : 'winmax')
            }
            style={{
              minHeight: 34,
              padding: '0 9px',
              borderRadius: 999,
              border: '1px solid rgba(18,49,36,0.2)',
              background:
                state.playStyle === 'winmax'
                  ? '#123124'
                  : 'rgba(159,43,43,0.12)',
              color: state.playStyle === 'winmax' ? '#e2c27a' : pocketMode ? '#f0c4c4' : '#7a1c1c',
              fontSize: 11,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
            }}
          >
            <Sparkles size={11} />
            {state.playStyle === 'winmax' ? 'Win-Max' : 'Friendly'}
          </button>
          <button
            type="button"
            onClick={onTogglePocketMode}
            aria-label={pocketMode ? 'Exit Pocket Mode' : 'Enter Pocket Mode'}
            style={{
              minHeight: 34,
              minWidth: 34,
              borderRadius: 999,
              border: '1px solid rgba(18,49,36,0.2)',
              background: pocketMode ? '#1e352b' : '#fffdf9',
              color: pocketMode ? '#e2c27a' : '#14261c',
              cursor: 'pointer',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            {pocketMode ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </div>
    </footer>
  );
}
