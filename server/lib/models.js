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
export const Config = model('Config', configSchema);

export const audit = (user, action, detail = '') => Audit.create({ user: user?._id || null, action, detail });
export const notify = (userId, kind, text, lead = null) => (userId ? Notification.create({ user: userId, kind, text, lead }) : null);
