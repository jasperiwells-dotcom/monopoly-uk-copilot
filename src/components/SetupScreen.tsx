import { useState } from 'react';
import { ArrowDown, ArrowUp, Crown, Moon, Play, Plus, RotateCcw, ShieldCheck, Sun, Trash2 } from 'lucide-react';
import { ARCHETYPE_LIST, CHRISTMAS_TOKENS } from '../data/archetypes.ts';
import type { InitialPlayerConfig } from '../engine/rules.ts';
import type { ArchetypeId, FrictionMode, GameState, PlayStyle } from '../types/game.ts';

export interface SetupScreenProps {
  savedGame: GameState | null;
  pocketMode: boolean;
  onTogglePocketMode: () => void;
  onResumeGame: () => void;
  onStartGame: (
    players: InitialPlayerConfig[],
    frictionMode: FrictionMode,
    playStyle: PlayStyle,
  ) => void;
}

const DEFAULT_NAMES = ['Lucy', 'Jasper', 'Jay', 'Mum', 'Dad', 'Gran'];
const DEFAULT_ARCHETYPES: ArchetypeId[] = [
  'diplomat',
  'shark',
  'traditionalist',
  'hoarder',
  'chaotic',
  'diplomat',
];

function createDefaultDraft(count = 3): InitialPlayerConfig[] {
  return Array.from({ length: count }, (_, i) => {
    const token = CHRISTMAS_TOKENS[i % CHRISTMAS_TOKENS.length];
    const name = DEFAULT_NAMES[i] ?? `Player ${i + 1}`;
    return {
      id: `p${i + 1}`,
      name,
      token: token.emoji,
      colour: token.colour,
      isUser: name === 'Jasper' || (count === 1 && i === 0),
      archetype: DEFAULT_ARCHETYPES[i % DEFAULT_ARCHETYPES.length],
    };
  });
}

const FRICTION_OPTIONS: Array<{
  id: FrictionMode;
  label: string;
  tag: string;
  detail: string;
}> = [
  {
    id: 'quick',
    label: 'Quick-Flow',
    tag: 'Recommended',
    detail: '1-tap 2d6 sums auto-move pawns, credit GO, & prompt buy/rent/cards.',
  },
  {
    id: 'board',
    label: 'Board-State Only',
    tag: 'Zero Dice',
    detail: 'Tap deeds, cash & trades whenever you want advice — skip every roll.',
  },
  {
    id: 'precision',
    label: 'Full Precision',
    tag: 'Every Roll',
    detail: 'Exact die pairs, doubles streaks, Chance depletion & Jail turn DP.',
  },
];

