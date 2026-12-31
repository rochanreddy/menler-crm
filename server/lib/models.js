import mongoose from 'mongoose';

const { Schema } = mongoose;
const Id = Schema.Types.ObjectId;
const ref = (name) => ({ type: Id, ref: name, default: null });

export const ROLES = ['admin', 'manager', 'sales'];

const userSchema = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  phone: { type: String, default: '' },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ROLES, default: 'sales' },
  manager: ref('User'), // who this salesperson reports to
  active: { type: Boolean, default: true }, // can sign in
  available: { type: Boolean, default: true }, // takes part in automatic sharing
  mustChangePassword: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0 }, // raised to sign someone out everywhere
  lastLoginAt: { type: Date, default: null },
  lastAutoAssignedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'crm_users' });

// One sign-up, download or form on the website. A lead is a person and can have many.
const registrationSchema = new Schema({
  ref: String, // the website lead's id
  at: Date,
  source: String,
  campaign: String,
  label: String,
  program: String,
  page: String,
  utm_source: String,
  utm_medium: String,
  utm_campaign: String,
  utm_content: String,
  reportUrl: String,
  file: { type: String, default: '' }, // the free PDF they asked for
  resource: { type: String, default: '' }, // and what it is called
  visitor: String, // the browser it came from, which is how the pages they looked at are found
  checkout: Boolean,
  verified: Boolean,
  answers: { type: Schema.Types.Mixed, default: {} },
}, { _id: false });

const paymentSchema = new Schema({
  orderId: String,
  program: String,
  course: String, // '' for workshops and playbooks
  status: String, // PAID | FAILED | CREATED | EXPIRED
  amount: Number,
  refunded: { type: Number, default: 0 },
  dealPrice: { type: Number, default: null }, // agreed price when paying in parts
  at: Date,
  sent: { type: [new Schema({ what: String, at: Date }, { _id: false })], default: [] }, // what the website emailed for it
  owner: ref('User'), // who had the lead when the money came in
  // Money taken outside the website checkout — a payment link sent by hand, UPI,
  // a bank transfer. The website sync never writes or touches these.
  manual: { type: Boolean, default: false },
  method: { type: String, default: '' }, // upi | card | bank | cash | link | other
  reference: { type: String, default: '' }, // UTR, transaction id, whatever was quoted
  by: ref('User'), // who recorded it
  note: { type: String, default: '' },
}, { _id: false });

const leadSchema = new Schema({
  name: { type: String, default: '', trim: true },
  phone: { type: String, default: '' },
  phoneKey: { type: String, default: '' },
  email: { type: String, default: '' },
  emailKey: { type: String, default: '' },
  city: { type: String, default: '' },
  background: { type: String, default: '' },
  college: { type: String, default: '' },
  program: { type: String, default: '' }, // course of interest

  stage: { type: String, default: 'created' },
  stageChangedAt: { type: Date, default: Date.now },
  stagesReached: { type: [String], default: () => ['created'] },
  owner: ref('User'),
  assignedAt: { type: Date, default: null },

  source: { type: String, default: '' },
  channel: { type: String, default: '' }, // website | import | manual | inbound
  utm_source: { type: String, default: '' },
  utm_medium: { type: String, default: '' },
  utm_campaign: { type: String, default: '' },
  campaigns: { type: [String], default: [] },
  tags: { type: [String], default: [] },
  optIn: { type: Boolean, default: true },
  // Where the current optIn came from, so a move or an audit can explain it.
  consentAt: { type: Date, default: null },
  consentBy: ref('User'), // null = the website, an import or another system
  consentSource: { type: String, default: '' }, // website | import | inbound | sales | admin
  consentNote: { type: String, default: '' },
  reportUrl: { type: String, default: '' },

  score: { type: Number, default: 0 },
  registrations: { type: [registrationSchema], default: [] },
  payments: { type: [paymentSchema], default: [] },
  paidCourse: { type: Number, default: 0 }, // received for courses, net of refunds
  paidTotal: { type: Number, default: 0 },
  paymentFailedAt: { type: Date, default: null },

  dealValue: { type: Number, default: null },
  wonAt: { type: Date, default: null },
  wonBy: ref('User'),
  closedAt: { type: Date, default: null },
  lostReason: { type: String, default: '' },

  callCount: { type: Number, default: 0 },
  firstContactedAt: { type: Date, default: null },
  lastContactedAt: { type: Date, default: null },
  lastRegisteredAt: { type: Date, default: null },
  lastOutcome: { type: String, default: '' },
  nextFollowUpAt: { type: Date, default: null },

  custom: { type: Schema.Types.Mixed, default: {} }, // the admin's own fields, by key (Settings, Your own fields)
  attended: { type: [{ _id: false, key: String, title: String, at: Date, minutes: Number }], default: [] }, // webinars they really came to
  attendedCount: { type: Number, default: 0 },

  // The WhatsApp chat, for the inbox. Written on their own, never through save().
  waAt: { type: Date, default: null }, // the last message either way
  waInAt: { type: Date, default: null }, // when they last wrote: free replies are allowed for 24 hours after
  waText: { type: String, default: '' },
  waUnread: { type: Number, default: 0 },

  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
  deletedAt: { type: Date, default: null },
}, { collection: 'crm_leads', optimisticConcurrency: true });
leadSchema.index({ phoneKey: 1 });
leadSchema.index({ emailKey: 1 });
leadSchema.index({ owner: 1, stage: 1, createdAt: -1 });
leadSchema.index({ stage: 1, createdAt: -1 });
leadSchema.index({ createdAt: -1 });
leadSchema.index({ nextFollowUpAt: 1 });
leadSchema.index({ 'registrations.ref': 1 });
leadSchema.index({ 'payments.orderId': 1 });
leadSchema.index({ waAt: -1 }, { partialFilterExpression: { waInAt: { $type: 'date' } } });

