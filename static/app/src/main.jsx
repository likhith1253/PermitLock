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
    // Pull in Jira's design tokens and follow its light/dark theme. The local demo has neither.
    view.theme?.enable?.().catch(() => {});
    view.getContext().then((c) => {
      // Embedded views sit on Jira's own surface; only the full-page board paints its own background.
      if (c?.moduleKey !== 'permitlock-board') document.body.classList.add('embedded');
      setCtx(c);
    });
  }, []);
  if (!ctx) return <div className="loading">Loading PermitLock…</div>;
  if (ctx.moduleKey === 'permitlock-panel' || ctx.moduleKey === 'permitlock-context') return <Panel issueKey={ctx.extension.issue.key} embedded />;
  if (ctx.moduleKey === 'permitlock-admin') return <Admin />;
  if (ctx.moduleKey === 'permitlock-status') return <Status />;
  return <Board />;
}

createRoot(document.getElementById('root')).render(<App />);
