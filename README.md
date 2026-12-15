# Sparoo

**PG life, sorted.** Property management for PG and hostel owners, with an app for every guest.

Property management for PG / hostel / shared-room owners, with a self-service app for their paying guests.
Works in any browser and installs on phones like a normal app (PWA).

## Run it

```bash
npm install
npm start          # http://localhost:3000
npm test           # 15 API tests on a throwaway database
```

Requires Node.js 20+. Data is stored in PostgreSQL: set `DATABASE_URL` to use a real server; without it a built-in Postgres (PGlite) keeps data in the `pgdata/` folder, so nothing needs installing. Uploaded ID documents are stored in the database too.

Demo logins (created on first run on your own computer only; production starts empty — set `SEED_DEMO=true` to get demo data there, or `SEED_DEMO=false` to start empty locally):
- Owner: `owner@demo.com` / `owner123`
- Guests: `guest@demo.com`, `arjun@demo.com`, `karan@demo.com`, … / `guest123`

Delete the `pgdata/` folder to reset the demo data.

Run the tests against a real Postgres server with `TEST_DATABASE_URL=postgres://…/pgm_test npm test` (the database name must contain "test" — it is wiped).

## Features

### Owner
| Area | What it does |
|---|---|
| Dashboard | Occupancy, collected / pending / overdue, profit this month, payments to verify, complaints, tomorrow's meal headcount, visitors, upcoming move-outs |
| Properties & rooms | Rooms with sharing capacity and per-bed rent; per-property settings for rent due day, auto-billing, late fees, electricity rate, notice period, house rules |
| Guests | Add a guest to a bed (creates their login, shareable on WhatsApp), change room, edit rent, add one-off charges, view/print agreement, KYC & signature status |
| Leads & bookings | Enquiry pipeline (new → contacted → visit → booked / lost) from walk-ins, calls and your public page; one click turns a lead into a guest, with a booking advance deducted from the first bill |
| Public listing page | Per property: photos, amenities, rooms with live free-bed counts, enquiry form (spam-protected), call / WhatsApp buttons — share the link anywhere |
| Renewals | Agreement end dates, alerts 30 days ahead, renew with new rent; the guest re-signs |
| Move-out | Settlement calculator: deposit − deductions − unpaid dues = refund (or amount still owed); unpaid bills can be adjusted from the deposit |
| Rent & bills | Itemised bills (rent, electricity, late fees, other charges), auto-generated on the 1st, confirm/reject UPI claims, record cash, WhatsApp reminder, waive charges |
| Meal plans | Monthly food / mess charge per guest, added to every rent bill automatically |
| Electricity | Enter room meter readings; units × rate is split equally among the room's guests and added to their bills |
| Late fees | Flat or per-day, with grace days and an optional cap, recalculated daily |
| Reminders | Automatic: 3 days before due, on the due date, then every 3 days while overdue |
| Documents (KYC) | Review guests' ID uploads, verify or reject with a reason |
| Visitors | Gate log: check in pre-registered visitors, log walk-ins, check out |
| Attendance & outpass | Guests request leave or a late outpass; approval marks leave on the roll call and cancels their meals; daily roll call |
| Tasks & maintenance | Assign jobs to staff, turn complaints into tasks (done → complaint resolved), repeating jobs like AC servicing every 90 days |
| Food | Weekly menu editor; per-meal headcount from guests' skip choices |
| Staff | Staff list and payroll; paying salary records an expense |
| Team access | Give a manager, warden, accountant or guard their own login limited to chosen sections; money is hidden from those without billing access |
| Your brand | Business name, logo and colour in the guest/team app and on listing pages |
| Expenses | Categorised expenses per property |
| Reports | Income vs expenses chart, profit & margin, collection rate, expense and income breakdowns, dues aging, top defaulters, CSV export |
| Feedback | Monthly guest ratings (overall, food, cleanliness, staff, WiFi) and complaint-resolution ratings, with averages and time-to-resolve |
| Accountant export | Bills (line by line), payments received and expenses for any date range as CSV (Excel, Tally, Zoho Books) |
| Notices | Announcements per property; every guest is notified |

### Guest
| Area | What it does |
|---|---|
| My stay | Amount due, today's menu, room & roommates, owner contact, notices, to-do (upload ID, sign agreement) |
| Rent & bills | Itemised bills; pay online (Razorpay) or by UPI app + transaction ID; printable receipts |
| Food | Weekly menu; untick meals to skip (from tomorrow, up to 14 days ahead) |
| Complaints | Raise and track requests, see owner replies, rate how it was handled |
| Leave & outpass | Request leave or a late outpass; approved leave cancels meals automatically |
| Feedback | Rate the month: overall, food, cleanliness, staff, WiFi |
| Visitors | Pre-register visitors; get notified when they arrive |
| Documents | Upload ID proof (photo/PDF, also straight from the camera), read and e-sign the rental agreement, give / withdraw notice to vacate |
| Notifications | In-app bell, plus email / SMS / WhatsApp when configured |

## Optional integrations

