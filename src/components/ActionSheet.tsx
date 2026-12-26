import { useMemo, useState } from 'react';
import { ArrowLeftRight, Banknote, Hammer, Landmark, Minus, Plus, X } from 'lucide-react';
import {
  COLOUR_GROUPS,
  GROUP_COLOURS,
  GROUP_LABELS,
  GROUP_SPACES,
  getSpace,
  isColourGroup,
} from '../data/ukBoard.ts';
import { computeBuildRecommendations } from '../engine/housing.ts';
import { computeLiquidationPlan } from '../engine/liquidation.ts';
import {
  bankSupply,
  canBuildHouse,
  canMortgage,
  canSellHouse,
  canUnmortgage,
  ownsFullGroup,
} from '../engine/rules.ts';
import type {
  GameState,
  LiquidationStep,
  MarkovResult,
  PropertyGroup,
  TradeProposal,
} from '../types/game.ts';
import { TradeLab } from './TradeLab.tsx';

export type ActionMode = 'trade' | 'build' | 'mortgage' | 'cash';

export interface ActionSheetProps {
  state: GameState;
  markov: MarkovResult;
  viewerId: string;
  mode: ActionMode;
  playerId: string;
  tradeProposal?: TradeProposal;
  onChangeMode: (mode: ActionMode) => void;
  onChangePlayer: (playerId: string) => void;
  onBuildHouse: (playerId: string, spaceId: number) => void;
  onSellHouse: (playerId: string, spaceId: number) => void;
  onMortgage: (playerId: string, spaceId: number) => void;
  onUnmortgage: (playerId: string, spaceId: number) => void;
  onApplyLiquidation: (playerId: string, steps: LiquidationStep[]) => void;
  onTransferCash: (fromId: string | 'bank', toId: string | 'bank', amount: number, reason: string) => void;
  onAdjustCash: (playerId: string, delta: number, reason: string) => void;
  onExecuteTrade: (proposal: TradeProposal, fairGapTo: number) => void;
  onRejectTrade: (fromPlayerId: string, toPlayerId: string, fairGapTo: number, reason: string) => void;
  onDismissSuggestion?: (key: string) => void;
  onClose: () => void;
}

const MODES: Array<{ id: ActionMode; label: string; Icon: typeof Hammer }> = [
  { id: 'trade', label: 'Trade', Icon: ArrowLeftRight },
  { id: 'build', label: 'Build', Icon: Hammer },
  { id: 'mortgage', label: 'Raise / Mortgage', Icon: Landmark },
  { id: 'cash', label: 'Cash', Icon: Banknote },
];

const AMOUNT_PRESETS = [10, 20, 50, 100, 150, 200, 500];
const REASONS = ['Rent', 'Passed GO', 'Card', 'Tax / fine', 'Side deal', 'Correction'];

function levelLabel(houses: number): string {
  if (houses === 5) return '🏨 Hotel';
  if (houses === 0) return 'No houses';
  return `${'🏠'.repeat(houses)}`;
}

