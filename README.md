# Subscription Minder

Track everything that **renews** (streaming, software, memberships, insurance, domains) or **expires** (passports, driving licences, credit cards, warranties, vehicle registration). You choose how far ahead to be warned and how often, and the reminders come by **push notification** and/or **email**. The dashboard shows each service's **logo**, found automatically from the web.

It is one app that works as a **website** and installs on your **phone** as a Progressive Web App (PWA): no app store needed.

## Lite version (`docs/`)

`docs/` holds a standalone, no-server version for GitHub Pages: one HTML file plus an offline service worker.

- **Your list stays on your device.** It's saved in the browser's storage and never sent anywhere.
- **Reminders go through your phone's calendar.** Each item can be added to Apple or Google Calendar with alerts at the lead times you choose. "Add all to calendar" exports everything at once.
- **A Savings tab** for fixed-term savings accounts: bank, current amount, currency, rate (AER or net) and maturity date. It has a summary chart (totals by currency, and a maturity ladder) and its own timeline. Currencies are never added together; a separate, approximate USD-equivalent total is shown for comparison. Savings data never leaves the device: no logo lookups, and calendar events show only the bank name.
- **Back up and restore** the list as a JSON file. Backups include savings accounts.
- **Optional Google Calendar sync.** Connect a Google account and pick a calendar, and the app keeps that calendar in step: events are created, updated and removed as you edit, renew or delete items. It uses Google's client-side OAuth flow, so there's no server; the access token stays on the device. Setup needs your own OAuth client ID (Web application, with `https://carlymav.github.io` as the JavaScript origin and `https://carlymav.github.io/subscription-minder/` as the redirect URI). The in-app setup card walks through it.

To publish it: in the repo go to **Settings → Pages → Deploy from a branch**, then pick this branch and the `/docs` folder. On iPhone, open the site in Safari and use **Add to Home Screen** *before* adding items. A home-screen app keeps its own storage, separate from Safari's.

## Features

- **Dashboard**: what needs attention, what's due in the next 30 days / 6 months / later. Monthly and yearly spend, split by currency. Filters and search.
- **Renewals vs expiries**: auto-renewing items move to their next date by themselves. Expiring items stay flagged until you click **Renewed — set new date**.
- **Your own reminder rules for each item**, e.g. *"start 9 months before, repeat every 30 days"* plus *"1 month before, every 7 days"*, each sent by push, email or both. Every category comes with sensible defaults (passports warn 9 months ahead, because many countries require 6 months of validity).
- **Daily digest**: reminders go out once a day at the hour you choose, in your time zone. Several items due on the same day arrive as one message, not a flood.
- **Logos** are tried in this order:
  1. the site's own `apple-touch-icon` / `<link rel=icon sizes=…>`
  2. `/apple-touch-icon.png`
  3. Google's favicon service
  4. DuckDuckGo's icon service

  The first one that's big enough is cached on the server. You can also paste your own logo URL. Items without a website (like a passport) get an emoji or initials avatar.
- **Autocomplete** for about 70 popular services fills in the website, category and billing cycle.
- **Works offline**: you can still view the dashboard with no connection. **Export** your data to JSON at any time. Multiple accounts are supported (for family members), and you can close sign-ups.

## Running it

Needs Node.js 22.13 or newer. It uses the built-in `node:sqlite`, so there are no native modules to compile.

```bash
npm install
npm start            # http://localhost:3000
npm test
```

Or with Docker:

```bash
cp .env.example .env   # edit it
docker compose up -d
```

Then open the app and create your account. Once you've signed up, set `ALLOW_SIGNUP=false` so nobody else can.

### Configuration (`.env`)

| Variable | Purpose |
|---|---|
| `APP_URL` | Public URL, used in email links |
| `SMTP_URL` | e.g. `smtps://user:pass@smtp.resend.com:465`. If empty, emails are printed to the log |
| `MAIL_FROM` | Sender address |
| `VAPID_SUBJECT` | `mailto:` contact for Web Push. Keys are auto-generated on first run |
| `ALLOW_SIGNUP` | `false` to close registration |
| `TRUST_PROXY` | `true` behind a reverse proxy or PaaS (sets `Secure` cookies) |
| `DATABASE_PATH` | SQLite file location |

### Hosting

Push notifications only work over **HTTPS**. Some easy options:

- **Fly.io / Railway / Render**: deploy the Dockerfile, attach a volume at `/data`, and set `TRUST_PROXY=true`.
- **A home server or VPS**: run `docker compose`, with Caddy or Cloudflare Tunnel in front for HTTPS.

### Getting push notifications on your phone

- **Android (Chrome)**: open the site, then go to **Settings → Enable push on this device**. Chrome will also offer to install it.
- **iPhone/iPad (iOS 16.4+)**: open the site in Safari, then tap **Share → Add to Home Screen**. Open it *from the home screen* and enable push in Settings. Apple only allows web push for installed web apps.
- **Desktop**: works in Chrome, Edge, Firefox and Safari.

Turn push on for each device separately. Use **Send test push** to check it works.

## How reminders work

Each rule is a pair of numbers: **lead days** and **repeat days**. The rule starts lead days before the date and fires once. If repeat days is more than 0, it fires again every repeat days until the date. For example, `30 / 7` gives reminders at 30, 23, 16, 9 and 2 days before.

The server checks every 5 minutes. Each user is processed once per day, after their chosen hour. It remembers what it has already sent for each rule and date, so restarts and edits don't send duplicates. If the server was down when a window opened, the reminder goes out on the next run.

## Project layout

```
server/
  index.js      entry point & config
  app.js        HTTP API (auth, items, push, logos, export)
  schedule.js   date maths, roll-forward, "which reminders are due" (pure, tested)
  notifier.js   daily scheduler & digest messages
  channels.js   Web Push + email delivery
  logos.js      logo discovery, image sniffing, SSRF protection, cache
  catalog.js    categories, default rules, known services
  db.js         SQLite schema
public/         the PWA (vanilla JS, no build step) + service worker
test/           node:test suites
```

## Ideas for next steps

- A calendar feed (ICS), so dates show up in Google or Apple Calendar
- Default reminder rules per category that you can edit
- Currency conversion for a single spend total
- Importing from bank statements or email receipts
- Wrapping it in Capacitor if you want it in the App Store or Play Store
