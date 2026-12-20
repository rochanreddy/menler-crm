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
