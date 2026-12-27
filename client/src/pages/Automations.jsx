import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import JourneyBuilder, { JourneyList } from './JourneyBuilder.jsx';
import SalesAutomations from './SalesAutomations.jsx';
import WebsiteForms from './WebsiteForms.jsx';

const Page = ({ children }) => (
  <>
    <div className="page-head"><h1>Automations</h1></div>
    <nav className="tabs" aria-label="Automations"><NavLink to="/automations" end>Messages to leads</NavLink><NavLink to="/automations/forms">Website forms</NavLink><NavLink to="/automations/team">For your sales team</NavLink></nav>
    {children}
  </>
);
export default function Automations() {
  return (
    <Routes>
      <Route index element={<Page><JourneyList /></Page>} />
      <Route path="team" element={<Page><SalesAutomations /></Page>} />
      <Route path="forms" element={<Page><WebsiteForms /></Page>} />
      <Route path="journey/:id" element={<JourneyBuilder />} />
      <Route path="*" element={<Navigate to="/automations" replace />} />
    </Routes>
  );
}