const activitySchema = new Schema({
  lead: { type: Id, ref: 'Lead', required: true },
  user: ref('User'), // null = the system
  type: { type: String, required: true }, // call note message stage assign registration payment followup edit created merge
  text: { type: String, default: '' },
  data: { type: Schema.Types.Mixed, default: {} },
  at: { type: Date, default: Date.now },
}, { collection: 'crm_activities' });
activitySchema.index({ lead: 1, at: -1 });
activitySchema.index({ type: 1, at: -1 });
activitySchema.index({ user: 1, at: -1 });

const taskSchema = new Schema({
  lead: { type: Id, ref: 'Lead', required: true },
  owner: ref('User'),
  kind: { type: String, default: 'call' }, // call whatsapp meeting email other
  note: { type: String, default: '' },
  dueAt: { type: Date, required: true },
  doneAt: { type: Date, default: null },
  doneBy: ref('User'),
  createdBy: ref('User'),
}, { timestamps: true, collection: 'crm_tasks' });
taskSchema.index({ owner: 1, doneAt: 1, dueAt: 1 });
taskSchema.index({ lead: 1, doneAt: 1, dueAt: 1 });

const viewSchema = new Schema({
  name: { type: String, required: true, trim: true },
  filters: { type: Schema.Types.Mixed, default: {} },
  owner: { type: Id, ref: 'User', required: true },
  shared: { type: Boolean, default: false },
}, { timestamps: true, collection: 'crm_views' });

const notificationSchema = new Schema({
  user: { type: Id, ref: 'User', required: true },
  kind: String,
  text: String,
  lead: ref('Lead'),
  readAt: { type: Date, default: null },
  at: { type: Date, default: Date.now },
}, { collection: 'crm_notifications' });
notificationSchema.index({ user: 1, at: -1 });
notificationSchema.index({ at: 1 }, { expireAfterSeconds: 60 * 86400 });

const targetSchema = new Schema({
  user: { type: Id, ref: 'User', required: true },
  month: { type: String, required: true }, // 2026-12
  revenue: { type: Number, default: 0 },
  wins: { type: Number, default: 0 },
  callsPerDay: { type: Number, default: 0 },
}, { collection: 'crm_targets' });
targetSchema.index({ user: 1, month: 1 }, { unique: true });

const auditSchema = new Schema({
  user: ref('User'),
  action: String,
  detail: String,
  at: { type: Date, default: Date.now },
}, { collection: 'crm_audit' });
auditSchema.index({ at: -1 });

