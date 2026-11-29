import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/global.css';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error('[UI Crash]', error, info);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{
          width: '100vw', height: '100vh', background: '#0a0a12', color: '#f1f0f5',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          padding: 32, fontFamily: "'Outfit', sans-serif", textAlign: 'center', gap: 14,
        }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#f87171' }}>
            ⚠️ Erreur d'affichage détectée
          </div>
          <pre style={{
            maxWidth: 620, maxHeight: 220, overflow: 'auto', padding: 14, borderRadius: 8,
            background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(248,113,113,0.35)',
            fontSize: 12, textAlign: 'left', color: '#fca5a5', whiteSpace: 'pre-wrap',
          }}>
            {String(this.state.error?.stack || this.state.error?.message || this.state.error)}
          </pre>
          <button
            onClick={() => window.location.reload()}
            style={{
              padding: '10px 22px', borderRadius: 8, background: '#a78bfa', color: '#0a0a12',
              fontWeight: 700, fontSize: 13, cursor: 'pointer', border: 'none',
            }}
          >
            Recharger l'application
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
