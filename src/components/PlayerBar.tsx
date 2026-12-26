import { useState } from 'react';
import { HelpCircle, MapPin, Minus, Plus, X } from 'lucide-react';
import { ARCHETYPES } from '../data/archetypes.ts';
import { getSpace } from '../data/ukBoard.ts';
import type { GameState, PlayerWinStats } from '../types/game.ts';

export interface PlayerBarProps {
  state: GameState;
  winStats: PlayerWinStats[];
  viewerId: string;
  teleportPlayerId: string | null;
  onStartTeleport: (playerId: string | null) => void;
  onMarkUnknown: (playerId: string) => void;
  onAdjustCash: (playerId: string, delta: number, reason: string) => void;
  onSelectPlayer: (playerId: string) => void;
}

const CASH_STEPS = [10, 50, 100, 500] as const;

function formatGBP(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = abs.toLocaleString('en-GB');
  return amount < 0 ? `-£${formatted}` : `£${formatted}`;
}

export function PlayerBar({
  state,
  winStats,
  viewerId,
  teleportPlayerId,
  onStartTeleport,
  onMarkUnknown,
  onAdjustCash,
  onSelectPlayer,
}: PlayerBarProps) {
  const [cashOpenId, setCashOpenId] = useState<string | null>(null);

  const activePlayer = state.players[state.currentPlayerIndex];

  return (
    <section className="mm-player-list" aria-label="Players">
      {state.players.map((player) => {
        const isActiveTurn = !player.bankrupt && activePlayer?.id === player.id;
        const isViewer = player.id === viewerId;
        const isTeleporting = teleportPlayerId === player.id;
        const isCashOpen = cashOpenId === player.id;
        const archetype = ARCHETYPES[player.archetype];
        const stat = winStats.find((s) => s.playerId === player.id);

        const posLabel = player.bankrupt
          ? 'Bankrupt'
          : !player.positionKnown || player.position === null
            ? '? Unknown'
            : player.inJail
              ? 'In Jail'
              : getSpace(player.position).shortName;

        const jailTurnDisplay = Math.min(3, player.inJailTurns + 1);

        const cardClasses = [
          'mm-player-card',
          isActiveTurn ? 'mm-player-card-active' : '',
          isTeleporting ? 'mm-player-card-teleport' : '',
          player.bankrupt ? 'mm-player-card-bankrupt' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const cashChipClasses = [
          'mm-cash-chip',
          'mm-num',
          isCashOpen ? 'mm-cash-chip-open' : '',
          player.cash < 0
            ? 'mm-cash-chip-neg'
            : player.cash < 150
              ? 'mm-cash-chip-low'
              : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <div key={player.id} className={cardClasses}>
            <div className="mm-player-main">
              <button
                type="button"
                className="mm-player-id-btn"
                onClick={() => onSelectPlayer(player.id)}
                aria-label={`Inspect ${player.name}`}
              >
                <span
                  className="mm-player-token"
                  style={{ background: player.colour }}
                  aria-hidden="true"
                >
                  {player.token}
                </span>

                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="mm-row" style={{ gap: 5, minWidth: 0 }}>
                    <span className="mm-player-name">{player.name}</span>
                    {isViewer && <span className="mm-pill mm-pill-brass" style={{ padding: '1px 6px', fontSize: 10 }}>You</span>}
                    {isActiveTurn && (
                      <span className="mm-pill mm-pill-emerald" style={{ padding: '1px 6px', fontSize: 10 }}>
                        Turn
                      </span>
                    )}
                  </div>
                  <div className="mm-row" style={{ gap: 5, fontSize: 11, color: 'var(--ink-muted)', marginTop: 1 }}>
                    <span title={archetype.label}>
                      {archetype.emoji} {archetype.shortLabel}
                    </span>
                    {stat && !player.bankrupt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="mm-num" style={{ fontWeight: 700 }}>
                          {(stat.winProbability * 100).toFixed(1)}%
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </button>

              <button
                type="button"
                className={cashChipClasses}
                disabled={player.bankrupt}
                onClick={() => setCashOpenId((curr) => (curr === player.id ? null : player.id))}
                aria-expanded={isCashOpen}
                aria-label={`${player.name} cash ${formatGBP(player.cash)}. Tap to adjust.`}
                title="Tap to adjust cash"
              >
                <span>{formatGBP(player.cash)}</span>
              </button>
            </div>

            {!player.bankrupt && (
              <div className="mm-player-meta">
                <div className="mm-row-wrap" style={{ gap: 5 }}>
                  <span
                    className={`mm-pill ${
                      !player.positionKnown || player.position === null
                        ? 'mm-pill-amber'
                        : 'mm-pill-neutral'
                    }`}
                    style={{ fontSize: 11 }}
                  >
                    <MapPin size={11} aria-hidden="true" />
                    <span>{posLabel}</span>
                  </span>

                  {state.debts?.[player.id] && (
                    <span className="mm-pill mm-pill-crimson mm-num" title={state.debts[player.id].reason}>
                      Owes £{Math.abs(player.cash)}
                    </span>
                  )}

                  {player.inJail && (
                    <span className="mm-pill mm-pill-crimson mm-num" title="Jail turn">
                      J{jailTurnDisplay}
                    </span>
                  )}

                  {player.goojfCards > 0 && (
                    <span className="mm-pill mm-pill-navy mm-num" title="Get Out of Jail Free card">
                      GOOJF{player.goojfCards > 1 ? ` ×${player.goojfCards}` : ''}
                    </span>
                  )}
                </div>

                <div className="mm-row" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className={`mm-btn mm-btn-xs ${isTeleporting ? 'mm-btn-brass' : ''}`}
                    style={{ minHeight: 30 }}
                    onClick={() => onStartTeleport(isTeleporting ? null : player.id)}
                    aria-pressed={isTeleporting}
                    title={`Move ${player.name} on the board`}
                  >
                    <MapPin size={12} aria-hidden="true" />
                    <span>{isTeleporting ? 'Cancel' : 'Move'}</span>
                  </button>
                  {(() => {
                    const isUnknown = !player.positionKnown || player.position === null;
                    return (
                      <button
                        type="button"
                        className={`mm-btn mm-btn-xs ${isUnknown ? 'mm-btn-brass' : ''}`}
                        style={{ minHeight: 30, padding: '0 7px' }}
                        onClick={() => (isUnknown ? onStartTeleport(player.id) : onMarkUnknown(player.id))}
                        aria-pressed={isUnknown}
                        title={
                          isUnknown
                            ? `Set known square for ${player.name}`
                            : `Mark ${player.name}'s position as unknown`
                        }
                        aria-label={
                          isUnknown
                            ? `Set known square for ${player.name}`
                            : `Mark ${player.name} position unknown`
                        }
                      >
                        <HelpCircle size={12} aria-hidden="true" />
                      </button>
                    );
                  })()}
                </div>
              </div>
            )}

            {isCashOpen && !player.bankrupt && (
              <div className="mm-stepper-panel" role="group" aria-label={`Adjust ${player.name} cash`}>
                <div className="mm-between">
                  <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-muted)' }}>
                    Cash drift correction
                  </span>
                  <button
                    type="button"
                    className="mm-btn mm-btn-ghost mm-btn-xs"
                    style={{ minHeight: 24, padding: '0 5px' }}
                    onClick={() => setCashOpenId(null)}
                    aria-label="Close cash adjuster"
                  >
                    <X size={13} />
                  </button>
                </div>

                <div className="mm-stepper-grid">
                  {CASH_STEPS.map((step) => (
                    <button
                      key={`sub-${step}`}
                      type="button"
                      className="mm-stepper-btn mm-stepper-btn-neg mm-num"
                      onClick={() => onAdjustCash(player.id, -step, 'Manual cash correction')}
                    >
                      <Minus size={10} style={{ verticalAlign: -1 }} aria-hidden="true" />£{step}
                    </button>
                  ))}
                  {CASH_STEPS.map((step) => (
                    <button
                      key={`add-${step}`}
                      type="button"
                      className="mm-stepper-btn mm-stepper-btn-pos mm-num"
                      onClick={() => onAdjustCash(player.id, step, 'Manual cash correction')}
                    >
                      <Plus size={10} style={{ verticalAlign: -1 }} aria-hidden="true" />£{step}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