/**
 * "When this happens, wait, then do that." `startedAt` is the moment it was
 * switched on: nothing that happened before then is ever acted on.
 */
const automationSchema = new Schema({
  name: { type: String, required: true, trim: true },
  on: { type: Boolean, default: false },
  startedAt: { type: Date, default: null },
  trigger: { type: Schema.Types.Mixed, default: {} }, // { type, stage?, small? }
  only: { type: Schema.Types.Mixed, default: {} }, // { program?, campaign? }
  stopOnContact: { type: Boolean, default: true },
  includeOld: { type: Boolean, default: false }, // also people who were leads before it was switched on
  steps: { type: [Schema.Types.Mixed], default: [] }, // [{ wait: minutes, action, ...its own fields }]
  createdBy: ref('User'),
}, { timestamps: true, minimize: false, collection: 'crm_automations' });

// One lead going through one automation. The unique key is what stops the same
// thing being done twice for the same event, however often the timer runs.
const runSchema = new Schema({
  automation: { type: Id, ref: 'Automation', required: true },
  lead: { type: Id, ref: 'Lead', required: true },
  key: { type: String, required: true },
  eventAt: { type: Date, required: true },
  mark: { type: String, default: '' }, // the lead's state after our last step; a change means a person stepped in
  steps: { type: [Schema.Types.Mixed], default: [] }, // as they were when it began, so an edit does not change it half way
  step: { type: Number, default: 0 }, // the next one to do
  status: { type: String, default: 'waiting' }, // waiting | done | stopped
  nextAt: { type: Date, default: null },
  results: { type: [{ _id: false, at: Date, text: String, ok: Boolean }], default: [] },
  at: { type: Date, default: Date.now },
}, { collection: 'crm_automation_runs' });
runSchema.index({ automation: 1, lead: 1, key: 1 }, { unique: true });
runSchema.index({ status: 1, nextAt: 1 });
runSchema.index({ automation: 1, at: -1 });
runSchema.index({ at: -1 });

/**
 * A message journey: boxes joined by lines. `nodes` and `edges` are what is on
 * the canvas; `published` is the copy that runs, so drawing never changes what
 * people are being sent until it is published.
 */
const journeySchema = new Schema({
  name: { type: String, required: true, trim: true },
  status: { type: String, enum: ['draft', 'active', 'paused'], default: 'draft' },
  live: { type: Boolean, default: false }, // false = test mode: everything is worked out, nothing is sent
  startedAt: { type: Date, default: null }, // only what happens after this counts
  publishedAt: { type: Date, default: null },
  nodes: { type: [Schema.Types.Mixed], default: [] }, // { id, type, x, y, data }
  edges: { type: [Schema.Types.Mixed], default: [] }, // { from, port, to }
  event: { type: Schema.Types.Mixed, default: {} }, // { title, startsAt, link }
  options: { type: Schema.Types.Mixed, default: {} }, // { repeat, stopWhenPaid, evenIfOptedOut }
  published: { type: Schema.Types.Mixed, default: null },
  attendance: { type: Schema.Types.Mixed, default: null }, // { event, at, people, matched, error, tryAt }: who came, read from Zoom
  createdBy: ref('User'),
}, { timestamps: true, minimize: false, collection: 'crm_journeys' });

// One person going through one journey.
const journeyRunSchema = new Schema({
  journey: { type: Id, ref: 'Journey', required: true },
  lead: { type: Id, ref: 'Lead', required: true },
  key: { type: String, required: true },
  test: { type: Boolean, default: true },
  campaign: { type: String, default: '' }, // what they signed up for, for {campaign}
  form: { type: String, default: '' }, // the button or form they used, for {form}
  file: { type: String, default: '' }, // the free PDF they asked for, for {resource_link}
  resource: { type: String, default: '' }, // and its name, for {resource}
  link: { type: String, default: '' }, // their own Zoom link
  answer: { type: String, default: '' }, // the last thing they answered, for {answer}
  status: { type: String, default: 'running' }, // running | done | stopped
  at: { type: Date, default: Date.now },
}, { collection: 'crm_journey_runs' });
journeyRunSchema.index({ journey: 1, lead: 1, key: 1 }, { unique: true });
journeyRunSchema.index({ journey: 1, at: -1 });
journeyRunSchema.index({ lead: 1 });

