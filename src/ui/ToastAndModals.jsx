import React from 'react';

const overlayStyle = {
  position: 'fixed', inset: 0, zIndex: 9000,
  background: 'rgba(4, 4, 10, 0.72)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
  fontFamily: "'Outfit', sans-serif",
};

const modalCardStyle = (accent) => ({
  width: 'min(440px, 100%)', maxHeight: '85vh', overflowY: 'auto',
  background: '#11111e', border: `1px solid ${accent}45`,
  borderRadius: 14, padding: 20, boxShadow: '0 20px 60px rgba(0,0,0,0.65)',
  display: 'flex', flexDirection: 'column', gap: 14, color: '#f1f0f5',
});

const inputStyle = {
  width: '100%', padding: '9px 12px', borderRadius: 8,
  border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.04)',
  color: '#f1f0f5', fontSize: 12, outline: 'none', fontFamily: "'Outfit', sans-serif",
};

// ══════════════════════════════════════════
// TOAST STACK (non-blocking notifications)
// ══════════════════════════════════════════

export function ToastStack({ toasts, onDismiss, accentColor }) {
  if (!toasts || toasts.length === 0) return null;
  const accent = accentColor || '#a78bfa';

  return (
    <div style={{
      position: 'fixed', bottom: 18, left: 18, zIndex: 9500,
      display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 360,
      fontFamily: "'Outfit', sans-serif", pointerEvents: 'none',
    }}>
      {toasts.map(t => {
        const borderColor = t.type === 'error'
          ? 'rgba(248,113,113,0.55)'
          : t.type === 'success'
            ? 'rgba(74,222,128,0.5)'
            : `${accent}60`;
        const icon = t.type === 'error' ? '❌' : t.type === 'success' ? '✅' : '💡';

        return (
          <div key={t.id} style={{
            pointerEvents: 'auto',
            background: 'rgba(14, 14, 24, 0.96)', backdropFilter: 'blur(12px)',
            border: `1px solid ${borderColor}`, borderRadius: 10,
            padding: '10px 12px', boxShadow: '0 8px 28px rgba(0,0,0,0.5)',
            display: 'flex', alignItems: 'center', gap: 10, animation: 'fade-in 0.18s ease-out',
          }}>
            <span style={{ fontSize: 14, flexShrink: 0 }}>{icon}</span>
            <div style={{ flex: 1, fontSize: 12, color: '#f1f0f5', lineHeight: 1.35 }}>
              {t.message}
            </div>
            {t.actionLabel && t.onAction && (
              <button
                onClick={() => { t.onAction(); onDismiss(t.id); }}
                style={{
                  padding: '4px 9px', borderRadius: 6, fontSize: 11, fontWeight: 700,
                  background: `${accent}25`, border: `1px solid ${accent}65`, color: accent,
                  cursor: 'pointer', whiteSpace: 'nowrap',
                }}
              >{t.actionLabel}</button>
            )}
            <button
              onClick={() => onDismiss(t.id)}
              style={{
                color: 'rgba(241,240,245,0.4)', fontSize: 13, cursor: 'pointer',
                padding: '0 3px', lineHeight: 1,
              }}
            >×</button>
          </div>
        );
      })}
    </div>
  );
}

// ══════════════════════════════════════════
// PRE-EXPORT CHECKLIST MODAL (replaces window.confirm)
// ══════════════════════════════════════════

export function ExportWarningsModal({ warnings, accentColor, onCancel, onProceed }) {
  if (!warnings || warnings.length === 0) return null;
  const accent = accentColor || '#a78bfa';

  return (
    <div style={overlayStyle} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div style={modalCardStyle(accent)}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 16, fontWeight: 800 }}>⚠️ Vérification avant export</div>
          <button onClick={onCancel} style={{ fontSize: 18, color: 'rgba(241,240,245,0.45)', cursor: 'pointer' }}>×</button>
        </div>

        <div style={{ fontSize: 12, color: 'rgba(241,240,245,0.6)', lineHeight: 1.45 }}>
          Quelques éléments méritent ton attention avant de lancer le rendu :
        </div>

        <ul style={{
          margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 7,
          fontSize: 12, color: '#fde68a', lineHeight: 1.45,
        }}>
          {warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
          <button onClick={onCancel} style={{
            padding: '9px 16px', borderRadius: 8, fontSize: 12, fontWeight: 600,
            border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.04)',
            color: 'rgba(241,240,245,0.75)', cursor: 'pointer',
          }}>Revenir corriger</button>
          <button onClick={onProceed} style={{
            padding: '9px 16px', borderRadius: 8, fontSize: 12, fontWeight: 700,
            border: 'none', background: accent, color: '#0a0a12', cursor: 'pointer',
          }}>Exporter quand même</button>
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════
// DEDICATED API KEYS MODAL (keeps sidebar focused on creation)
// ══════════════════════════════════════════