export function ActionSheet(props: ActionSheetProps) {
  const { state, mode, playerId, onChangeMode, onChangePlayer, onClose } = props;
  const activePlayers = state.players.filter((p) => !p.bankrupt);
  const player = activePlayers.find((p) => p.id === playerId) ?? activePlayers[0];

  return (
    <div
      className="mm-modal-backdrop mm-action-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mm-sheet mm-action-sheet" role="dialog" aria-label="Log a player action">
        <div className="mm-sheet-handle" />
        <div className="mm-action-head">
          <div className="mm-action-modes" role="tablist">
            {MODES.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mode === id}
                className={`mm-action-mode ${mode === id ? 'is-active' : ''}`}
                onClick={() => onChangeMode(id)}
              >
                <Icon size={18} />
                <span>{label}</span>
              </button>
            ))}
          </div>
          <button type="button" className="mm-action-close" aria-label="Close" onClick={onClose}>
            <X size={22} />
          </button>
        </div>

        {mode !== 'trade' && mode !== 'cash' && player && (
          <div className="mm-action-players" aria-label="Which player">
            {activePlayers.map((p) => {
              const debt = state.debts?.[p.id];
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`mm-action-player ${p.id === player.id ? 'is-active' : ''}`}
                  style={{ ['--pc' as string]: p.colour }}
                  onClick={() => onChangePlayer(p.id)}
                >
                  <span className="mm-action-player-token">{p.token}</span>
                  <span className="mm-action-player-name">{p.name}</span>
                  <span className={`mm-action-player-cash ${p.cash < 0 ? 'is-neg' : ''}`}>
                    £{p.cash}
                    {debt ? ' ⚠' : ''}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="mm-sheet-body mm-action-body">
          {mode === 'trade' && (
            <TradeLab
              state={state}
              markov={props.markov}
              viewerId={props.viewerId}
              initialProposal={props.tradeProposal}
              initialFromId={playerId}
              onExecuteTrade={(p, gap) => {
                props.onExecuteTrade(p, gap);
                onClose();
              }}
              onRejectTrade={(f, t, gap, reason) => {
                props.onRejectTrade(f, t, gap, reason);
                onClose();
              }}
              onDismissSuggestion={props.onDismissSuggestion}
            />
          )}
          {mode === 'build' && player && <BuildPanel {...props} playerId={player.id} />}
          {mode === 'mortgage' && player && <MortgagePanel {...props} playerId={player.id} />}
          {mode === 'cash' && <CashPanel {...props} />}
        </div>
      </div>
    </div>
  );
}

// ─── Build ────────────────────────────────────────────────────────────────────

function BuildPanel({ state, markov, playerId, onBuildHouse, onSellHouse, onChangeMode }: ActionSheetProps) {
  const player = state.players.find((p) => p.id === playerId)!;
  const supply = bankSupply(state);
  const sets = COLOUR_GROUPS.filter((g) => ownsFullGroup(state, playerId, g));
  const topRec = useMemo(
    () =>
      computeBuildRecommendations(state, playerId, markov).find(
        (r) => r.priority !== 'avoid' && r.priority !== 'low',
      ),
    [state, playerId, markov],
  );

  const buildRow = (group: PropertyGroup) => {
    // Even-building: always add to the lowest tile first; engine rejects anything illegal
    const ids = [...GROUP_SPACES[group]].sort(
      (a, b) => (state.ownership[a]?.houses ?? 0) - (state.ownership[b]?.houses ?? 0),
    );
    for (const id of ids) onBuildHouse(playerId, id);
  };

  return (
    <div className="mm-action-stack">
      <div className="mm-action-summary">
        <span>
          Cash <strong className={player.cash < 0 ? 'mm-neg' : ''}>£{player.cash}</strong>
        </span>
        <span>
          Bank: <strong>{supply.housesLeft}</strong>/32 houses · <strong>{supply.hotelsLeft}</strong>/12 hotels
        </span>
      </div>

      {topRec && (
        <div className="mm-action-hint">
          <span>
            💡 Suggested: {getSpace(topRec.spaceId).shortName} → {topRec.toHouses === 5 ? 'hotel' : `${topRec.toHouses} houses`}{' '}
            (£{topRec.cost}, ~{topRec.paybackTurns.toFixed(0)} turn payback)
          </span>
          <button type="button" className="mm-big-btn mm-big-btn-emerald" onClick={() => onBuildHouse(playerId, topRec.spaceId)}>
            Build it
          </button>
        </div>
      )}

      {sets.length === 0 && (
        <div className="mm-action-empty">
          {player.name} has no complete colour set yet.
          <button type="button" className="mm-big-btn mm-big-btn-light" onClick={() => onChangeMode('trade')}>
            Find a trade
          </button>
        </div>
      )}

      {sets.map((group) => {
        const ids = GROUP_SPACES[group];
        const houseCost = getSpace(ids[0]).houseCost ?? 0;
        const anyBuildable = ids.some((id) => canBuildHouse(state, playerId, id).allowed);
        return (
          <div key={group} className="mm-set-card" style={{ ['--gc' as string]: GROUP_COLOURS[group] }}>
            <div className="mm-set-head">
              <span className="mm-set-swatch" />
              <span className="mm-set-name">{GROUP_LABELS[group]}</span>
              <span className="mm-set-cost">£{houseCost}/house</span>
              <button
                type="button"
                className="mm-big-btn mm-big-btn-emerald mm-set-row-btn"
                disabled={!anyBuildable}
                onClick={() => buildRow(group)}
              >
                +1 on set
              </button>
            </div>
            {ids.map((id) => {
              const space = getSpace(id);
              const houses = state.ownership[id]?.houses ?? 0;
              const build = canBuildHouse(state, playerId, id);
              const sell = canSellHouse(state, playerId, id, 1);
              return (
                <div key={id} className="mm-tile-row">
                  <div className="mm-tile-info">
                    <span className="mm-tile-name">{space.shortName}</span>
                    <span className="mm-tile-level">{levelLabel(houses)}</span>
                  </div>
                  <button
                    type="button"
                    className="mm-step-btn"
                    disabled={!sell.allowed}
                    title={sell.allowed ? `Sell for £${sell.refund}` : sell.reason}
                    aria-label={`Sell house on ${space.shortName}`}
                    onClick={() => onSellHouse(playerId, id)}
                  >
                    <Minus size={20} />
                  </button>
                  <button
                    type="button"
                    className="mm-step-btn mm-step-btn-plus"
                    disabled={!build.allowed}
                    title={build.allowed ? `Build for £${build.cost}` : build.reason}
                    aria-label={`Build on ${space.shortName}`}
                    onClick={() => onBuildHouse(playerId, id)}
                  >
                    <Plus size={20} />
                  </button>
                </div>
              );
            })}
            {!anyBuildable && (
              <div className="mm-set-reason">{canBuildHouse(state, playerId, ids[0]).reason}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── Mortgage / Raise cash ─────────────────────────────────────────────────────

function MortgagePanel({
  state,
  markov,
  playerId,
  onMortgage,
  onUnmortgage,
  onSellHouse,
  onApplyLiquidation,
}: ActionSheetProps) {
  const player = state.players.find((p) => p.id === playerId)!;
  const prompt = state.pendingPrompt;
  const owedNow =
    prompt?.type === 'pay_rent' && prompt.fromPlayerId === playerId
      ? prompt.amount
      : prompt?.type === 'pay_tax' && prompt.playerId === playerId
        ? prompt.amount
        : 0;
  const target = Math.max(0, owedNow);
  const shortfall = Math.max(0, target - player.cash);
  const plan = useMemo(
    () => (shortfall > 0 ? computeLiquidationPlan(state, playerId, target, markov) : null),
    [state, playerId, target, shortfall, markov],
  );

  const owned = Object.entries(state.ownership)
    .filter(([, o]) => o.ownerId === playerId)
    .map(([id]) => Number(id))
    .sort((a, b) => a - b);

  return (
    <div className="mm-action-stack">
      <div className="mm-action-summary">
        <span>
          Cash <strong className={player.cash < 0 ? 'mm-neg' : ''}>£{player.cash}</strong>
        </span>
        {shortfall > 0 && <span className="mm-neg">Short £{shortfall}</span>}
      </div>

      {plan && plan.steps.length > 0 && (
        <div className="mm-action-hint mm-action-hint-danger">
          <span>
            Cheapest way to raise £{shortfall}:{' '}
            {plan.steps
              .map((s) => `${s.kind === 'mortgage' ? 'mortgage' : 'sell house on'} ${getSpace(s.spaceId).shortName}`)
              .join(', ')}{' '}
            (+£{plan.totalRaised})
          </span>
          <button
            type="button"
            className="mm-big-btn mm-big-btn-crimson"
            onClick={() => onApplyLiquidation(playerId, plan.steps)}
          >
            {owedNow > 0 ? `Do it & pay £${owedNow}` : 'Do it'}
          </button>
        </div>
      )}

      {owned.length === 0 && <div className="mm-action-empty">{player.name} owns no property.</div>}

      {owned.map((id) => {
        const space = getSpace(id);
        const own = state.ownership[id];
        const colour = space.group ? GROUP_COLOURS[space.group] : '#888';
        const hasBuildingsInSet =
          space.group && isColourGroup(space.group)
            ? GROUP_SPACES[space.group].some((sid) => (state.ownership[sid]?.houses ?? 0) > 0)
            : false;
        let action: { label: string; tone: string; disabled: boolean; run: () => void; title?: string };
        if (own.mortgaged) {
          const c = canUnmortgage(state, playerId, id);
          action = {
            label: `Unmortgage −£${c.cost}`,
            tone: 'mm-big-btn-light',
            disabled: !c.allowed,
            title: c.reason,
            run: () => onUnmortgage(playerId, id),
          };
        } else if (hasBuildingsInSet && own.houses > 0) {
          const s = canSellHouse(state, playerId, id, 1);
          action = {
            label: `Sell ${own.houses === 5 ? 'hotel' : 'house'} +£${s.refund}`,
            tone: 'mm-big-btn-brass',
            disabled: !s.allowed,
            title: s.reason,
            run: () => onSellHouse(playerId, id),
          };
        } else {
          const m = canMortgage(state, playerId, id);
          action = {
            label: `Mortgage +£${m.value}`,
            tone: 'mm-big-btn-emerald',
            disabled: !m.allowed,
            title: m.reason,
            run: () => onMortgage(playerId, id),
          };
        }
        return (
          <div key={id} className={`mm-tile-row ${own.mortgaged ? 'is-mortgaged' : ''}`}>
            <span className="mm-tile-swatch" style={{ background: colour }} />
            <div className="mm-tile-info">
              <span className="mm-tile-name">{space.shortName}</span>
              <span className="mm-tile-level">
                {own.mortgaged ? 'Mortgaged' : own.houses > 0 ? levelLabel(own.houses) : 'Unmortgaged'}
              </span>
            </div>
            <button
              type="button"
              className={`mm-big-btn ${action.tone}`}
              disabled={action.disabled}
              title={action.disabled ? action.title : undefined}
              onClick={action.run}
            >
              {action.label}
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ─── Cash ─────────────────────────────────────────────────────────────────────

function CashPanel({ state, playerId, onTransferCash, onAdjustCash, onClose }: ActionSheetProps) {
  const active = state.players.filter((p) => !p.bankrupt);
  const [fromId, setFromId] = useState<string | 'bank'>(playerId || active[0]?.id || 'bank');
  const [toId, setToId] = useState<string | 'bank'>('bank');
  const [amount, setAmount] = useState(50);
  const [reason, setReason] = useState('Rent');
  const [correctId, setCorrectId] = useState<string>(playerId || active[0]?.id || '');
  const [correctValue, setCorrectValue] = useState<string>('');

  const parties: Array<{ id: string | 'bank'; label: string; token: string }> = [
    ...active.map((p) => ({ id: p.id, label: p.name, token: p.token })),
    { id: 'bank', label: 'Bank', token: '🏦' },
  ];
  const nameOf = (id: string | 'bank') => parties.find((p) => p.id === id)?.label ?? 'Bank';
  const correctPlayer = active.find((p) => p.id === correctId);

  const partyRow = (value: string | 'bank', set: (v: string | 'bank') => void, exclude: string | 'bank') => (
    <div className="mm-chip-row">
      {parties.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`mm-chip ${value === p.id ? 'is-active' : ''}`}
          disabled={p.id === exclude}
          onClick={() => set(p.id)}
        >
          {p.token} {p.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="mm-action-stack">
      <div className="mm-field-label">Who pays</div>
      {partyRow(fromId, setFromId, toId)}
      <div className="mm-field-label">Who receives</div>
      {partyRow(toId, setToId, fromId)}

      <div className="mm-field-label">Amount</div>
      <div className="mm-amount-row">
        <button type="button" className="mm-step-btn" onClick={() => setAmount((a) => Math.max(0, a - 10))}>
          <Minus size={20} />
        </button>
        <span className="mm-amount-display">£{amount}</span>
        <button type="button" className="mm-step-btn mm-step-btn-plus" onClick={() => setAmount((a) => a + 10)}>
          <Plus size={20} />
        </button>
      </div>
      <div className="mm-chip-row">
        {AMOUNT_PRESETS.map((v) => (
          <button key={v} type="button" className={`mm-chip ${amount === v ? 'is-active' : ''}`} onClick={() => setAmount(v)}>
            £{v}
          </button>
        ))}
      </div>

      <div className="mm-field-label">Reason</div>
      <div className="mm-chip-row">
        {REASONS.filter((r) => r !== 'Correction').map((r) => (
          <button key={r} type="button" className={`mm-chip ${reason === r ? 'is-active' : ''}`} onClick={() => setReason(r)}>
            {r}
          </button>
        ))}
      </div>

      <button
        type="button"
        className="mm-big-btn mm-big-btn-emerald mm-big-btn-wide"
        disabled={amount <= 0 || fromId === toId}
        onClick={() => {
          onTransferCash(fromId, toId, amount, reason);
          onClose();
        }}
      >
        Log £{amount}: {nameOf(fromId)} → {nameOf(toId)}
      </button>

      <div className="mm-divider" />
      <div className="mm-field-label">Cash looks wrong? Set exact balance</div>
      <div className="mm-chip-row">
        {active.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`mm-chip ${correctId === p.id ? 'is-active' : ''}`}
            onClick={() => {
              setCorrectId(p.id);
              setCorrectValue('');
            }}
          >
            {p.token} {p.name} · £{p.cash}
          </button>
        ))}
      </div>
      <div className="mm-amount-row">
        <input
          className="mm-input mm-cash-input"
          inputMode="numeric"
          placeholder={correctPlayer ? `£${correctPlayer.cash}` : '£'}
          value={correctValue}
          onChange={(e) => setCorrectValue(e.target.value.replace(/[^0-9-]/g, ''))}
        />
        <button
          type="button"
          className="mm-big-btn mm-big-btn-brass"
          disabled={!correctPlayer || correctValue === '' || Number.isNaN(Number(correctValue))}
          onClick={() => {
            if (!correctPlayer) return;
            const delta = Number(correctValue) - correctPlayer.cash;
            if (delta !== 0) onAdjustCash(correctPlayer.id, delta, 'Manual correction');
            setCorrectValue('');
          }}
        >
          Set balance
        </button>
      </div>
    </div>
  );
}
