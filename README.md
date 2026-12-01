# PG Manager

Property management for PG / hostel / shared-room owners, with a self-service app for their paying guests.
Works in any browser and installs on phones like a normal app (PWA).

## Run it

```bash
npm install
npm start          # http://localhost:3000
npm test           # 15 API tests on a throwaway database
```

Requires Node.js 22.13+ (uses the built-in `node:sqlite`; data lives in `pg.db`, uploaded ID documents in `uploads/`).

Demo logins (created on first run on your own computer only; production starts empty — set `SEED_DEMO=true` to get demo data there, or `SEED_DEMO=false` to start empty locally):
- Owner: `owner@demo.com` / `owner123`
- Guests: `guest@demo.com`, `arjun@demo.com`, `karan@demo.com`, … / `guest123`

Delete `pg.db` to reset the demo data.

## Features

### Owner
| Area | What it does |
|---|---|
| Dashboard | Occupancy, collected / pending / overdue, profit this month, payments to verify, complaints, tomorrow's meal headcount, visitors, upcoming move-outs |
| Properties & rooms | Rooms with sharing capacity and per-bed rent; per-property settings for rent due day, auto-billing, late fees, electricity rate, notice period, house rules |
| Guests | Add a guest to a bed (creates their login, shareable on WhatsApp), change room, edit rent, add one-off charges, view/print agreement, KYC & signature status |
| Move-out | Settlement calculator: deposit − deductions − unpaid dues = refund (or amount still owed); unpaid bills can be adjusted from the deposit |
| Rent & bills | Itemised bills (rent, electricity, late fees, other charges), auto-generated on the 1st, confirm/reject UPI claims, record cash, WhatsApp reminder, waive charges |
| Electricity | Enter room meter readings; units × rate is split equally among the room's guests and added to their bills |
| Late fees | Flat or per-day, with grace days and an optional cap, recalculated daily |
| Reminders | Automatic: 3 days before due, on the due date, then every 3 days while overdue |
| Documents (KYC) | Review guests' ID uploads, verify or reject with a reason |
| Visitors | Gate log: check in pre-registered visitors, log walk-ins, check out |
| Food | Weekly menu editor; per-meal headcount from guests' skip choices |
| Staff | Staff list and payroll; paying salary records an expense |
| Expenses | Categorised expenses per property |
| Reports | Income vs expenses chart, profit & margin, collection rate, expense and income breakdowns, dues aging, top defaulters, CSV export |
| Notices | Announcements per property; every guest is notified |

### Guest
| Area | What it does |
|---|---|
| My stay | Amount due, today's menu, room & roommates, owner contact, notices, to-do (upload ID, sign agreement) |
| Rent & bills | Itemised bills; pay online (Razorpay) or by UPI app + transaction ID; printable receipts |
| Food | Weekly menu; untick meals to skip (from tomorrow, up to 14 days ahead) |
| Complaints | Raise and track requests, see owner replies |
| Visitors | Pre-register visitors; get notified when they arrive |
| Documents | Upload ID proof (photo/PDF, also straight from the camera), read and e-sign the rental agreement, give / withdraw notice to vacate |
| Notifications | In-app bell, plus email / SMS / WhatsApp when configured |

## Optional integrations

Everything works without these. Copy `.env.example` to `.env` (or set the variables in your hosting dashboard) to switch them on.

| Feature | Variables | Notes |
|---|---|---|
| Online payments (Razorpay) | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Add a webhook in the Razorpay dashboard pointing to `https://YOUR-DOMAIN/api/webhooks/razorpay` for the `payment.captured` event, so payments are confirmed even if the guest closes the page. Use test keys first. |
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Any SMTP provider (Gmail app password, Zoho, SES, Brevo…) |
| SMS | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Sending SMS to Indian numbers requires DLT registration with your provider |
| WhatsApp | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_TEMPLATE` | Meta WhatsApp Cloud API. Business-initiated messages need an approved template with one body variable `{{1}}`; set its name in `WHATSAPP_TEMPLATE` |

Load a `.env` file with: `node --env-file=.env server.js`

## Structure

```
server.js            Express app wiring
db.js                SQLite schema + password hashing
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

The app needs **a persistent disk**: the database and guests' ID documents are files. Without one, every redeploy wipes all data.

### Render (one click, uses `render.yaml`)
1. Push this repo to GitHub.
2. In Render: **New → Blueprint**, pick the repo, click **Apply**.
   It creates a Docker web service with a 1 GB disk at `/data` (disks need a paid instance).
3. Open the `*.onrender.com` URL, click **Register as owner**, and set up your property.
4. Optional: add Razorpay / SMTP keys under the service's **Environment** tab.

### Railway
1. **New project → Deploy from GitHub repo** (it uses the `Dockerfile`).
2. Service → **Settings → Volumes → Add volume**, mount path `/data`.
3. **Variables**: `SEED_DEMO=false`, `TRUST_PROXY=1`. Then **Settings → Networking → Generate domain**.

### Any VPS with Docker
```bash
docker build -t pg-manager .
docker run -d --restart unless-stopped -p 3000:3000 -v pg-data:/data -e SEED_DEMO=false pg-manager
```
Put it behind HTTPS (Caddy or nginx + Let's Encrypt). HTTPS is required for installing the phone app and for Razorpay.

**Settings for production:** the Docker image starts with no demo accounts (their passwords are public in this README). Set `TRUST_PROXY=1` when running behind a hosting proxy.
**Backups:** copy `/data` (the `pg.db*` files and `uploads/`) regularly. Health check: `GET /api/health`.

## Not done yet

- **Postgres / multiple servers.** SQLite comfortably handles one server with many properties and thousands of guests.
  Moving to Postgres is only needed to run several app servers at once; it means making every query async and is best done when that need is real.
- Native Android/iOS store apps (the installable web app covers phones today).
