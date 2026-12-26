import 'dotenv/config';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { secret } from './lib/auth.js';
import { startSync } from './lib/sync.js';
import { startAutomations } from './lib/automations.js';
import { startJourneys } from './lib/journeys.js';
import { startCampaigns } from './lib/campaigns.js';

const port = Number(process.env.PORT || 4200);

try {
  secret(); // refuses to start in production without a real one
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set.');
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.name} on ${mongoose.connection.host}`);
} catch (err) {
  console.error('Could not start:', err.message);
  process.exit(1);
}

const server = createApp().listen(port, () => console.log(`Menler CRM on http://localhost:${port}`));
if (process.env.WEBSITE_SYNC !== 'off') startSync();
if (process.env.AUTOMATIONS !== 'off') { startAutomations(); startJourneys(); startCampaigns(); }

process.on('unhandledRejection', (err) => console.error('[unhandled]', err));
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => mongoose.disconnect().finally(() => process.exit(0)));
    server.closeIdleConnections();
    setTimeout(() => process.exit(1), 20_000).unref();
  });
}
