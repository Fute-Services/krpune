/**
 * Entry for /team (team.html): the team's Project Watch alerts, behind the
 * team PIN. A separate page from the kiosk app, so none of it loads there and
 * kiosk visitors never see it. Server side: api/ at the repo root.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './team.css';
import TeamApp from './TeamApp';

const root = document.getElementById('team-root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <TeamApp />
    </StrictMode>,
  );
}