// One person at one box. The unique key means a message box is done once per person, whatever happens.
const journeyStepSchema = new Schema({
  journey: { type: Id, ref: 'Journey', required: true },
  run: { type: Id, ref: 'JourneyRun', required: true },
  lead: { type: Id, ref: 'Lead', required: true },
  node: { type: String, required: true },
  type: { type: String, default: '' },
  status: { type: String, default: 'waiting' }, // waiting | working | done | failed | skipped | stopped
  test: { type: Boolean, default: true },
  arrivedAt: { type: Date, required: true },
  dueAt: { type: Date, required: true },
  at: { type: Date, default: null }, // when it was done
  tries: { type: Number, default: 0 },
  text: { type: String, default: '' }, // what happened, in words
  sent: { type: Schema.Types.Mixed, default: null }, // { to, subject, body, id }
  answer: { type: String, default: null }, // what they tapped or typed, for a box waiting for a reply
}, { collection: 'crm_journey_steps' });
journeyStepSchema.index({ lead: 1, type: 1, status: 1 });
journeyStepSchema.index({ run: 1, node: 1 }, { unique: true });
journeyStepSchema.index({ status: 1, dueAt: 1 });
journeyStepSchema.index({ journey: 1, at: -1 });

// Every message in or out, whatever sent it. This is the chat, and what the results are counted from.
const messageSchema = new Schema({
  lead: { type: Id, ref: 'Lead', required: true },
  dir: { type: String, enum: ['in', 'out'], required: true },
  channel: { type: String, default: 'whatsapp' }, // whatsapp | email
  body: { type: String, default: '' },
  subject: { type: String, default: '' },
  template: { type: String, default: '' },
  buttons: { type: [String], default: undefined },
  media: { type: Schema.Types.Mixed, default: undefined }, // { id, type, name }
  waId: { type: String, default: undefined }, // WhatsApp's own id for it
  status: { type: String, default: 'sending' }, // sending | sent | delivered | read | failed | received
  error: { type: String, default: '' },
  from: { type: Schema.Types.Mixed, default: null }, // { kind: journey | campaign | person, id }: a reply carries what it answers
  user: ref('User'),
  at: { type: Date, default: Date.now },
}, { collection: 'crm_messages' });
messageSchema.index({ lead: 1, at: -1 });
messageSchema.index({ at: -1 });
messageSchema.index({ waId: 1 }, { unique: true, partialFilterExpression: { waId: { $type: 'string' } } });
messageSchema.index({ 'from.id': 1, dir: 1, status: 1 });

// The library: email designs, and the WhatsApp messages Meta has approved.
const templateSchema = new Schema({
  channel: { type: String, enum: ['email', 'whatsapp'], required: true },
  name: { type: String, required: true, trim: true },
  lang: { type: String, default: '' },
  folder: { type: String, default: '' },
  subject: { type: String, default: '' },
  html: { type: String, default: '' },
  body: { type: String, default: '' }, // WhatsApp, with {{1}} {{2}}
  category: { type: String, default: '' }, // MARKETING | UTILITY | AUTHENTICATION
  status: { type: String, default: '' }, // APPROVED | PENDING | REJECTED | PAUSED
  header: { type: String, default: '' }, // IMAGE | VIDEO | DOCUMENT | TEXT
  footer: { type: String, default: '' },
  buttons: { type: [Schema.Types.Mixed], default: [] }, // { type, text, url }
  source: { type: String, default: '' }, // meta | amplifeed | here
  oldId: { type: String, default: '' }, // its id in Amplifeed, while moving over
}, { timestamps: true, collection: 'crm_templates' });
templateSchema.index({ channel: 1, name: 1, lang: 1 }, { unique: true });

