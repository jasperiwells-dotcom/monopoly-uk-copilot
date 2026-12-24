import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, Skull, X } from 'lucide-react';
import { GROUP_LABELS, getSpace, mortgageTransferFee, unmortgageCost } from '../data/ukBoard.ts';
import { computeLiquidationPlan } from '../engine/liquidation.ts';
import {
  bankSupply,
  canMortgage,
  canSellHouse,
  getMaxSellableFromHotel,
  mortgageValue,
} from '../engine/rules.ts';
import type { GameState, LiquidationStep, MarkovResult } from '../types/game.ts';

export interface LiquidationModalProps {
  state: GameState;
  markov: MarkovResult;
  playerId: string;
  amountOwed: number;
  creditorId: string | 'bank';
  reason: string;
  onApplyLiquidation: (playerId: string, steps: LiquidationStep[]) => void;
  onDeclareBankruptcy: (
    playerId: string,
    creditorId: string | 'bank',
    mortgagedChoices?: Record<number, 'unmortgage_now' | 'keep_mortgaged'>,
  ) => void;
  onClose: () => void;
}

export function LiquidationModal({
  state,
  markov,
  playerId,
  amountOwed,
  creditorId,
  reason,
  onApplyLiquidation,
  onDeclareBankruptcy,
  onClose,
}: LiquidationModalProps) {
  const player = state.players.find((p) => p.id === playerId) ?? state.players[0];
  const creditor =
    creditorId === 'bank' ? null : state.players.find((p) => p.id === creditorId) ?? null;

  const targetTotal = Math.max(0, amountOwed);
  const plan = useMemo(
    () => computeLiquidationPlan(state, playerId, targetTotal, markov),
    [state, playerId, targetTotal, markov],
  );
  const supply = bankSupply(state);

  const [useManual, setUseManual] = useState(false);
  const [selectedStepKeys, setSelectedStepKeys] = useState<Set<string>>(() => new Set());
  const [bankruptcyMode, setBankruptcyMode] = useState(false);
  const [mortgagedChoices, setMortgagedChoices] = useState<
    Record<number, 'unmortgage_now' | 'keep_mortgaged'>
  >({});

  // Gather candidate manual liquidation actions currently legal on board
  const manualCandidates = useMemo(() => {
    const items: Array<{ key: string; step: LiquidationStep; warning?: string }> = [];
    for (const [idStr, own] of Object.entries(state.ownership)) {
      if (own.ownerId !== playerId) continue;
      const spaceId = Number(idStr);
      const space = getSpace(spaceId);
      if (own.houses > 0) {
        const hotelInfo = getMaxSellableFromHotel(state, spaceId);
        const sellCount =
          own.houses === 5 && !hotelInfo.canDowngradeTo4
            ? Math.max(1, 5 - hotelInfo.maxHousesRestored)
            : 1;
        const check = canSellHouse(state, playerId, spaceId, sellCount);
        if (check.allowed) {
          items.push({
            key: `sell_${spaceId}`,
            step: {
              kind: 'sell_house',
              spaceId,
              levelsToSell: sellCount,
              cashRaised: check.refund,
              evLoss: Math.round(check.refund * 0.45),
              note:
                own.houses === 5 && !hotelInfo.canDowngradeTo4
                  ? `Hotel downgrade lock: drops ${sellCount} levels (bank has ${supply.housesLeft} houses)`
                  : `Sell ${sellCount} level on ${space.shortName}`,
            },
            warning: own.houses === 5 && !hotelInfo.canDowngradeTo4 ? hotelInfo.reason : undefined,
          });
        }
      } else if (!own.mortgaged) {
        const check = canMortgage(state, playerId, spaceId);
        if (check.allowed) {
          items.push({
            key: `mort_${spaceId}`,
            step: {
              kind: 'mortgage',
              spaceId,
              cashRaised: mortgageValue(space),
              evLoss: Math.round(mortgageValue(space) * 0.15),
              note: `Mortgage ${space.shortName} (+£${mortgageValue(space)})`,
            },
          });
        }
      }
    }
    return items;
  }, [state, playerId, supply.housesLeft]);

  const mortgagedOwned = useMemo(
    () =>
      Object.entries(state.ownership)
        .filter(([, own]) => own.ownerId === playerId && own.mortgaged)
        .map(([idStr]) => Number(idStr)),
    [state.ownership, playerId],
  );

  const toggleCandidate = (key: string) => {
    setSelectedStepKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const activeSteps = useManual
    ? manualCandidates.filter((c) => selectedStepKeys.has(c.key)).map((c) => c.step)
    : plan.steps;

  const activeRaised = activeSteps.reduce((sum, s) => sum + s.cashRaised, 0);
  const surplus = activeRaised - plan.shortfall;
  const hotelLockActive = supply.hotelsInUse > 0 && supply.housesLeft < 4;

  return (
    <div
      className="mm-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 18, 13, 0.76)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: 90,
        padding: 10,
      }}
    >
      <div
        className="mm-sheet"
        style={{
          width: '100%',
          maxWidth: 540,
          maxHeight: '88dvh',
          overflowY: 'auto',
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 20,
          border: '1.5px solid #9f2b2b',
          padding: 16,
          boxShadow: '0 22px 58px rgba(0,0,0,0.48)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <h2
              style={{
                fontFamily: "'Fraunces', Georgia, serif",
                fontSize: 20,
                margin: 0,
                color: '#7a1c1c',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <ShieldAlert size={19} />
              Cash Shortfall Resolver
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, opacity: 0.78 }}>
              {player?.token} {player?.name} · {reason}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close liquidation modal"
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              border: '1px solid rgba(18,49,36,0.18)',
              background: '#fffdf9',
              color: '#14261c',
              cursor: 'pointer',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: 6,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {[
            { label: 'Target', value: `£${targetTotal}`, bg: '#fffdf9', fg: '#14261c' },
            { label: 'Cash Now', value: `£${plan.currentCash}`, bg: '#fffdf9', fg: plan.currentCash < 0 ? '#9f2b2b' : '#14261c' },
            { label: 'Shortfall', value: `£${plan.shortfall}`, bg: 'rgba(159,43,43,0.12)', fg: '#7a1c1c' },
            {
              label: surplus >= 0 ? 'Surplus' : 'Remaining',
              value: `${surplus >= 0 ? '+' : '-'}£${Math.abs(surplus)}`,
              bg: surplus >= 0 ? 'rgba(22,91,61,0.14)' : 'rgba(159,43,43,0.12)',
              fg: surplus >= 0 ? '#165b3d' : '#7a1c1c',
            },
          ].map((k) => (
            <div
              key={k.label}
              style={{
                borderRadius: 11,
                padding: '8px 6px',
                background: k.bg,
                color: k.fg,
                border: '1px solid rgba(18,49,36,0.14)',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 700, opacity: 0.78 }}>{k.label}</div>
              <div style={{ fontSize: 15, fontWeight: 800, marginTop: 1 }}>{k.value}</div>
            </div>
          ))}
        </div>

        {hotelLockActive && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '9px 11px',
              borderRadius: 11,
              background: 'rgba(182, 138, 46, 0.16)',
              border: '1px solid #b68a2e',
              fontSize: 12,
              fontWeight: 700,
              color: '#5f430b',
            }}
          >
            <AlertTriangle size={16} />
            Hotel downgrade lock active: Bank only has {supply.housesLeft} green house{supply.housesLeft === 1 ? '' : 's'} left. Hotels must drop to {supply.housesLeft} or 0.
          </div>
        )}

        {/* Mode Switch */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button
            type="button"
            onClick={() => {
              setUseManual(false);
              setBankruptcyMode(false);
            }}
            style={{
              minHeight: 40,
              borderRadius: 10,
              border: !useManual && !bankruptcyMode ? '2px solid #123124' : '1px solid rgba(18,49,36,0.18)',
              background: !useManual && !bankruptcyMode ? '#123124' : '#fffdf9',
              color: !useManual && !bankruptcyMode ? '#e2c27a' : '#14261c',
              fontWeight: 800,
              fontSize: 12.5,
              cursor: 'pointer',
            }}
          >
            Optimal Plan (EV)
          </button>
          <button
            type="button"
            onClick={() => {
              setUseManual(true);
              setBankruptcyMode(false);
            }}
            style={{
              minHeight: 40,
              borderRadius: 10,
              border: useManual && !bankruptcyMode ? '2px solid #123124' : '1px solid rgba(18,49,36,0.18)',
              background: useManual && !bankruptcyMode ? '#123124' : '#fffdf9',
              color: useManual && !bankruptcyMode ? '#e2c27a' : '#14261c',
              fontWeight: 800,
              fontSize: 12.5,
              cursor: 'pointer',
            }}
          >
            Manual Pick
          </button>
        </div>

        {/* Optimal Plan View */}
        {!bankruptcyMode && !useManual && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, lineHeight: 1.4 }}>{plan.reasoning}</div>
            {plan.steps.length === 0 ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 12,
                  background: '#fffdf9',
                  border: '1px solid rgba(18,49,36,0.14)',
                  fontSize: 12.5,
                }}
              >
                {plan.shortfall === 0
                  ? 'No liquidation needed — current cash already covers the obligation.'
                  : 'No legal house sales or mortgages available to cover this shortfall.'}
              </div>
            ) : (
              plan.steps.map((step, idx) => {
                const space = getSpace(step.spaceId);
                return (
                  <div
                    key={`${step.kind}_${step.spaceId}_${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 12,
                      background: '#fffdf9',
                      border: '1px solid rgba(18,49,36,0.14)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                      <div
                        style={{
                          width: 10,
                          height: 32,
                          borderRadius: 4,
                          background: space.colourHex ?? '#3b4a42',
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: 13 }}>
                          {step.kind === 'sell_house'
                            ? `Sell ${step.levelsToSell ?? 1} level on ${space.shortName}`
                            : `Mortgage ${space.shortName}`}
                        </div>
                        <div style={{ fontSize: 11, opacity: 0.75 }}>
                          {space.group ? GROUP_LABELS[space.group] : ''} · {step.note}
                        </div>
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 14, color: '#165b3d' }}>
                        +£{step.cashRaised}
                      </div>
                      <div style={{ fontSize: 10.5, opacity: 0.68 }}>EV loss £{Math.round(step.evLoss)}</div>
                    </div>
                  </div>
                );
              })
            )}

            <button
              type="button"
              disabled={plan.steps.length === 0}
              onClick={() => {
                onApplyLiquidation(playerId, plan.steps);
                onClose();
              }}
              style={{
                minHeight: 48,
                borderRadius: 12,
                border: 'none',
                background: plan.isSolvable ? '#165b3d' : '#8f6c22',
                color: '#f7f2e7',
                fontWeight: 800,
                fontSize: 14,
                cursor: plan.steps.length > 0 ? 'pointer' : 'not-allowed',
                opacity: plan.steps.length > 0 ? 1 : 0.45,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <CheckCircle2 size={17} />
              Apply Optimal Plan (+£{plan.totalRaised})
            </button>
          </div>
        )}

        {/* Manual Picker */}
        {!bankruptcyMode && useManual && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {manualCandidates.length === 0 ? (
              <div style={{ fontSize: 12.5, opacity: 0.78 }}>No currently mortgageable deeds or sellable houses.</div>
            ) : (
              manualCandidates.map((item) => {
                const checked = selectedStepKeys.has(item.key);
                const space = getSpace(item.step.spaceId);
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => toggleCandidate(item.key)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 12,
                      border: checked ? '2px solid #165b3d' : '1px solid rgba(18,49,36,0.16)',
                      background: checked ? 'rgba(22,91,61,0.1)' : '#fffdf9',
                      color: '#14261c',
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 800, fontSize: 13 }}>
                        {checked ? '✓ ' : ''}
                        {item.step.kind === 'sell_house' ? `Sell ${space.shortName}` : `Mortgage ${space.shortName}`}
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.74 }}>{item.step.note}</div>
                      {item.warning && (
                        <div style={{ fontSize: 10.5, fontWeight: 700, color: '#9f2b2b', marginTop: 2 }}>
                          {item.warning}
                        </div>
                      )}
                    </div>
                    <div style={{ fontWeight: 800, color: '#165b3d', fontVariantNumeric: 'tabular-nums' }}>
                      +£{item.step.cashRaised}
                    </div>
                  </button>
                );
              })
            )}

            <button
              type="button"
              disabled={activeSteps.length === 0}
              onClick={() => {
                onApplyLiquidation(playerId, activeSteps);
                onClose();
              }}
              style={{
                minHeight: 48,
                borderRadius: 12,
                border: 'none',
                background: '#123124',
                color: '#e2c27a',
                fontWeight: 800,
                fontSize: 14,
                cursor: activeSteps.length > 0 ? 'pointer' : 'not-allowed',
                opacity: activeSteps.length > 0 ? 1 : 0.45,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              Apply Selected (+£{activeRaised})
            </button>
          </div>
        )}

        {/* Bankruptcy Handler */}
        <div
          style={{
            borderTop: '1px solid rgba(18,49,36,0.14)',
            paddingTop: 10,
          }}
        >
          {!bankruptcyMode ? (
            <button
              type="button"
              onClick={() => setBankruptcyMode(true)}
              style={{
                width: '100%',
                minHeight: 42,
                borderRadius: 11,
                border: '1px solid rgba(159,43,43,0.45)',
                background: 'rgba(159,43,43,0.08)',
                color: '#7a1c1c',
                fontWeight: 800,
                fontSize: 12.5,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <Skull size={15} />
              {plan.bankruptcyRecommended ? 'Bankruptcy Recommended — Handle Exit' : 'Declare Bankruptcy…'}
            </button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontWeight: 800, fontSize: 13, color: '#7a1c1c' }}>
                Confirm Bankruptcy to {creditor ? `${creditor.token} ${creditor.name}` : 'the Bank (re-auctioned)'}
              </div>
              {creditor && mortgagedOwned.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11.5, opacity: 0.8 }}>
                    Official UK 10% mortgaged deed transfer choice for {creditor.name}:
                  </div>
                  {mortgagedOwned.map((id) => {
                    const sp = getSpace(id);
                    const choice = mortgagedChoices[id] ?? 'keep_mortgaged';
                    return (
                      <div
                        key={id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '7px 9px',
                          borderRadius: 10,
                          background: '#fffdf9',
                          border: '1px solid rgba(18,49,36,0.14)',
                          fontSize: 11.5,
                        }}
                      >
                        <span style={{ fontWeight: 800 }}>{sp.shortName}</span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            onClick={() => setMortgagedChoices((p) => ({ ...p, [id]: 'unmortgage_now' }))}
                            style={{
                              minHeight: 32,
                              padding: '0 8px',
                              borderRadius: 7,
                              border: 'none',
                              background: choice === 'unmortgage_now' ? '#165b3d' : '#e7e0d0',
                              color: choice === 'unmortgage_now' ? '#fffdf9' : '#14261c',
                              fontWeight: 700,
                              fontSize: 11,
                              cursor: 'pointer',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            Lift £{unmortgageCost(sp)}
                          </button>
                          <button
                            type="button"
                            onClick={() => setMortgagedChoices((p) => ({ ...p, [id]: 'keep_mortgaged' }))}
                            style={{
                              minHeight: 32,
                              padding: '0 8px',
                              borderRadius: 7,
                              border: 'none',
                              background: choice === 'keep_mortgaged' ? '#8f6c22' : '#e7e0d0',
                              color: choice === 'keep_mortgaged' ? '#fffdf9' : '#14261c',
                              fontWeight: 700,
                              fontSize: 11,
                              cursor: 'pointer',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            Keep £{mortgageTransferFee(sp)}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setBankruptcyMode(false)}
                  style={{
                    flex: 1,
                    minHeight: 44,
                    borderRadius: 10,
                    border: '1px solid rgba(18,49,36,0.2)',
                    background: '#fffdf9',
                    color: '#14261c',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDeclareBankruptcy(playerId, creditorId, creditor ? mortgagedChoices : undefined);
                    onClose();
                  }}
                  style={{
                    flex: 1,
                    minHeight: 44,
                    borderRadius: 10,
                    border: 'none',
                    background: '#9f2b2b',
                    color: '#fffdf9',
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Confirm Bankrupt
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
