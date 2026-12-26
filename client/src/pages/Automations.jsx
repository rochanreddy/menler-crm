import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import JourneyBuilder, { JourneyList } from './JourneyBuilder.jsx';
import SalesAutomations from './SalesAutomations.jsx';

const Page = ({ children }) => (
  <>
    <div className="page-head"><h1>Automations</h1></div>
    <nav className="tabs" aria-label="Automations"><NavLink to="/automations" end>Messages to leads</NavLink><NavLink to="/automations/team">For your sales team</NavLink></nav>
    {children}
  </>
);
export default function Automations() {
  return (
    <Routes>
      <Route index element={<Page><JourneyList /></Page>} />
      <Route path="team" element={<Page><SalesAutomations /></Page>} />
      <Route path="journey/:id" element={<JourneyBuilder />} />
      <Route path="*" element={<Navigate to="/automations" replace />} />
    </Routes>
  );
}
