# Menler CRM

Sales tracking for menler: leads come in from menler.in, an admin assigns them, salespeople call and update them, and reports show what worked.

## Logins

| Role | Sees | Can do |
|---|---|---|
| Admin | Everything | Assign, add people, settings, import, export, delete |
| Manager | Own team, plus leads nobody has | Assign within the team, set targets |
| Sales | Only leads assigned to them | Call, message, note, follow up, change stage |

Everybody gets their own login. An admin adds people under **Team**; the temporary password is shown once, and the person sets their own at first sign-in. The limits are enforced by the server, not only hidden on screen.

## How it fits together

- `server/` is the API (Express, MongoDB). It also serves the built screens, so production is one service at one address.
- `client/` is the screens (React, Vite).
- It uses the **same database as menler.in** but writes only `crm_*` collections. The website's `leads` and `orders` are read every 30 seconds and never changed (`server/lib/sync.js`).
- The same phone or email is one person, however often they sign up.
- A paid course moves the lead to Won by itself. A ₹99 workshop does not.
- The first run brings in the whole history without notifying anybody.
- Other forms can send leads to the private address under Settings, Lead sources.

## Automations

An admin makes these under **Automations**: when something happens, wait, then set a follow-up, send an alert, change the stage, reassign or tag. Four ready-made ones are added, switched off.

- Checked every minute by the server (`server/lib/automations.js`), from what is saved on each lead. A restart loses nothing.
- Only things that happen after an automation is switched on count, and only for new leads unless it is told otherwise. Imported files are never "new".
- A course payment, or a won, closed or invalid lead, ends every automation for that person.
- The same event is never acted on twice, one automation touches a lead at most 3 times a week, and anything more than 2 days late is skipped.
- They do not send anything to leads. Journeys do.

### Messages to leads (journeys)

A canvas of boxes: a trigger (someone registers, pays, moves stage…), then Zoom, WhatsApp, email, waits and yes/no branches. Code: `server/lib/journeys.js` (engine), `channels.js` (sending).

- A journey is published in **test mode** (works everything out on real registrations, sends nothing) or to **send for real**.
- Only things that happen after publishing count. A box is done once per person, and a message whose sending was cut off is never repeated.
- Reminders are counted from the event's date. Changing the date and publishing again moves the reminders of people already waiting.
- WhatsApp can only start a chat with a template approved by Meta. The blanks are sent in the order they appear in the text.
- Delivered, read and replied come from Meta's webhook. Without it, "sent" means the service accepted it.
- "Wait for a reply" needs the webhook too.
- Each service is off until its keys are set on the server. See `server/.env.example`.

### Messages: inbox, campaigns, templates, results

- **Inbox** (`server/lib/inbox.js`): WhatsApp replies land on the lead. Free text works for 24 hours after they write; after that only an approved template. Salespeople see their own leads' chats, admins see all and the other tabs.
- **Campaigns** (`campaigns.js`): one message to everyone a filter finds. People who opted out are always left out, nothing goes out between 9 pm and 8 am, and it pauses itself if 4 in 10 fail. Email campaigns need Brevo or Resend.
- **Templates** (`templates.js`): WhatsApp ones are read from Meta, emails are kept here.
- **Own fields** (Settings): extra fields on a lead, usable in filters, conditions and messages.
- **Moving from Amplifeed** (Settings, Import; `amplifeed.js`): takes the saved journeys, templates, fields and filters. Journeys arrive as drafts. Never commit those files here.
- **Codes for website forms** (`routes/otp.js`): by text through MSG91 in India, on WhatsApp elsewhere, by email for an email address. Each is off until its keys are set.
- **Website forms** (Automations): every form people used in the last 90 days and the journey that answers it. A form with a new name shows as answered by nothing.
- **Page visits** (`routes/track.js`): a script on the website notes the pages a browser opens, with no name or address. They show on a lead once a form from that browser carries `visitor_id`. Kept 90 days.

Everything that sends:

- `AUTOMATIONS=off` stops them on a server.

## Run it here

```
cd server && npm install && npm run demo   # fills a LOCAL database with invented people
MONGODB_URI=mongodb://127.0.0.1:27017/menler_crm_demo npm start
cd client && npm install && npm run dev    # http://localhost:5175
```

Demo logins: `admin@`, `manager@`, `sales1@`, `sales2@`, `sales3@demo.menler`, password `menler123`.

Tests: `cd server && npm test` (needs MongoDB on this computer; uses its own throwaway database).

## Going live

1. Create the Render service from `render.yaml` and set `MONGODB_URI`.
2. Point `crm.menler.in` at it.
3. Make the first admin: in `server/`, with the live `MONGODB_URI`, run `node scripts/createAdmin.mjs "Full Name" email`.
4. Add the team under Team, using the same names as in Amplifeed.
5. Settings, Import: bring in the Amplifeed CSV, so stages and owners carry over.

## Not included

Bulk WhatsApp or email campaigns, a shared inbox and call recording. The website's OTP messages still go through Amplifeed, so keep that account until they are moved.