Everything works without these. Copy `.env.example` to `.env` (or set the variables in your hosting dashboard) to switch them on.

| Feature | Variables | Notes |
|---|---|---|
| Online payments (Razorpay) | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Add a webhook in the Razorpay dashboard pointing to `https://YOUR-DOMAIN/api/webhooks/razorpay` for the `payment.captured` event, so payments are confirmed even if the guest closes the page. Use test keys first. |
| Email (recommended on Render) | `BREVO_API_KEY`, `MAIL_FROM`, optional `MAIL_FROM_NAME` | Brevo free plan (300 emails/day), sent over HTTPS — works on hosts that block SMTP ports. `MAIL_FROM` must be a sender verified in Brevo |
| Email (alternative) | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Any SMTP provider (Gmail app password, Zoho, SES…) |
| SMS | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Sending SMS to Indian numbers requires DLT registration with your provider |
| WhatsApp | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_TEMPLATE` | Meta WhatsApp Cloud API. Business-initiated messages need an approved template with one body variable `{{1}}`; set its name in `WHATSAPP_TEMPLATE` |

Load a `.env` file with: `node --env-file=.env server.js`

### Accounts and security

- **Forgot password:** owners get a one-time reset link by email (valid 30 minutes; needs email set up above). Guests and staff ask their owner, who can reset their password from Guests → Manage or Staff → App login.
- `APP_URL` (e.g. `https://pg-manager-75xk.onrender.com`) — used to build reset links; set it in production.
- `SUPPORT_CONTACT` — optional phone/email shown to owners on the forgot-password screen when email is off.
- `SESSION_DAYS` — how long a login lasts (default 60). Changing or resetting a password logs out other devices.
- Login, sign-up and reset are rate limited; all API input is size- and date-checked; security headers are set.

## Structure

```
server.js            Express app wiring
db.js                Postgres schema, query layer (pg or PGlite) + password hashing
lib/billing.js       Invoices, charges, electricity, late fees, reminders
lib/notify.js        In-app + email/SMS/WhatsApp notifications
lib/payments.js      Razorpay orders and signature checks
lib/scheduler.js     Hourly jobs (auto-billing, late fees, reminders) — all idempotent
lib/access.js        Auth middleware + ownership checks
lib/seed.js          Demo data
routes/common.js     Login, notifications, agreements, document files, webhook
routes/owner.js      Owner API
routes/guest.js      Guest API
public/              Front end (vanilla JS, no build step), service worker, manifest, icons
test/api.test.js     API tests
```

## Deploying

All data, including guests' ID documents, lives in PostgreSQL, so the app itself keeps nothing on disk and can run on free hosting.

### Free: Render + Neon (what this repo is set up for)
1. **Database** — sign up at [neon.tech](https://neon.tech) (free), create a project (region: Singapore / Mumbai if offered),
   and copy the connection string from **Connect** (starts with `postgres://`, ends with `?sslmode=require`).
2. **App** — in Render: **New → Blueprint**, pick this repo, **Apply**. (Or for an existing service: **Environment → Add variable**.)
3. Add the environment variable **`DATABASE_URL`** = the Neon connection string, and save. Render redeploys; the tables are created automatically.
4. Open the `*.onrender.com` link and click **Register as owner**.
5. **Keep it awake (recommended)** — free Render apps sleep after ~15 idle minutes and take ~50 s to wake. Create a free monitor at
   [cron-job.org](https://cron-job.org) or [UptimeRobot](https://uptimerobot.com) that opens `https://YOUR-APP.onrender.com/api/health`
   every 10 minutes. This also lets auto-billing, late fees and reminders run on time (missed reminders are caught up on wake either way).

Free-tier limits to keep in mind: Neon's free storage is enough for many properties, but thousands of large ID scans will eventually fill it.

### Paid / other hosts
Any host that runs Docker works. Set `DATABASE_URL` to any PostgreSQL (Neon, Supabase, Render Postgres, your own).
Without `DATABASE_URL` the app keeps a local database in `DATA_DIR` (`/data` in Docker) — then a persistent disk/volume must be mounted there.

```bash
docker build -t pg-manager .
docker run -d --restart unless-stopped -p 3000:3000 -e DATABASE_URL=postgres://… pg-manager
```

**Production settings:** the Docker image runs with `NODE_ENV=production` and `TZ=Asia/Kolkata`, and never creates the demo accounts
(their passwords are public in this README) unless `SEED_DEMO=true`. Set `TRUST_PROXY=1` behind a hosting proxy.
**Backups:** Neon keeps point-in-time history; for other Postgres use `pg_dump`. Health check: `GET /api/health`.

## Not done yet

- **Aadhaar e-KYC / Zoho Sign e-signatures** — need an account with a licensed provider (e.g. Digio, Surepass, Zoho Sign). Today guests upload ID and sign by drawing on screen (name, time and IP are recorded).
- **Smart electricity meters** — hardware integration; meter readings are entered manually today.
- Native Android/iOS store apps (the installable web app covers phones today).
