import { useMemo } from 'react';
import { AlertTriangle, Gavel, Home, Minus, Plus, X } from 'lucide-react';
import {
  GROUP_LABELS,
  getSpace,
  isColourGroup,
  isOwnableSpace,
  mortgageTransferFee,
  mortgageValue,
  unmortgageCost,
} from '../data/ukBoard.ts';
import { computePropertyEV } from '../engine/ev.ts';
import {
  bankSupply,
  calculateRent,
  canBuildHouse,
  canMortgage,
  canSellHouse,
  canUnmortgage,
  getMaxSellableFromHotel,
} from '../engine/rules.ts';
import type { GameState, MarkovResult } from '../types/game.ts';

export interface PropertySheetProps {
  state: GameState;
  markov: MarkovResult;
  viewerId: string;
  spaceId: number;
  onBuildHouse: (playerId: string, spaceId: number) => void;
  onSellHouse: (playerId: string, spaceId: number, sellCount?: number) => void;
  onMortgage: (playerId: string, spaceId: number) => void;
  onUnmortgage: (playerId: string, spaceId: number) => void;
  onAssignOwner: (spaceId: number, ownerId: string | null) => void;
  onOpenAuction: (spaceId: number) => void;
  onClose: () => void;
}

export function PropertySheet({
  state,
  markov,
  viewerId,
  spaceId,
  onBuildHouse,
  onSellHouse,
  onMortgage,
  onUnmortgage,
  onAssignOwner,
  onOpenAuction,
  onClose,
}: PropertySheetProps) {
  const space = getSpace(spaceId);
  const own = state.ownership[space.id];
  const ownable = isOwnableSpace(space);
  const owner = own ? state.players.find((p) => p.id === own.ownerId) : null;
  const supply = bankSupply(state);

  const ev = useMemo(
    () => computePropertyEV(state, owner?.id ?? viewerId, space.id, markov),
    [state, owner?.id, viewerId, space.id, markov],
  );

  const landingPct = (markov.probabilities[space.id] ?? 0) * 100;
  const currentRent = own ? calculateRent(state, space.id, 7) : 0;

  const buildCheck = own ? canBuildHouse(state, own.ownerId, space.id) : null;
  const hotelInfo = own ? getMaxSellableFromHotel(state, space.id) : null;
  const defaultSellCount =
    own && own.houses === 5 && hotelInfo && !hotelInfo.canDowngradeTo4
      ? Math.max(1, 5 - hotelInfo.maxHousesRestored)
      : 1;
  const sellCheck = own ? canSellHouse(state, own.ownerId, space.id, defaultSellCount) : null;
  const mortgageCheck = own ? canMortgage(state, own.ownerId, space.id) : null;
  const unmortgageCheck = own ? canUnmortgage(state, own.ownerId, space.id) : null;

  return (
    <div
      className="mm-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 18, 13, 0.7)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: 82,
        padding: 10,
      }}
    >
      <div
        className="mm-sheet"
        style={{
          width: '100%',
          maxWidth: 490,
          maxHeight: '88dvh',
          overflowY: 'auto',
          background: 'var(--cream)',
          color: 'var(--ink)',
          borderRadius: 20,
          border: '1.5px solid var(--brass)',
          padding: 16,
          boxShadow: '0 20px 52px rgba(0,0,0,0.45)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* Title Deed Header */}
        <div
          style={{
            borderRadius: 14,
            overflow: 'hidden',
            border: '1.5px solid rgba(18,49,36,0.2)',
            background: '#fffdf9',
          }}
        >
          <div
            style={{
              background: space.colourHex ?? '#123124',
              color: '#ffffff',
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', opacity: 0.9 }}>
                {space.group ? GROUP_LABELS[space.group] : space.kind.replace('_', ' ')} · Sq {space.id}
              </div>
              <h2
                style={{
                  fontFamily: "'Fraunces', Georgia, serif",
                  fontSize: 20,
                  margin: 0,
                  lineHeight: 1.15,
                  textShadow: '0 1px 2px rgba(0,0,0,0.28)',
                }}
              >
                {space.name}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close property sheet"
              style={{
                width: 36,
                height: 36,
                borderRadius: 9,
                border: '1px solid rgba(255,255,255,0.4)',
                background: 'rgba(0,0,0,0.22)',
                color: '#ffffff',
                cursor: 'pointer',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <X size={17} />
            </button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: 6,
              padding: 10,
              fontVariantNumeric: 'tabular-nums',
              textAlign: 'center',
            }}
          >
            <div>
              <div style={{ fontSize: 10, opacity: 0.65, fontWeight: 700 }}>Landing %</div>
              <div style={{ fontSize: 15, fontWeight: 800 }}>{landingPct.toFixed(2)}%</div>
            </div>
            <div>
              <div style={{ fontSize: 10, opacity: 0.65, fontWeight: 700 }}>Rent Now</div>
              <div style={{ fontSize: 15, fontWeight: 800 }}>£{own ? currentRent : space.rents?.[0] ?? 0}</div>
            </div>
            <div>
              <div style={{ fontSize: 10, opacity: 0.65, fontWeight: 700 }}>EV / Round</div>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#165b3d' }}>
                £{ev.expectedRentPerTurn.toFixed(1)}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 10, opacity: 0.65, fontWeight: 700 }}>Payback</div>
              <div style={{ fontSize: 15, fontWeight: 800 }}>
                {Number.isFinite(ev.paybackTurns) ? `${ev.paybackTurns.toFixed(0)}r` : '—'}
              </div>
            </div>
          </div>
        </div>

        {/* Special non-ownable square readout */}
        {!ownable && (
          <div
            style={{
              padding: 12,
              borderRadius: 12,
              background: '#fffdf9',
              border: '1px solid rgba(18,49,36,0.14)',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            {space.kind === 'tax'
              ? `Official UK flat tax: pay £${space.taxAmount ?? 0} to the Bank. Zero house rules (no £0 Free Parking pot).`
              : space.kind === 'free_parking'
                ? 'Official UK Free Parking: £0 payout. Pure safe resting square.'
                : space.kind === 'go'
                  ? 'Passing or landing on GO pays exactly £200 (never doubled).'
                  : space.kind === 'jail'
                    ? 'Just Visiting is free. While in Jail, you may still collect rent, build, mortgage & trade.'
                    : space.kind === 'go_to_jail'
                      ? 'Go directly to Jail — do not pass GO, do not collect £200.'
                      : 'Card space — draw from the live depleted deck using the Card Drawer.'}
          </div>
        )}

        {/* Ownable Controls */}
        {ownable && (
          <>
            {/* Owner selector */}
            <div
              style={{
                padding: 12,
                borderRadius: 14,
                background: '#efe7d6',
                border: '1px solid rgba(18,49,36,0.14)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, fontWeight: 800 }}>
                <span>Owner</span>
                <span style={{ opacity: 0.72, fontVariantNumeric: 'tabular-nums' }}>
                  ROI {(ev.marginalROI * 100).toFixed(1)}% / round
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => onAssignOwner(space.id, null)}
                  style={{
                    minHeight: 38,
                    padding: '0 11px',
                    borderRadius: 9,
                    border: !own ? '2px solid #123124' : '1px solid rgba(18,49,36,0.2)',
                    background: !own ? '#123124' : '#fffdf9',
                    color: !own ? '#e2c27a' : '#14261c',
                    fontWeight: 800,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  Bank (Unowned)
                </button>
                {state.players
                  .filter((p) => !p.bankrupt)
                  .map((p) => {
                    const selected = own?.ownerId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => onAssignOwner(space.id, p.id)}
                        style={{
                          minHeight: 38,
                          padding: '0 11px',
                          borderRadius: 9,
                          border: selected ? `2px solid ${p.colour}` : '1px solid rgba(18,49,36,0.2)',
                          background: selected ? p.colour : '#fffdf9',
                          color: selected ? '#f7f2e7' : '#14261c',
                          fontWeight: 800,
                          fontSize: 12,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <span>{p.token}</span>
                        <span>{p.name}</span>
                      </button>
                    );
                  })}
              </div>

              {!own && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAuction(space.id);
                  }}
                  style={{
                    marginTop: 4,
                    minHeight: 44,
                    borderRadius: 11,
                    border: 'none',
                    background: '#8f6c22',
                    color: '#fffdf9',
                    fontWeight: 800,
                    fontSize: 13,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                  }}
                >
                  <Gavel size={15} />
                  Launch Mandatory Auction (starts £1)
                </button>
              )}
            </div>

            {/* Houses / Hotel editor */}
            {own && isColourGroup(space.group) && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 14,
                  background: '#fffdf9',
                  border: '1px solid rgba(18,49,36,0.16)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ fontWeight: 800, fontSize: 13, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Home size={15} />
                    Development ({own.houses === 5 ? 'Hotel' : `${own.houses} house${own.houses === 1 ? '' : 's'}`})
                  </div>
                  <div style={{ fontSize: 11, opacity: 0.72, fontVariantNumeric: 'tabular-nums' }}>
                    Bank: {supply.housesLeft}/32 H · {supply.hotelsLeft}/12 Ht
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    disabled={!sellCheck?.allowed}
                    title={sellCheck?.reason ?? 'Sell building level'}
                    onClick={() => onSellHouse(own.ownerId, space.id, defaultSellCount)}
                    style={{
                      flex: 1,
                      minHeight: 44,
                      borderRadius: 10,
                      border: '1px solid rgba(18,49,36,0.2)',
                      background: sellCheck?.allowed ? '#ebe3d0' : '#f1eee8',
                      color: sellCheck?.allowed ? '#14261c' : '#9aa09a',
                      fontWeight: 800,
                      fontSize: 13,
                      cursor: sellCheck?.allowed ? 'pointer' : 'not-allowed',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <Minus size={15} />
                    Sell {defaultSellCount > 1 ? `(${defaultSellCount})` : ''} +£{sellCheck?.refund ?? Math.floor((space.houseCost ?? 0) / 2)}
                  </button>

                  <button
                    type="button"
                    disabled={!buildCheck?.allowed}
                    title={buildCheck?.reason ?? 'Build house or hotel'}
                    onClick={() => onBuildHouse(own.ownerId, space.id)}
                    style={{
                      flex: 1,
                      minHeight: 44,
                      borderRadius: 10,
                      border: 'none',
                      background: buildCheck?.allowed ? '#165b3d' : '#c6cdc8',
                      color: '#f7f2e7',
                      fontWeight: 800,
                      fontSize: 13,
                      cursor: buildCheck?.allowed ? 'pointer' : 'not-allowed',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <Plus size={15} />
                    {own.houses === 4 ? 'Hotel' : 'House'} £{space.houseCost}
                  </button>
                </div>

                {hotelInfo?.isHotel && !hotelInfo.canDowngradeTo4 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#9f2b2b', fontWeight: 700 }}>
                    <AlertTriangle size={13} />
                    {hotelInfo.reason}
                  </div>
                )}
                {buildCheck && !buildCheck.allowed && buildCheck.reason && (
                  <div style={{ fontSize: 11.5, opacity: 0.72 }}>{buildCheck.reason}</div>
                )}
                {sellCheck && !sellCheck.allowed && own.houses > 0 && sellCheck.reason && (
                  <div style={{ fontSize: 11.5, opacity: 0.72 }}>{sellCheck.reason}</div>
                )}
              </div>
            )}

            {/* Mortgage / Unmortgage */}
            {own && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 14,
                  background: '#fffdf9',
                  border: '1px solid rgba(18,49,36,0.16)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <div>
                  <div style={{ fontWeight: 800, fontSize: 13 }}>
                    {own.mortgaged ? 'Currently Mortgaged' : 'Active Title Deed'}
                  </div>
                  <div style={{ fontSize: 11.5, opacity: 0.74 }}>
                    Mortgage £{mortgageValue(space)} · Unmortgage £{unmortgageCost(space)} · 10% fee £{mortgageTransferFee(space)}
                  </div>
                </div>
                {own.mortgaged ? (
                  <button
                    type="button"
                    disabled={!unmortgageCheck?.allowed}
                    title={unmortgageCheck?.reason}
                    onClick={() => onUnmortgage(own.ownerId, space.id)}
                    style={{
                      minHeight: 44,
                      padding: '0 14px',
                      borderRadius: 10,
                      border: 'none',
                      background: unmortgageCheck?.allowed ? '#165b3d' : '#c6cdc8',
                      color: '#f7f2e7',
                      fontWeight: 800,
                      fontSize: 12.5,
                      cursor: unmortgageCheck?.allowed ? 'pointer' : 'not-allowed',
                      flexShrink: 0,
                    }}
                  >
                    Lift £{unmortgageCost(space)}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!mortgageCheck?.allowed}
                    title={mortgageCheck?.reason}
                    onClick={() => onMortgage(own.ownerId, space.id)}
                    style={{
                      minHeight: 44,
                      padding: '0 14px',
                      borderRadius: 10,
                      border: '1px solid rgba(159,43,43,0.4)',
                      background: mortgageCheck?.allowed ? 'rgba(159,43,43,0.1)' : '#f1eee8',
                      color: mortgageCheck?.allowed ? '#7a1c1c' : '#9aa09a',
                      fontWeight: 800,
                      fontSize: 12.5,
                      cursor: mortgageCheck?.allowed ? 'pointer' : 'not-allowed',
                      flexShrink: 0,
                    }}
                  >
                    Mortgage +£{mortgageValue(space)}
                  </button>
                )}
              </div>
            )}

            {/* Official Rent Table */}
            {space.rents && (
              <div
                style={{
                  borderRadius: 12,
                  border: '1px solid rgba(18,49,36,0.14)',
                  background: '#fffdf9',
                  padding: 10,
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: 12,
                }}
              >
                <div style={{ fontWeight: 800, marginBottom: 6 }}>Official UK Rent Schedule</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 5 }}>
                  {[
                    { label: 'Base', val: space.rents[0] },
                    { label: 'Set (2×)', val: space.rents[0] * 2 },
                    { label: '1 House', val: space.rents[1] },
                    { label: '2 Houses', val: space.rents[2] },
                    { label: '3 Houses', val: space.rents[3] },
                    { label: '4 Houses', val: space.rents[4] },
                    { label: 'Hotel', val: space.rents[5] },
                    { label: 'Price', val: space.price ?? 0 },
                    { label: 'House £', val: space.houseCost ?? 0 },
                  ].map((r) => (
                    <div
                      key={r.label}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        padding: '4px 7px',
                        borderRadius: 7,
                        background: 'rgba(18,49,36,0.04)',
                      }}
                    >
                      <span style={{ opacity: 0.72 }}>{r.label}</span>
                      <strong>£{r.val}</strong>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
