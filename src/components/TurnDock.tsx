import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  ChevronRight,
  Dices,
  Gavel,
  Hammer,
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
import { computeLiquidationPlan } from '../engine/liquidation.ts';
import type {
  FrictionMode,
  GameState,
  LiquidationStep,
  MarkovResult,
  PlayStyle,
} from '../types/game.ts';
import type { ActionMode } from './ActionSheet.tsx';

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
  onApplyLiquidation: (playerId: string, steps: LiquidationStep[]) => void;
  onJailPay: (playerId: string) => void;
  onJailUseGoojf: (playerId: string) => void;
  onJailRollFail: (playerId: string) => void;
  onResolveMortgagedTransfer: (choice: 'unmortgage_now' | 'keep_mortgaged') => void;
  onOpenTrades: () => void;
  onOpenActionSheet: (mode: ActionMode, playerId?: string) => void;
}

const DIE_FACES = [1, 2, 3, 4, 5, 6] as const;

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
  onApplyLiquidation,
  onJailPay,
  onJailUseGoojf,
  onJailRollFail,
  onResolveMortgagedTransfer,
  onOpenTrades: _onOpenTrades,
  onOpenActionSheet,
}: TurnDockProps) {
  const [die1, setDie1] = useState<number | null>(null);
  const [jailDoublesOpen, setJailDoublesOpen] = useState(false);
  const [confirmSkipNext, setConfirmSkipNext] = useState(false);

  const activePlayer = state.players[state.currentPlayerIndex] ?? state.players[0];
  const prompt = state.pendingPrompt;
  const isBoardOnly = state.frictionMode === 'board';
  const canRollNow = Boolean(activePlayer && !isBoardOnly && !activePlayer.inJail && !prompt);
  const isDoubleRoll = Boolean(state.lastDice?.isDouble && !activePlayer?.inJail && !prompt);

  // Reset die selection when turn changes or a prompt opens
  const resetKey = `${activePlayer?.id ?? ''}:${prompt?.type ?? 'none'}`;
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  if (lastResetKey !== resetKey) {
    setLastResetKey(resetKey);
    if (die1 !== null) setDie1(null);
    if (jailDoublesOpen) setJailDoublesOpen(false);
    if (confirmSkipNext) setConfirmSkipNext(false);
  }

  const shortfallTarget = useMemo(() => {
    if (!prompt) return null;
    if (prompt.type === 'pay_rent') {
      const payer = state.players.find((p) => p.id === prompt.fromPlayerId);
      if (payer && payer.cash < prompt.amount) {
        return { playerId: payer.id, amount: prompt.amount };
      }
    } else if (prompt.type === 'pay_tax') {
      const payer = state.players.find((p) => p.id === prompt.playerId);
      if (payer && payer.cash < prompt.amount) {
        return { playerId: payer.id, amount: prompt.amount };
      }
    } else if (prompt.type === 'liquidation_required') {
      const payer = state.players.find((p) => p.id === prompt.playerId);
      if (payer && payer.cash < 0) {
        return { playerId: payer.id, amount: 0 };
      }
    }
    return null;
  }, [prompt, state.players]);

  const shortfallPlan = useMemo(() => {
    if (!shortfallTarget) return null;
    return computeLiquidationPlan(state, shortfallTarget.playerId, shortfallTarget.amount, markov);
  }, [state, shortfallTarget, markov]);

  // Laptop keyboard shortcut: press keys 1–6 to enter Die 1 then Die 2 immediately
  useEffect(() => {
    if (!canRollNow || !activePlayer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const num = Number(e.key);
      if (num >= 1 && num <= 6 && Number.isInteger(num)) {
        e.preventDefault();
        if (die1 === null) {
          setDie1(num);
        } else {
          onRollDice(activePlayer.id, die1, num);
          setDie1(null);
        }
      } else if (e.key === 'Escape' && die1 !== null) {
        setDie1(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canRollNow, activePlayer, die1, onRollDice]);

  if (!activePlayer) return null;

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

  const handleDieTap = (val: number) => {
    if (die1 === null) {
      setDie1(val);
      return;
    }
    onRollDice(activePlayer.id, die1, val);
    setDie1(null);
  };

  const activePlayers = state.players.filter((p) => !p.bankrupt);

  const renderPendingPrompt = () => {
    if (!prompt) return null;

    if (prompt.type === 'buy_or_auction') {
      const space = getSpace(prompt.spaceId);
      const buyer = state.players.find((p) => p.id === prompt.playerId) ?? activePlayer;
      const price = space.price ?? 0;
      const canAfford = buyer.cash >= price;
      return (
        <div className="mm-dock-prompt">
          <div style={{ minWidth: 0, flex: '1 1 160px' }}>
            <div style={{ fontSize: 13, fontWeight: 800 }}>
              {buyer.token} {buyer.name} landed on {space.shortName}
            </div>
            <div style={{ fontSize: 11.5, opacity: 0.78, fontVariantNumeric: 'tabular-nums' }}>
              Unowned · Price £{price} · Cash £{buyer.cash}
              {!canAfford ? ' (cannot afford — must auction)' : ''}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {canAfford && (
              <button
                type="button"
                onClick={() => onBuyProperty(buyer.id, space.id)}
                className="mm-dock-cta-emerald"
              >
                Buy £{price}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onDeclineToAuction(buyer.id, space.id);
                onOpenAuction(space.id);
              }}
              className={canAfford ? 'mm-dock-cta-light' : 'mm-dock-cta-brass'}
            >
              <Gavel size={14} />
              {canAfford ? 'Auction' : 'Start Auction'}
            </button>
          </div>
        </div>
      );
    }

    if (prompt.type === 'auction') {
      const space = getSpace(prompt.spaceId);
      return (
        <div className="mm-dock-prompt">
          <div style={{ minWidth: 0, flex: '1 1 160px' }}>
            <div style={{ fontSize: 13, fontWeight: 800 }}>
              Mandatory auction: {space.name}
            </div>
            <div style={{ fontSize: 11.5, opacity: 0.78 }}>
              Starts at £1 · Anyone may bid (incl. decliner)
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenAuction(space.id)}
            className="mm-dock-cta-brass"
          >
            <Gavel size={14} />
            Open Auction
          </button>
        </div>
      );
    }

    if (prompt.type === 'pay_rent') {
      const space = getSpace(prompt.spaceId);
      const from = state.players.find((p) => p.id === prompt.fromPlayerId) ?? activePlayer;
      const to = state.players.find((p) => p.id === prompt.toPlayerId);
      const needsCash = from.cash < prompt.amount;
      const canAutoPlan = Boolean(needsCash && shortfallPlan?.isSolvable && shortfallPlan.steps.length > 0);
      const planSummary = canAutoPlan
        ? shortfallPlan!.steps
            .map((s) => `${s.kind === 'mortgage' ? 'mortgage' : 'sell'} ${getSpace(s.spaceId).shortName}`)
            .join(', ')
        : '';
      return (
        <div className={needsCash ? 'mm-dock-prompt mm-dock-prompt-danger' : 'mm-dock-prompt'}>
          <div style={{ minWidth: 0, flex: '1 1 180px' }}>
            <div style={{ fontSize: 14, fontWeight: 800 }}>
              {from.token} {from.name} owes {to?.token} {to?.name ?? 'owner'} £{prompt.amount}
            </div>
            <div style={{ fontSize: 12, opacity: 0.82, fontVariantNumeric: 'tabular-nums' }}>
              Rent on {space.shortName} · Cash £{from.cash}
              {needsCash ? ` · Short £${prompt.amount - from.cash}` : ''}
            </div>
            {canAutoPlan && (
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#7a1c1c', marginTop: 3 }}>
                Cheapest: {planSummary} (+£{shortfallPlan!.totalRaised})
              </div>
            )}
          </div>
          {needsCash ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {canAutoPlan && (
                <button
                  type="button"
                  onClick={() => onApplyLiquidation(from.id, shortfallPlan!.steps)}
                  className="mm-dock-cta-crimson"
                >
                  <ShieldAlert size={15} />
                  Confirm &amp; Pay £{prompt.amount}
                </button>
              )}
              <button
                type="button"
                onClick={onOpenLiquidation}
                className={canAutoPlan ? 'mm-dock-cta-light' : 'mm-dock-cta-crimson'}
              >
                {canAutoPlan ? 'Custom…' : `Raise £${prompt.amount - from.cash}`}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onPayRent(from.id, prompt.toPlayerId, space.id, prompt.amount)}
              className="mm-dock-cta-emerald"
            >
              Pay £{prompt.amount}
            </button>
          )}
        </div>
      );
    }

    if (prompt.type === 'pay_tax') {
      const space = getSpace(prompt.spaceId);
      const payer = state.players.find((p) => p.id === prompt.playerId) ?? activePlayer;
      const needsCash = payer.cash < prompt.amount;
      const canAutoPlan = Boolean(needsCash && shortfallPlan?.isSolvable && shortfallPlan.steps.length > 0);
      const planSummary = canAutoPlan
        ? shortfallPlan!.steps
            .map((s) => `${s.kind === 'mortgage' ? 'mortgage' : 'sell'} ${getSpace(s.spaceId).shortName}`)
            .join(', ')
        : '';
      return (
        <div className={needsCash ? 'mm-dock-prompt mm-dock-prompt-danger' : 'mm-dock-prompt'}>
          <div style={{ minWidth: 0, flex: '1 1 180px' }}>
            <div style={{ fontSize: 14, fontWeight: 800 }}>
              {payer.token} {payer.name} — {space.name}
            </div>
            <div style={{ fontSize: 12, opacity: 0.82, fontVariantNumeric: 'tabular-nums' }}>
              Official UK flat tax £{prompt.amount} · Cash £{payer.cash}
              {needsCash ? ` · Short £${prompt.amount - payer.cash}` : ''}
            </div>
            {canAutoPlan && (
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#7a1c1c', marginTop: 3 }}>
                Cheapest: {planSummary} (+£{shortfallPlan!.totalRaised})
              </div>
            )}
          </div>
          {needsCash ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {canAutoPlan && (
                <button
                  type="button"
                  onClick={() => onApplyLiquidation(payer.id, shortfallPlan!.steps)}
                  className="mm-dock-cta-crimson"
                >
                  <ShieldAlert size={15} />
                  Confirm &amp; Pay £{prompt.amount}
                </button>
              )}
              <button
                type="button"
                onClick={onOpenLiquidation}
                className={canAutoPlan ? 'mm-dock-cta-light' : 'mm-dock-cta-crimson'}
              >
                {canAutoPlan ? 'Custom…' : `Raise £${prompt.amount - payer.cash}`}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onPayTax(payer.id, space.id, prompt.amount)}
              className="mm-dock-cta-emerald"
            >
              Pay £{prompt.amount}
            </button>
          )}
        </div>
      );
    }

    if (prompt.type === 'draw_card') {
      const deckLabel = prompt.deck === 'chance' ? 'Chance' : 'Community Chest';
      const drawer = state.players.find((p) => p.id === prompt.playerId) ?? activePlayer;
      return (
        <div className="mm-dock-prompt">
          <div style={{ minWidth: 0, flex: '1 1 160px' }}>
            <div style={{ fontSize: 14, fontWeight: 800 }}>
              {drawer.token} {drawer.name} drew {deckLabel}
            </div>
            <div style={{ fontSize: 12, opacity: 0.78 }}>
              Log the card so deck odds &amp; position stay exact
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={onOpenCardDrawer} className="mm-dock-cta-brass">
              <Layers size={15} />
              Log Card
            </button>
            <button
              type="button"
              onClick={() => onSkipCard(drawer.id, prompt.deck)}
              className="mm-dock-cta-light"
            >
              Skip
            </button>
          </div>
        </div>
      );
    }

    if (prompt.type === 'mortgaged_transfer_choice') {
      const recipient = state.players.find((p) => p.id === prompt.newOwnerId) ?? activePlayer;
      return (
        <div className="mm-dock-prompt">
          <div style={{ minWidth: 0, flex: '1 1 160px' }}>
            <div style={{ fontSize: 14, fontWeight: 800 }}>
              {recipient.token} {recipient.name}: {prompt.spaceIds.length} mortgaged deed
              {prompt.spaceIds.length > 1 ? 's' : ''}
            </div>
            <div style={{ fontSize: 12, opacity: 0.78 }}>
              UK rule: lift now (55% total) or keep mortgaged (10% now + 55% later)
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => onResolveMortgagedTransfer('unmortgage_now')}
              className="mm-dock-cta-emerald"
            >
              Unmortgage (55%)
            </button>
            <button
              type="button"
              onClick={() => onResolveMortgagedTransfer('keep_mortgaged')}
              className="mm-dock-cta-light"
            >
              Keep (10% fee)
            </button>
          </div>
        </div>
      );
    }

    if (prompt.type === 'liquidation_required') {
      const debtor = state.players.find((p) => p.id === prompt.playerId) ?? activePlayer;
      const canAutoPlan = Boolean(shortfallPlan?.isSolvable && shortfallPlan.steps.length > 0);
      const planSummary = canAutoPlan
        ? shortfallPlan!.steps
            .map((s) => `${s.kind === 'mortgage' ? 'mortgage' : 'sell'} ${getSpace(s.spaceId).shortName}`)
            .join(', ')
        : '';
      return (
        <div className="mm-dock-prompt mm-dock-prompt-danger">
          <div style={{ minWidth: 0, flex: '1 1 180px' }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: '#b92b27' }}>
              {debtor.token} {debtor.name} needs £{prompt.amountOwed}
            </div>
            <div style={{ fontSize: 12, opacity: 0.82 }}>{prompt.reason}</div>
            {canAutoPlan && (
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#7a1c1c', marginTop: 3 }}>
                Cheapest: {planSummary} (+£{shortfallPlan!.totalRaised})
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {canAutoPlan && (
              <button
                type="button"
                onClick={() => onApplyLiquidation(debtor.id, shortfallPlan!.steps)}
                className="mm-dock-cta-crimson"
              >
                <ShieldAlert size={15} />
                Confirm Plan
              </button>
            )}
            <button
              type="button"
              onClick={onOpenLiquidation}
              className={canAutoPlan ? 'mm-dock-cta-light' : 'mm-dock-cta-crimson'}
            >
              {canAutoPlan ? 'Custom…' : 'Optimal Plan'}
            </button>
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <section
      className="mm-turn-dock"
      aria-label="Turn controls"
      data-pocket={pocketMode ? '1' : '0'}
    >
      {/* Compact Header Row: Active Player + Primary Next Turn action only when no prompt blocks it */}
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
              boxShadow: '0 2px 6px rgba(0,0,0,0.22)',
            }}
          >
            {activePlayer.token}
          </span>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontWeight: 800,
                fontSize: 13.5,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {activePlayer.name}
              {activePlayer.id === viewerId ? ' (You)' : ''}{' '}
              <span className="mm-num" style={{ opacity: 0.65, fontWeight: 600 }}>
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
                2nd double! Next double → Jail
              </div>
            )}
          </div>
        </div>

        {/* Next Turn is always accessible; if a prompt is unresolved, ask for a 1-tap confirm */}
        <button
          type="button"
          onClick={() => {
            if (prompt && !confirmSkipNext) {
              setConfirmSkipNext(true);
              return;
            }
            setConfirmSkipNext(false);
            onNextTurn();
          }}
          className="mm-btn"
          style={{
            minHeight: 44,
            padding: '0 14px',
            borderRadius: 10,
            border: confirmSkipNext ? '1.5px solid #9f2b2b' : 'none',
            background: confirmSkipNext
              ? '#9f2b2b'
              : pocketMode
                ? '#c8a252'
                : '#123124',
            color: confirmSkipNext
              ? '#fffdf9'
              : pocketMode
                ? '#0d1a14'
                : '#f7f2e7',
            fontWeight: 800,
            fontSize: 13,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}
        >
          {confirmSkipNext ? 'Skip & Next?' : 'Next Turn'}
          <ChevronRight size={15} />
        </button>
      </div>

      {/* 1-Tap Turn Switcher (jump straight to whoever rolled — hidden during blocking prompts) */}
      {!prompt && onSelectTurnPlayer && activePlayers.length > 1 && (
        <div
          style={{
            display: 'flex',
            gap: 5,
            overflowX: 'auto',
            paddingBottom: 1,
          }}
          aria-label="Switch active turn player"
        >
          {activePlayers.map((p) => {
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
                  minHeight: 28,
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
                      : 'rgba(18,49,36,0.055)',
                  color: isAct ? (pocketMode ? '#0d1a14' : '#f7f2e7') : 'inherit',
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

      {/* PHASE A: Active Blocking Decision Prompt (hides dice pad & unrelated controls!) */}
      {renderPendingPrompt()}

      {/* PHASE B: Jail Decision (ONLY legal Jail actions shown) */}
      {!isBoardOnly && activePlayer.inJail && jailAdvice && (!prompt || prompt.type === 'jail_decision') && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            padding: 10,
            borderRadius: 11,
            background: pocketMode ? 'rgba(255,255,255,0.05)' : 'rgba(18,49,36,0.055)',
            border: '1px solid rgba(200,162,82,0.4)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 12,
              fontWeight: 700,
              gap: 6,
              flexWrap: 'wrap',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Landmark size={13} />
              In Jail — Turn {jailTurnNum}/3
            </span>
            <span
              className="mm-num"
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
              }}
            >
              Best: {jailAdvice.action === 'stay' ? 'Stay' : jailAdvice.action === 'pay' ? 'Pay £50' : 'GOOJF'}
            </span>
          </div>

          {!jailDoublesOpen ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={activePlayer.cash < JAIL_FINE}
                onClick={() => onJailPay(activePlayer.id)}
                className="mm-dock-cta-emerald"
                style={{
                  flex: '1 1 88px',
                  opacity: activePlayer.cash >= JAIL_FINE ? 1 : 0.45,
                  outline: jailAdvice.action === 'pay' ? '2px solid #c8a252' : 'none',
                }}
              >
                Pay £50
              </button>
              {activePlayer.goojfCards > 0 && (
                <button
                  type="button"
                  onClick={() => onJailUseGoojf(activePlayer.id)}
                  className="mm-dock-cta-brass"
                  style={{
                    flex: '1 1 92px',
                    outline: jailAdvice.action === 'use_goojf' ? '2px solid #e2c27a' : 'none',
                  }}
                >
                  GOOJF ({activePlayer.goojfCards})
                </button>
              )}
              <button
                type="button"
                onClick={() => setJailDoublesOpen(true)}
                style={{
                  flex: '1 1 96px',
                  minHeight: 42,
                  borderRadius: 9,
                  border: 'none',
                  background: '#1e4e82',
                  color: '#fffdf9',
                  fontWeight: 800,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Rolled Doubles
              </button>
              <button
                type="button"
                onClick={() => onJailRollFail(activePlayer.id)}
                className="mm-dock-cta-light"
                style={{
                  flex: '1 1 96px',
                  outline: jailAdvice.action === 'stay' ? '2px solid #c8a252' : 'none',
                }}
              >
                No Doubles
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, fontWeight: 700 }}>
                <span>Which double did {activePlayer.name} roll? (exits immediately)</span>
                <button
                  type="button"
                  onClick={() => setJailDoublesOpen(false)}
                  style={{ border: 'none', background: 'transparent', color: 'inherit', opacity: 0.7, fontWeight: 700, cursor: 'pointer' }}
                >
                  Cancel
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 5 }}>
                {DIE_FACES.map((face) => (
                  <button
                    key={face}
                    type="button"
                    onClick={() => {
                      onRollDice(activePlayer.id, face, face);
                      setJailDoublesOpen(false);
                    }}
                    className="mm-die-btn"
                  >
                    {face}+{face}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* PHASE C: Free Roll — sleek 2-tap Die 1 (1–6) → Die 2 (1–6) pad, auto-detects doubles! */}
      {canRollNow && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <Dices size={13} />
              {die1 === null ? (
                <span>
                  {isDoubleRoll ? 'Doubles — roll again! ' : ''}
                  Tap Die 1
                  <span style={{ opacity: 0.6, fontWeight: 600 }}> (keys 1–6)</span>
                </span>
              ) : (
                <span>
                  Die 1 = <strong>{die1}</strong> · Tap Die 2{' '}
                  <span style={{ opacity: 0.65, fontWeight: 600 }}>
                    (tap {die1} for double!)
                  </span>
                </span>
              )}
            </span>

            {die1 !== null ? (
              <button
                type="button"
                onClick={() => setDie1(null)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: '#9f2b2b',
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: 'pointer',
                  padding: '2px 6px',
                }}
              >
                Reset
              </button>
            ) : state.lastDice ? (
              <span className="mm-num" style={{ fontSize: 11, opacity: 0.68, fontWeight: 600 }}>
                Last: {state.lastDice.die1}+{state.lastDice.die2}={state.lastDice.total}
                {state.lastDice.isDouble ? ' (2×)' : ''}
              </span>
            ) : null}
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
              gap: 6,
            }}
          >
            {DIE_FACES.map((val) => {
              const wouldBeDouble = die1 !== null && val === die1;
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => handleDieTap(val)}
                  className={`mm-die-btn ${wouldBeDouble ? 'is-double' : ''}`}
                  aria-label={
                    die1 === null
                      ? `Die 1: ${val}`
                      : `Die 2: ${val}${wouldBeDouble ? ' (double)' : ''} — move ${die1 + val}`
                  }
                >
                  <span style={{ fontSize: 16, fontWeight: 900, lineHeight: 1 }}>{val}</span>
                  {die1 !== null && (
                    <span
                      className="mm-num"
                      style={{ fontSize: 10, fontWeight: 700, opacity: wouldBeDouble ? 0.95 : 0.65 }}
                    >
                      {wouldBeDouble ? '2×' : `=${die1 + val}`}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Outstanding debt alert if any player is below £0 */}
      {state.debts && Object.keys(state.debts).length > 0 && (
        <div className="mm-dock-debt-row">
          {Object.entries(state.debts).map(([pid, debt]) => {
            const p = state.players.find((pl) => pl.id === pid);
            if (!p) return null;
            const creditorName =
              debt.creditorId === 'bank'
                ? 'Bank'
                : state.players.find((pl) => pl.id === debt.creditorId)?.name ?? 'creditor';
            return (
              <button
                key={pid}
                type="button"
                className="mm-dock-debt-pill"
                onClick={() => onOpenActionSheet('mortgage', pid)}
              >
                <ShieldAlert size={14} />
                <span>
                  {p.token} {p.name} short £{Math.abs(p.cash)} ({creditorName}) — Raise cash
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Persistent Out-of-Turn Action Bar */}
      <div className="mm-action-bar" role="toolbar" aria-label="Quick player actions">
        <button
          type="button"
          className="mm-action-bar-btn"
          onClick={() => onOpenActionSheet('trade', activePlayer.id)}
        >
          <ArrowLeftRight size={16} />
          <span>Trade</span>
        </button>
        <button
          type="button"
          className="mm-action-bar-btn"
          onClick={() => onOpenActionSheet('build', activePlayer.id)}
        >
          <Hammer size={16} />
          <span>Build</span>
        </button>
        <button
          type="button"
          className="mm-action-bar-btn"
          onClick={() => onOpenActionSheet('mortgage', activePlayer.id)}
        >
          <Landmark size={16} />
          <span>Mortgage</span>
        </button>
        <button
          type="button"
          className="mm-action-bar-btn"
          onClick={() => onOpenActionSheet('cash', activePlayer.id)}
        >
          <Banknote size={16} />
          <span>Cash</span>
        </button>
        <button
          type="button"
          className="mm-action-bar-btn"
          disabled={!canUndo}
          onClick={onUndo}
          style={{ opacity: canUndo ? 1 : 0.38 }}
        >
          <Undo2 size={16} />
          <span>Undo</span>
        </button>
      </div>

      {/* Compact Utility Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 5,
          paddingTop: 5,
          borderTop: pocketMode ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(18,49,36,0.08)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            aria-label="Redo"
            title="Redo"
            className="mm-dock-mini-btn"
            style={{ opacity: canRedo ? 1 : 0.35 }}
          >
            <Redo2 size={14} />
          </button>
          <button
            type="button"
            onClick={onOpenCardDrawer}
            className="mm-dock-mini-btn"
            title="Open Chance / Community Chest drawer"
          >
            <Layers size={12} />
            <span>Cards</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            onClick={cycleMode}
            title="Cycle tracking mode"
            className="mm-dock-mini-pill"
          >
            {modeShort}
          </button>
          <button
            type="button"
            onClick={() =>
              onChangePlayStyle(state.playStyle === 'winmax' ? 'friendly' : 'winmax')
            }
            className="mm-dock-mini-pill"
            style={{
              background: state.playStyle === 'winmax' ? '#123124' : 'rgba(159,43,43,0.12)',
              color: state.playStyle === 'winmax' ? '#e2c27a' : pocketMode ? '#f0c4c4' : '#7a1c1c',
            }}
          >
            <Sparkles size={11} />
            {state.playStyle === 'winmax' ? 'Win-Max' : 'Friendly'}
          </button>
          <button
            type="button"
            onClick={onTogglePocketMode}
            aria-label={pocketMode ? 'Exit Pocket Mode' : 'Enter Pocket Mode'}
            className="mm-dock-mini-btn"
          >
            {pocketMode ? <Sun size={13} /> : <Moon size={13} />}
          </button>
        </div>
      </div>
    </section>
  );
}
