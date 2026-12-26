import { lazy, Suspense } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Starting, useApp } from '../ui.jsx';
import Inbox from './Inbox.jsx';

const Campaigns = lazy(() => import('./Campaigns.jsx'));
const Campaign = lazy(() => import('./Campaigns.jsx').then((m) => ({ default: m.Campaign })));
const Templates = lazy(() => import('./Templates.jsx'));
const Results = lazy(() => import('./MessageResults.jsx'));

export default function Messages() {
  const { me } = useApp();
  const admin = me.role === 'admin';
  const chat = useLocation().pathname.startsWith('/messages/chat/');
  return (
    <>
      <div className="page-head"><h1>Messages</h1></div>
      {admin && <nav className="tabs" aria-label="Messages"><NavLink to="/messages" end className={({ isActive }) => (isActive || chat ? 'active' : '')}>Inbox</NavLink><NavLink to="/messages/campaigns">Campaigns</NavLink><NavLink to="/messages/templates">Templates</NavLink><NavLink to="/messages/results">Results</NavLink></nav>}
      <Suspense fallback={<Starting inside />}>
        <Routes>
          <Route index element={<Inbox />} />
          <Route path="chat/:id" element={<Inbox />} />
          {admin && <Route path="campaigns" element={<Campaigns />} />}
          {admin && <Route path="campaigns/:id" element={<Campaign />} />}
          {admin && <Route path="templates" element={<Templates />} />}
          {admin && <Route path="results" element={<Results />} />}
          <Route path="*" element={<Navigate to="/messages" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}
