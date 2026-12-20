// Makes the first admin:  node scripts/createAdmin.mjs "Full Name" name@menler.in
// Prints a temporary password once; the person sets their own when they sign in.
// Everyone else is added from the Team page.
import 'dotenv/config';
import mongoose from 'mongoose';
import { User } from '../lib/models.js';
import { hashPassword, tempPassword } from '../lib/auth.js';
import { emailKey } from '../lib/util.js';

const [name, rawEmail] = process.argv.slice(2);
const email = emailKey(rawEmail);
if (!name || !email) {
  console.error('Usage: node scripts/createAdmin.mjs "Full Name" name@menler.in');
  process.exit(1);
}
await mongoose.connect(process.env.MONGODB_URI);
if (await User.exists({ email })) {
  console.error(`${email} already has an account.`);
} else {
  const password = tempPassword();
  await User.create({ name, email, role: 'admin', passwordHash: await hashPassword(password) });
  console.log(`Admin made in "${mongoose.connection.name}".\n  Email:    ${email}\n  Password: ${password}  (temporary)`);
}
await mongoose.disconnect();