function StatusBadge({ ok }) {
  return (
    <span style={{
      fontSize: 9, fontFamily: "'Space Mono', monospace", fontWeight: 700,
      padding: '2px 6px', borderRadius: 4,
      background: ok ? 'rgba(74,222,128,0.15)' : 'rgba(255,255,255,0.06)',
      border: ok ? '1px solid rgba(74,222,128,0.35)' : '1px solid rgba(255,255,255,0.1)',
      color: ok ? '#4ade80' : 'rgba(241,240,245,0.4)',
    }}>
      {ok ? 'CONFIGURÉ' : 'OPTIONNEL'}
    </span>
  );
}

export function ApiKeysModal({ open, onClose, config, onConfigChange }) {
  if (!open) return null;
  const accent = config.accentColor || '#a78bfa';
  const set = (key, val) => onConfigChange(prev => ({ ...prev, [key]: val }));

  const hasIgdb = Boolean((config.twitchClientId || '').trim() && (config.twitchClientSecret || '').trim());
  const hasEl = Boolean((config.elevenLabsKey || '').trim());
  const hasClaude = Boolean((config.anthropicApiKey || '').trim());

  return (
    <div style={overlayStyle} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={modalCardStyle(accent)}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800 }}>⚙ Clés API & Intégrations</div>
            <div style={{ fontSize: 11, color: 'rgba(241,240,245,0.45)', marginTop: 2 }}>
              Stockées uniquement en local sur ton PC (jamais dans les fichiers projet .json).
            </div>
          </div>
          <button onClick={onClose} style={{ fontSize: 20, color: 'rgba(241,240,245,0.45)', cursor: 'pointer' }}>×</button>
        </div>

        {/* IGDB / Twitch */}
        <div style={{
          padding: 12, borderRadius: 10, background: 'rgba(255,255,255,0.025)',
          border: '1px solid rgba(255,255,255,0.07)', display: 'flex', flexDirection: 'column', gap: 8,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>🎮 Recherche de jeux IGDB (Twitch)</div>
            <StatusBadge ok={hasIgdb} />
          </div>
          <div style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)' }}>
            Gratuit sur dev.twitch.tv/console — remplit automatiquement jeu, studio, année et pochette.
          </div>
          <input style={inputStyle} value={config.twitchClientId || ''}
            onChange={e => set('twitchClientId', e.target.value)} placeholder="Twitch Client ID" />
          <input style={inputStyle} type="password" value={config.twitchClientSecret || ''}
            onChange={e => set('twitchClientSecret', e.target.value)} placeholder="Twitch Client Secret" />
        </div>

        {/* ElevenLabs */}
        <div style={{
          padding: 12, borderRadius: 10, background: 'rgba(255,255,255,0.025)',
          border: '1px solid rgba(255,255,255,0.07)', display: 'flex', flexDirection: 'column', gap: 8,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>🗣️ Voix IA ElevenLabs</div>
            <StatusBadge ok={hasEl} />
          </div>
          <div style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)' }}>
            elevenlabs.io → Profile → API Keys — nécessaire pour inclure une voix off dans la vidéo exportée.
          </div>
          <input style={inputStyle} type="password" value={config.elevenLabsKey || ''}
            onChange={e => set('elevenLabsKey', e.target.value.trim())} placeholder="Clé API ElevenLabs..." />
        </div>

        {/* Anthropic */}
        <div style={{
          padding: 12, borderRadius: 10, background: 'rgba(255,255,255,0.025)',
          border: '1px solid rgba(255,255,255,0.07)', display: 'flex', flexDirection: 'column', gap: 8,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>✨ Assistant IA Anthropic (Claude)</div>
            <StatusBadge ok={hasClaude} />
          </div>
          <div style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)' }}>
            console.anthropic.com — génère des hooks, anecdotes et métadonnées d’upload (titre/hashtags).
          </div>
          <input style={inputStyle} type="password" value={config.anthropicApiKey || ''}
            onChange={e => set('anthropicApiKey', e.target.value.trim())} placeholder="sk-ant-..." />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{
            padding: '9px 20px', borderRadius: 8, fontSize: 12, fontWeight: 700,
            border: 'none', background: accent, color: '#0a0a12', cursor: 'pointer',
          }}>Terminé</button>
        </div>
      </div>
    </div>
  );
}
