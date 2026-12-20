import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFilter } from '../../client/src/filterText.js';
import { DEFAULTS } from '../lib/settings.js';

const v = (...xs) => xs.map((value) => ({ value, n: 1 }));
const ctx = {
  settings: DEFAULTS,
  users: [{ id: 'u1', name: 'Riya Shah' }, { id: 'u2', name: 'Sam Roy' }, { id: 'u3', name: 'Sam Das' }],
  facets: {
    city: v('hyderabad', 'bangalore', 'pune', 'delhi', 'jammu', 'chennai', 'the', 'student', 'iit jammu'),
    college: [{ value: 'iit jammu', n: 63 }, ...v('iit gandhinagar', 'bit sindri')],
    campaign: v('build-your-portfolio-with-claude', 'create-your-portfolio-with-claude', 'build-your-first-rag-application', 'ai-claude-generalist'),
    utm_campaign: v('Meta_Pan_India_Web_AI'), source: v('aptitude-report', 'campaign-workshop'), utm_source: v('WA_DB'), tag: v('vip'),
    start: v('Immediately', 'Next available cohort', 'Within 1–2 months', 'Just researching'), funding: v('Self-funded', 'Parents'),
  },
};
const read = (text) => readFilter(text, ctx, '2026-12-21');
const sorted = (f) => Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.split(',').sort().join()]));
const is = (text, filters) => {
  const r = read(text);
  r.filters = sorted(r.filters);
  filters = sorted(filters);
  assert.deepEqual([r.filters, r.unknown, r.negative], [filters, [], false], text);
};

test('plain words become filters', () => {
  is('students from hyderabad last 7 days not assigned', { work: 'student', city: 'hyderabad', from: '2026-12-15', to: '2026-12-21', owner: 'none' });
  is('Show me all the leads from Meta ads in Bengaluru', { origin: 'meta', city: 'bangalore' });
  is('working professionals who want to start immediately', { work: 'tech,professional', start: 'Immediately' });
  is('students and graduates in pune or delhi', { work: 'student,graduate', city: 'pune,delhi' });
  is('hot and warm, not contacted', { heat: 'hotwarm', contact: 'untouched' });
  is('non-tech people, payment not finished', { work: 'professional', paid: 'failed' });
  is('signed up more than once & took the aptitude test', { signups: '2', test: 'yes' });
  is('iit jammu students', { college: 'iit jammu', work: 'student' });
  is('portfolio campaign', { campaign: 'build-your-portfolio-with-claude,create-your-portfolio-with-claude' });
  is('build your first rag application', { campaign: 'build-your-first-rag-application' });
  is('iit colleges', { college: 'iit jammu,iit gandhinagar' });
  is('assigned to riya', { owner: 'u1' });
  is('assigned to sam das overdue', { owner: 'u3', followup: 'overdue' });
  is('Within 1–2 months, self-funded', { start: 'Within 1–2 months', funding: 'Self-funded' });
  is('vip', { tag: 'vip' });
  is('interested leads in pune', { stage: 'l3', city: 'pune' });
  is('interested in generalist', { program: 'generalist' });
  is('level 2', { stage: 'l2' });
  is('dnr 2', { stage: 'dnr2' });
  is('dnr', { stage: 'dnr1,dnr2,dnr3' });
  is('lost because price too high', { stage: 'closed', lostReason: 'Price too high' });
  is('', {});
});

test('dates are read the Indian way', () => {
  is('today', { from: '2026-12-21', to: '2026-12-21' });
  is('yesterday', { from: '2026-12-20', to: '2026-12-20' });
  is('students from 1 dec to 15 dec', { from: '2026-12-01', to: '2026-12-15', work: 'student' });
  is('between 05/11/2026 and 10/11/2026', { from: '2026-11-05', to: '2026-11-10' });
  is('since 1st december', { from: '2026-12-01', to: '2026-12-21' });
  is('before 1 dec', { from: '', to: '2026-11-30' });
  is('in august', { from: '2026-08-01', to: '2026-08-31' });
  is('last month', { from: '2026-11-01', to: '2026-11-30' });
  is('last 2 weeks', { from: '2026-12-08', to: '2026-12-21' });
  is('this week', { from: '2026-12-21', to: '2026-12-21' });
  is('follow up today', { followup: 'today' });
  assert.equal(readFilter('5 dec', ctx, '2027-01-03').filters.from, '2026-12-05');
});

test('names, numbers and emails are searched for', () => {
  is('named rahul', { q: 'rahul' });
  is('"Asha Rao" hot', { q: 'Asha Rao', heat: 'hot' });
  is('98765 43210', { q: '98765 43210' });
  is('a.b@x.com', { q: 'a.b@x.com' });
});

test('small slips are forgiven and the rest is reported, never dropped', () => {
  is('studnets from hyderbad', { work: 'student', city: 'hyderabad' });
  assert.deepEqual(read('students with zebras').unknown, ['zebras']);
  assert.deepEqual(read('rahul').unknown, ['rahul']);
  for (const t of ['not from hyderabad', 'except students', 'students not in pune', 'without meta']) assert.equal(read(t).negative, true, t);
  for (const t of ['not assigned', 'no phone', 'not paid', 'non tech']) assert.equal(read(t).negative, false, t);
});