export function SetupScreen({
  savedGame,
  pocketMode,
  onTogglePocketMode,
  onResumeGame,
  onStartGame,
}: SetupScreenProps) {
  const [players, setPlayers] = useState<InitialPlayerConfig[]>(() => createDefaultDraft(3));
  const [firstPlayerId, setFirstPlayerId] = useState<string>('p1');
  const [frictionMode, setFrictionMode] = useState<FrictionMode>('quick');
  const [playStyle, setPlayStyle] = useState<PlayStyle>('winmax');
  const [openArchetypeFor, setOpenArchetypeFor] = useState<string | null>(null);

  const canAdd = players.length < 6;
  const canRemove = players.length > 2;

  const updatePlayer = (id: string, patch: Partial<InitialPlayerConfig>) => {
    setPlayers((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const setUserPlayer = (id: string) => {
    setPlayers((prev) => prev.map((p) => ({ ...p, isUser: p.id === id })));
  };

  const cycleToken = (id: string) => {
    setPlayers((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const idx = CHRISTMAS_TOKENS.findIndex((t) => t.emoji === p.token);
        const next = CHRISTMAS_TOKENS[(idx + 1) % CHRISTMAS_TOKENS.length];
        return { ...p, token: next.emoji, colour: next.colour };
      }),
    );
  };

  const addPlayer = () => {
    if (!canAdd) return;
    const nextNum = players.length + 1;
    const usedTokens = new Set(players.map((p) => p.token));
    const token =
      CHRISTMAS_TOKENS.find((t) => !usedTokens.has(t.emoji)) ??
      CHRISTMAS_TOKENS[(nextNum - 1) % CHRISTMAS_TOKENS.length];
    const id = `p${Date.now()}_${nextNum}`;
    setPlayers((prev) => [
      ...prev,
      {
        id,
        name: DEFAULT_NAMES[nextNum - 1] ?? `Player ${nextNum}`,
        token: token.emoji,
        colour: token.colour,
        isUser: false,
        archetype: DEFAULT_ARCHETYPES[(nextNum - 1) % DEFAULT_ARCHETYPES.length],
      },
    ]);
  };

  const removePlayer = (id: string) => {
    if (!canRemove) return;
    setPlayers((prev) => {
      const remaining = prev.filter((p) => p.id !== id);
      if (!remaining.some((p) => p.isUser) && remaining[0]) {
        remaining[0] = { ...remaining[0], isUser: true };
      }
      if (firstPlayerId === id && remaining[0]) {
        setFirstPlayerId(remaining[0].id);
      }
      return remaining;
    });
  };

  const movePlayer = (id: string, delta: -1 | 1) => {
    setPlayers((prev) => {
      const idx = prev.findIndex((p) => p.id === id);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const handleStart = () => {
    const cleaned = players.map((p, i) => ({
      ...p,
      name: p.name.trim() || `Player ${i + 1}`,
      isUser: players.some((x) => x.isUser) ? p.isUser : i === 0,
    }));
    // Rotate clockwise seating order so the player who actually goes first is index 0
    const startIdx = Math.max(0, cleaned.findIndex((p) => p.id === firstPlayerId));
    const ordered = startIdx > 0
      ? [...cleaned.slice(startIdx), ...cleaned.slice(0, startIdx)]
      : cleaned;
    onStartGame(ordered, frictionMode, playStyle);
  };

  const savedPlayerSummary = savedGame
    ? `Turn ${savedGame.turn} · ${savedGame.players.filter((p) => !p.bankrupt).length} active players`
    : null;

  return (
    <div
      style={{
        minHeight: '100dvh',
        background: 'var(--felt-deep)',
        color: 'var(--on-felt)',
        padding: '20px 16px 40px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
      }}
    >
      <div style={{ width: '100%', maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* Header Crest */}
        <header
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <img
                src="./icon.svg"
                alt="Mayfair Mind"
                width={42}
                height={42}
                style={{ borderRadius: 11, boxShadow: '0 6px 18px rgba(0,0,0,0.35)' }}
              />
              <div>
                <h1
                  style={{
                    fontFamily: "'Fraunces', Georgia, serif",
                    fontSize: 'clamp(1.65rem, 5vw, 2.2rem)',
                    lineHeight: 1.05,
                    margin: 0,
                    color: 'var(--brass-bright)',
                    letterSpacing: '-0.02em',
                  }}
                >
                  Mayfair Mind
                </h1>
                <p
                  style={{
                    margin: '2px 0 0',
                    fontSize: 13,
                    color: 'rgba(247, 242, 231, 0.76)',
                    fontWeight: 600,
                  }}
                >
                  15-second table setup · Official UK Edition
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onTogglePocketMode}
            aria-label={pocketMode ? 'Switch to Classic Felt theme' : 'Switch to Pocket Mode'}
            className="mm-btn"
            style={{
              minHeight: 44,
              minWidth: 44,
              padding: '0 12px',
              borderRadius: 12,
              border: '1px solid rgba(200,162,82,0.38)',
              background: 'rgba(255,255,255,0.06)',
              color: 'var(--brass-bright)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {pocketMode ? <Sun size={16} /> : <Moon size={16} />}
            <span>{pocketMode ? 'Felt' : 'Pocket'}</span>
          </button>
        </header>

        {/* Official UK Rules Badge */}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 13px',
            borderRadius: 999,
            background: 'rgba(200, 162, 82, 0.14)',
            border: '1px solid rgba(200, 162, 82, 0.42)',
            color: 'var(--brass-bright)',
            fontSize: 12,
            fontWeight: 700,
            alignSelf: 'flex-start',
          }}
        >
          <ShieldCheck size={15} />
          <span>Official British (UK) Rules · 32 Houses / 12 Hotels · Zero House Rules</span>
        </div>

        {/* Resume Saved Game Banner */}
        {savedGame && (
          <section
            className="mm-card"
            style={{
              background: 'var(--cream)',
              color: 'var(--ink)',
              borderRadius: 16,
              padding: '14px 16px',
              border: '1.5px solid var(--brass)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontWeight: 800, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                <RotateCcw size={15} style={{ color: '#8f6c22' }} />
                Resume Saved Table
              </div>
              <div style={{ fontSize: 12, opacity: 0.78, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                {savedPlayerSummary} · {savedGame.players.map((p) => p.token).join(' ')}
              </div>
            </div>
            <button
              type="button"
              onClick={onResumeGame}
              className="mm-btn"
              style={{
                minHeight: 44,
                padding: '0 18px',
                borderRadius: 12,
                border: 'none',
                background: 'var(--felt)',
                color: '#f7f2e7',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Play size={14} fill="currentColor" />
              Resume Game
            </button>
          </section>
        )}

        {/* Players Card */}
        <section
          className="mm-card"
          style={{
            background: 'var(--cream)',
            color: 'var(--ink)',
            borderRadius: 18,
            padding: 16,
            border: '1px solid rgba(200, 162, 82, 0.35)',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.25)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 12,
            }}
          >
            <div>
              <h2
                style={{
                  fontFamily: "'Fraunces', Georgia, serif",
                  fontSize: 18,
                  margin: 0,
                  color: 'var(--ink)',
                }}
              >
                Players at the Table ({players.length}/6)
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: 12, opacity: 0.72 }}>
                Tap token to swap · Crown marks You · 1st picks who rolls first
              </p>
            </div>
            <button
              type="button"
              onClick={addPlayer}
              disabled={!canAdd}
              className="mm-btn"
              style={{
                minHeight: 40,
                padding: '0 12px',
                borderRadius: 10,
                border: '1px solid rgba(18, 49, 36, 0.2)',
                background: canAdd ? '#ebe3d0' : '#e2ddd1',
                color: canAdd ? '#123124' : '#7b807a',
                fontWeight: 700,
                fontSize: 12,
                cursor: canAdd ? 'pointer' : 'not-allowed',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Plus size={15} />
              Add
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {players.map((player, idx) => {
              const arch = ARCHETYPE_LIST.find((a) => a.id === player.archetype) ?? ARCHETYPE_LIST[0];
              const isArchOpen = openArchetypeFor === player.id;
              return (
                <div
                  key={player.id}
                  style={{
                    borderRadius: 14,
                    padding: 10,
                    background: player.isUser ? 'rgba(200, 162, 82, 0.14)' : 'rgba(18, 49, 36, 0.045)',
                    border: player.isUser
                      ? '1.5px solid var(--brass)'
                      : '1px solid rgba(18, 49, 36, 0.12)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {/* Clockwise order arrows */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0 }}>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => movePlayer(player.id, -1)}
                        aria-label={`Move ${player.name} earlier in turn order`}
                        title="Move up (clockwise order)"
                        style={{
                          width: 24,
                          height: 21,
                          borderRadius: 5,
                          border: '1px solid rgba(18,49,36,0.18)',
                          background: '#fffdf9',
                          color: '#14261c',
                          opacity: idx === 0 ? 0.3 : 0.85,
                          cursor: idx === 0 ? 'not-allowed' : 'pointer',
                          display: 'grid',
                          placeItems: 'center',
                          padding: 0,
                        }}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === players.length - 1}
                        onClick={() => movePlayer(player.id, 1)}
                        aria-label={`Move ${player.name} later in turn order`}
                        title="Move down (clockwise order)"
                        style={{
                          width: 24,
                          height: 21,
                          borderRadius: 5,
                          border: '1px solid rgba(18,49,36,0.18)',
                          background: '#fffdf9',
                          color: '#14261c',
                          opacity: idx === players.length - 1 ? 0.3 : 0.85,
                          cursor: idx === players.length - 1 ? 'not-allowed' : 'pointer',
                          display: 'grid',
                          placeItems: 'center',
                          padding: 0,
                        }}
                      >
                        <ArrowDown size={12} />
                      </button>
                    </div>

                    {/* Token cycler */}
                    <button
                      type="button"
                      onClick={() => cycleToken(player.id)}
                      title="Tap to change token"
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 12,
                        border: `2px solid ${player.colour}`,
                        background: '#ffffff',
                        fontSize: 22,
                        cursor: 'pointer',
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {player.token}
                    </button>

                    {/* Name input */}
                    <input
                      type="text"
                      value={player.name}
                      onChange={(e) => updatePlayer(player.id, { name: e.target.value })}
                      placeholder="Player name"
                      maxLength={18}
                      aria-label="Player name"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        minHeight: 44,
                        borderRadius: 10,
                        border: '1px solid rgba(18, 49, 36, 0.2)',
                        padding: '0 12px',
                        fontSize: 15,
                        fontWeight: 700,
                        background: '#fffdf9',
                        color: '#14261c',
                      }}
                    />

                    {/* Mark You button */}
                    <button
                      type="button"
                      onClick={() => setUserPlayer(player.id)}
                      aria-label={player.isUser ? 'Selected as You' : 'Mark as You'}
                      title={player.isUser ? 'This is You' : 'Set as You'}
                      style={{
                        minHeight: 44,
                        padding: '0 9px',
                        borderRadius: 10,
                        border: player.isUser
                          ? '1.5px solid #9e7622'
                          : '1px solid rgba(18, 49, 36, 0.18)',
                        background: player.isUser ? '#c8a252' : '#f1ebde',
                        color: player.isUser ? '#12241b' : '#4a5a50',
                        fontWeight: 800,
                        fontSize: 12,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      <Crown size={14} />
                      <span>You</span>
                    </button>

                    {/* Goes First button */}
                    <button
                      type="button"
                      onClick={() => setFirstPlayerId(player.id)}
                      aria-label={firstPlayerId === player.id ? `${player.name} goes first` : `Set ${player.name} to go first`}
                      title="Who rolls first?"
                      style={{
                        minHeight: 44,
                        padding: '0 9px',
                        borderRadius: 10,
                        border: firstPlayerId === player.id
                          ? '1.5px solid #165b3d'
                          : '1px solid rgba(18, 49, 36, 0.18)',
                        background: firstPlayerId === player.id ? '#165b3d' : '#f1ebde',
                        color: firstPlayerId === player.id ? '#f7f2e7' : '#4a5a50',
                        fontWeight: 800,
                        fontSize: 12,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      1st
                    </button>

                    {/* Remove button */}
                    {canRemove && (
                      <button
                        type="button"
                        onClick={() => removePlayer(player.id)}
                        aria-label={`Remove ${player.name}`}
                        style={{
                          width: 40,
                          height: 44,
                          borderRadius: 10,
                          border: 'none',
                          background: 'transparent',
                          color: '#8f3030',
                          cursor: 'pointer',
                          display: 'grid',
                          placeItems: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>

                  {/* Optional 2-tap archetype chip */}
                  <div
                    style={{
                      marginTop: 8,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setOpenArchetypeFor(isArchOpen ? null : player.id)}
                      style={{
                        minHeight: 34,
                        padding: '4px 10px',
                        borderRadius: 999,
                        border: '1px solid rgba(18, 49, 36, 0.18)',
                        background: '#fffdf9',
                        color: '#1b3528',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <span>{arch.emoji}</span>
                      <span>{arch.label}</span>
                      <span style={{ opacity: 0.55 }}>· change</span>
                    </button>
                    <span style={{ fontSize: 11, opacity: 0.68 }}>{arch.tagline}</span>
                  </div>

                  {isArchOpen && (
                    <div
                      style={{
                        marginTop: 8,
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 6,
                      }}
                    >
                      {ARCHETYPE_LIST.map((item) => {
                        const selected = item.id === player.archetype;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              updatePlayer(player.id, { archetype: item.id });
                              setOpenArchetypeFor(null);
                            }}
                            style={{
                              minHeight: 36,
                              padding: '0 10px',
                              borderRadius: 999,
                              border: selected ? `1.5px solid ${item.colour}` : '1px solid rgba(18,49,36,0.18)',
                              background: selected ? item.colour : '#ffffff',
                              color: selected ? '#f7f2e7' : '#1b3528',
                              fontSize: 12,
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <span>{item.emoji}</span>
                            <span>{item.shortLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Friction Mode & Play Style */}
        <section
          className="mm-card"
          style={{
            background: 'var(--cream)',
            color: 'var(--ink)',
            borderRadius: 18,
            padding: 16,
            border: '1px solid rgba(200, 162, 82, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div>
            <h2
              style={{
                fontFamily: "'Fraunces', Georgia, serif",
                fontSize: 17,
                margin: '0 0 8px',
              }}
            >
              Table Tracking Mode
            </h2>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                gap: 8,
              }}
            >
              {FRICTION_OPTIONS.map((opt) => {
                const active = frictionMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFrictionMode(opt.id)}
                    style={{
                      textAlign: 'left',
                      padding: 12,
                      minHeight: 74,
                      borderRadius: 12,
                      border: active
                        ? '2px solid var(--felt)'
                        : '1px solid rgba(18, 49, 36, 0.16)',
                      background: active ? 'rgba(18, 49, 36, 0.08)' : '#fffdf9',
                      color: '#14261c',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                      <span style={{ fontWeight: 800, fontSize: 13 }}>{opt.label}</span>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 800,
                          padding: '2px 6px',
                          borderRadius: 999,
                          background: active ? '#123124' : '#e5decb',
                          color: active ? '#e2c27a' : '#3a4a40',
                        }}
                      >
                        {opt.tag}
                      </span>
                    </div>
                    <p style={{ margin: '5px 0 0', fontSize: 11.5, opacity: 0.78, lineHeight: 1.32 }}>
                      {opt.detail}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <h2
              style={{
                fontFamily: "'Fraunces', Georgia, serif",
                fontSize: 17,
                margin: '0 0 8px',
              }}
            >
              Play Style
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {[
                {
                  id: 'winmax' as PlayStyle,
                  title: 'Win-Max',
                  desc: 'Pure EV, housing freezes & cutthroat auctions.',
                },
                {
                  id: 'friendly' as PlayStyle,
                  title: 'Friendly',
                  desc: 'Fairer Christmas trades, flags kingmaking & tilt.',
                },
              ].map((s) => {
                const active = playStyle === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setPlayStyle(s.id)}
                    style={{
                      textAlign: 'left',
                      padding: 12,
                      minHeight: 62,
                      borderRadius: 12,
                      border: active
                        ? '2px solid var(--brass)'
                        : '1px solid rgba(18, 49, 36, 0.16)',
                      background: active ? 'rgba(200, 162, 82, 0.16)' : '#fffdf9',
                      color: '#14261c',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: 13 }}>{s.title}</div>
                    <div style={{ fontSize: 11.5, opacity: 0.76, marginTop: 2 }}>{s.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Primary Launch CTA */}
        <button
          type="button"
          onClick={handleStart}
          className="mm-btn"
          style={{
            minHeight: 54,
            borderRadius: 15,
            border: '1px solid #e2c27a',
            background: 'linear-gradient(135deg, #d4af5b 0%, #b89038 100%)',
            color: '#10241b',
            fontFamily: "'Fraunces', Georgia, serif",
            fontWeight: 700,
            fontSize: 19,
            letterSpacing: '-0.01em',
            cursor: 'pointer',
            boxShadow: '0 10px 26px rgba(0, 0, 0, 0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          <Play size={18} fill="currentColor" />
          Start Christmas Game (£1,500 each)
        </button>
      </div>
    </div>
  );
}