/** One message to many people. */
const campaignSchema = new Schema({
  name: { type: String, required: true, trim: true },
  channel: { type: String, enum: ['whatsapp', 'email'], default: 'whatsapp' },
  status: { type: String, enum: ['draft', 'scheduled', 'sending', 'paused', 'done', 'stopped'], default: 'draft' },
  filters: { type: Schema.Types.Mixed, default: {} }, // the same words as the filter bar
  data: { type: Schema.Types.Mixed, default: {} }, // the same shape as a message box in a journey
  options: { type: Schema.Types.Mixed, default: {} }, // { skipPaid, gapDays, perMinute }
  sendAt: { type: Date, default: null },
  total: { type: Number, default: 0 },
  why: { type: String, default: '' }, // why it paused by itself
  guarded: { type: Boolean, default: true }, // stop when many fail; off once a person chose to carry on
  startedAt: { type: Date, default: null },
  finishedAt: { type: Date, default: null },
  createdBy: ref('User'),
}, { timestamps: true, minimize: false, collection: 'crm_campaigns' });
campaignSchema.index({ status: 1, sendAt: 1 });

// The list is fixed when it starts, and the unique key means nobody is sent one campaign twice.
const campaignPersonSchema = new Schema({
  campaign: { type: Id, ref: 'Campaign', required: true },
  lead: { type: Id, ref: 'Lead', required: true },
  status: { type: String, default: 'queued' }, // queued | sending | sent | failed | skipped
  tries: { type: Number, default: 0 },
  text: { type: String, default: '' },
  at: { type: Date, default: null },
}, { collection: 'crm_campaign_people' });
campaignPersonSchema.index({ campaign: 1, lead: 1 }, { unique: true });
campaignPersonSchema.index({ campaign: 1, status: 1 });
campaignPersonSchema.index({ status: 1, at: -1 });

// One-time codes for the websites' forms. Only a hash is kept, and it deletes itself.
const otpSchema = new Schema({
  _id: String,
  to: { type: String, required: true },
  channel: String,
  hash: String,
  ip: String,
  tries: { type: Number, default: 0 },
  used: { type: Boolean, default: false },
  sent: { type: Boolean, default: false },
  at: { type: Date, default: Date.now },
}, { collection: 'crm_otps' });
otpSchema.index({ to: 1, at: -1 });
otpSchema.index({ ip: 1, at: -1 });
otpSchema.index({ at: 1 }, { expireAfterSeconds: 86400 });

// One browser on our website, and the pages it opened. Nobody is named here: it
// belongs to a lead only once a form sent from that browser says so.
const visitorSchema = new Schema({
  _id: String,
  site: String,
  firstAt: { type: Date, default: Date.now },
  lastAt: { type: Date, default: Date.now },
  views: { type: Number, default: 0 },
  from: { type: Schema.Types.Mixed, default: {} }, // the first page: { page, referrer, utm_source, utm_medium, utm_campaign, ad }
  pages: { type: [{ _id: false, at: Date, path: String, title: String, read: Boolean }], default: [] }, // the latest ones
}, { collection: 'crm_visitors' });
visitorSchema.index({ lastAt: 1 }, { expireAfterSeconds: 90 * 86400 });

// Singletons: settings, and the website sync's place marker.
const configSchema = new Schema({ _id: String, value: Schema.Types.Mixed }, { collection: 'crm_config', minimize: false });

const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
export const User = model('User', userSchema);
export const Lead = model('Lead', leadSchema);
export const Activity = model('Activity', activitySchema);
export const Task = model('Task', taskSchema);
export const View = model('View', viewSchema);
export const Notification = model('Notification', notificationSchema);
export const Target = model('Target', targetSchema);
export const Audit = model('Audit', auditSchema);
export const Automation = model('Automation', automationSchema);
export const Run = model('AutomationRun', runSchema);
export const Journey = model('Journey', journeySchema);
export const JourneyRun = model('JourneyRun', journeyRunSchema);
export const JourneyStep = model('JourneyStep', journeyStepSchema);
export const Message = model('Message', messageSchema);
export const Template = model('Template', templateSchema);
export const Campaign = model('Campaign', campaignSchema);
export const CampaignPerson = model('CampaignPerson', campaignPersonSchema);
export const Otp = model('Otp', otpSchema);
export const Visitor = model('Visitor', visitorSchema);
export const Config = model('Config', configSchema);

export const audit = (user, action, detail = '') => Audit.create({ user: user?._id || null, action, detail });
export const notify = (userId, kind, text, lead = null) => (userId ? Notification.create({ user: userId, kind, text, lead }) : null);
