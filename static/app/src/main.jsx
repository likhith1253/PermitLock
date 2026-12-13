import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import Board from './Board.jsx';
import Panel from './Panel.jsx';
import Admin from './Admin.jsx';
import Status from './Status.jsx';
import './styles.css';

function App() {
  const [ctx, setCtx] = useState(null);
  useEffect(() => {
    view.getContext().then(setCtx);
  }, []);
  if (!ctx) return <div className="loading">Loading PermitLock…</div>;
  if (ctx.moduleKey === 'permitlock-panel' || ctx.moduleKey === 'permitlock-context') return <Panel issueKey={ctx.extension.issue.key} embedded />;
  if (ctx.moduleKey === 'permitlock-admin') return <Admin />;
  if (ctx.moduleKey === 'permitlock-status') return <Status />;
  return <Board />;
}

createRoot(document.getElementById('root')).render(<App />);
