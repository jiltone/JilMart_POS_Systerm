# 🛒 JilMart Supermarket POS System

A high-performance, full-featured **Point of Sale system** built for JilMart Supermarket. Designed for fast retail checkout workflows with real-time inventory management, barcode scanner integration, multi-payment support, and a clean modern UI.

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3-003B57?logo=sqlite&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-green)

---

## 📸 Screenshots

### Dashboad Screen
![JilMart POS Dashboad Screen](screenshots/dashboad.png)

> **3-panel layout** — Left: navigation sidebar with cashier info · Center: live cart table · Right: total, product search, quick keys, and payment buttons

| Sales Reports | Inventory Management |
|---|---|
| Daily/Weekly/Monthly charts (Chart.js) | Product CRUD with low stock alerts |

---

## ✨ Features

### 🖥️ Checkout (Main POS)
- **3-panel layout** — Sidebar nav / Active cart / Total + payment panel
- **Barcode scanner** — Plug-and-play HID keyboard scanner support (instant product lookup)
- **Live product search** — Debounced search by name or barcode with dropdown results
- **Cart management** — Add, remove, adjust quantities, per-item discounts
- **Global discount** — Apply % discount across the whole transaction
- **Quick Keys panel** — Configurable buttons for common items (produce, bags, etc.)
- **Receipt generation** — Monospace receipt formatted for 80mm thermal printers

### 🔐 Security & Control
- **Server-side login** — every API call needs a session token; nothing works without a PIN login
- **Hashed PINs** (scrypt) — PINs are never stored in plain text; 5 wrong PINs locks that user for 2 minutes
- **Roles** — Cashier (sell, returns with approval) · Supervisor (products, stock, reports, approvals) · Admin (users, settings, audit, backups)
- **Server-calculated prices** — the till only sends *what* is bought; prices, discounts, VAT and change are worked out on the server
- **Supervisor approval** — discounts above the cashier limit, refunds and voids need a supervisor PIN at the till
- **Stock protection** — sales can't take stock below zero (configurable); two tills can't oversell the same item
- **No double charging** — a repeated click or network retry returns the same sale instead of charging twice
- **Audit log** — logins, price/stock changes, refunds, voids, discounts and setting changes, with who and when

### 🕐 Shifts & Cash Drawer
- Cashier opens a shift with the **opening float** before selling
- **Close Shift** asks for the counted cash, then prints a **Z-report**: sales, discounts, VAT, refunds, voids,
  cash/card/mobile totals, expected vs counted cash and **over/short**

### ↩ Returns, Voids & Reprints (`F8`)
- Scan or type a receipt number to find the sale
- **Refund** some or all items (cash/card/mobile), optionally putting them back in stock — prints a refund slip
- **Void** a whole sale from a still-open shift (stock is restored)
- **Reprint** any receipt as a marked copy

### 💾 Backups
- Automatic **daily backup** while the shop is open (kept 30 days), plus **Back up now** in Settings
- Set `BACKUP_DIR` to a second drive or a Google Drive folder so a disk failure can't lose your data
- **☁️ Cloud backup** (Settings → Backups): every backup is compressed, locked with your own backup password (AES-256) and uploaded to S3-compatible storage — Cloudflare R2, Backblaze B2 (both free up to 10 GB), AWS S3 or Wasabi. The storage company only sees scrambled data.
  - Uploads right after each daily backup and after **Back up now**; a failed upload is retried every hour
  - Keeps cloud copies for 30 days (changeable), never fewer than the newest 7
  - **Warning** in the Owner view, and a daily SMS to the owner, if no cloud backup has worked for 2 days
  - **Restore**: Settings → Backups → ⬇ Download (unlocked for you) → in the app press Ctrl+Shift+S → Main computer → *Use existing data…* → pick the file
  - ⚠️ Write the backup password down and keep it outside the shop. Without it the cloud backups cannot be opened by anyone.

#### Setting up Cloudflare R2 (free)
1. Sign up at cloudflare.com → **R2** → **Create bucket** (e.g. `jilmart-backups`).
2. **R2 → Manage API tokens → Create API token**: permission *Object Read & Write*, only this bucket. Copy the *Access Key ID*, *Secret Access Key* and the *S3 endpoint* (`https://<account-id>.r2.cloudflarestorage.com`).
3. In JilMart: Settings → Backups → fill them in, choose a backup password, **Save & test connection**, then turn Cloud backup **On**.

### 🌐 Multi-Till & Offline
- **Live sync** — stock, products, quick keys and settings update on every till instantly; the Reports dashboard updates live as sales happen
- **Keeps selling offline** — each till keeps a copy of the product list. If the server goes down, scanning and selling continue;
  sales get an `OFF-<till>-<date>-<no>` receipt number and are uploaded automatically when the server is back
- **Connection light** in the top bar: ● Online / ● Offline · N waiting / ↻ Uploading
- A shift can't be closed while offline sales are still waiting to upload

### 🖨️ Printing, Cash Drawer & Customer Display
- **Three ways to print** (chosen per till in **⚙ Till**):
  - *Windows printer* — prints silently (no dialog) when the till is opened with the launcher; the drawer opens via the printer driver
  - *Network printer* — Ethernet/Wi-Fi ESC/POS printer (IP:9100), sent by the server
  - *USB / COM printer* — sent straight from the browser (Web Serial)
- Direct printing adds a **scannable barcode** of the receipt number (scan it in Returns), **auto-cut**, and **opens the cash drawer** on cash sales
- **No-sale drawer opening** needs a supervisor PIN and is logged
- **Customer display** — a second screen showing items, total and change, with a welcome message between sales
- **Hold / Recall** (`F9` / `F10`) — park a cart while a customer fetches something, serve the next customer, then bring it back

### ⚖️ Weighed Items & Scale Labels
- Mark a product **Sold by weight** — the till asks for the weight (or reads it from a USB/COM scale) and prices per kg
- **Label-printing scale barcodes** (`20 PPPPP WWWWW C`): give the product its scale **PLU**; scanning the label adds the
  right product with the weight (or price) printed on it. Prefix, PLU length and weight/price format are set in Settings
- Stock, returns and reports all work in kg (3 decimals)

### 📦 Pack Sizes
- Give a box or case its **own barcode** (e.g. *6-pack*, *Case of 24*) with an optional pack price
- Scanning it sells the pack and takes the right number of units from stock

### 🏷️ Promotions
- **% off**, **special price**, **Buy N get M free** (cheapest goes free), **N for LKR X** bundles
- For chosen products, a whole category, or everything; with start/end dates, weekdays and **happy-hour** times
- Applied automatically at every till by one shared pricing engine (`packages/shared/pricing.js`) that runs on both the
  server and the till — so the screen, the receipt and the server always agree, **even offline**
- Receipts show each offer and a **"YOU SAVED"** line; the customer display shows savings too

### 👥 Customers & Loyalty
- Find or sign up a customer at the till by **phone number**; earn points on every sale (default 1 point per LKR 100)
- Spend points as money off (default 1 point = LKR 1, from 100 points); voids and returns take points back
- **Customers** page: history, points corrections (logged), CSV export

### 📒 Customer Credit Accounts ("the book")
- Give a regular customer a **credit limit** (Customers → Open → Credit limit). 0 = can't buy on account
- At the till: add the customer, then **📒 On account** puts the whole bill on their account, or **Split** puts part of it on account
- Going **over the limit** needs a supervisor PIN (logged). Selling on account needs the server (not while offline)
- **Receive payment** at the till or in Customers (cash, card or mobile) — prints a payment slip; cash payments are counted in the drawer and the Z-report
- Returns can go **back on the account**; voiding an on-account sale takes it off
- **± Adjust / opening balance** to bring across what customers already owe in the paper book (supervisors, logged)
- **Statement** for any dates (A4, ready to print), **SMS reminder** of the balance, **overdue** after the customer's "pay within" days
- Customers → **Owe money** tab and totals; the Owner view warns about overdue accounts

### 📦 Wholesale Prices
- Up to 5 **quantity prices** per product (Products → ✏️ → *Wholesale prices*), e.g. 12+ at LKR 90 instead of 100
- The till switches to the cheaper price as soon as the quantity is reached and marks the line **📦 Wholesale price**;
  the receipt shows the normal price next to it. Works offline too (same price engine on the till and the server)
- Promotions are worked out on top of the wholesale price; refunds give back what was actually paid

### 🏷 Shelf Price Labels
- Products → **🏷 Shelf labels**: print labels for products whose **price changed since** a date, a whole
  **category**, or products you **choose**
- Each label has the name, a big price, the unit, any wholesale prices and the barcode
- A4 sheets of 24 (3 × 8), 10 (2 × 5) or 40 (4 × 10) labels; the default size is in Settings → Store

### 🎁 Gift Vouchers
- Sell at the till (**🎁 Voucher**) for cash, card or mobile, or **give one free** (needs a supervisor, logged)
- Each voucher has a 13-digit code starting **29** and prints with its **barcode**; valid for 365 days by default (Settings → Store)
- **Scan the voucher** at the till to pay all or part of a bill; whatever is left stays on the voucher for next time
- Voucher sales are **not counted as sales** (the money is owed to the holder until spent); cash for vouchers is
  counted in the drawer, and the Z-report shows vouchers sold and spent
- Promotions → **🎁 Gift vouchers**: what is still to be spent, each voucher's history, reprint, cancel (lost / stolen)
- Paying with a voucher needs the server (not while offline); voiding the sale puts the money back on the voucher

### ↩ Returns to Suppliers
- Purchasing → **Returns to suppliers** → *New return*: choose the supplier, the products, the batch (or oldest first),
  quantity, cost and reason (damaged, expired, wrong item…)
- Saving takes the goods **off stock straight away** and the supplier then **owes you** the value at cost
  (shown in the Suppliers list); print a **goods return note** for the supplier to sign
- When the credit note, refund or replacement comes, **Mark settled** with its number

### 🏛 IRD Tax Invoices (VAT)
- Settings → Store: VAT rate, the shop's **9-digit TIN** and a **branch code**
- Products can be **VAT exempt**; VAT is only worked out on the items that carry it (also offline)
- A till receipt is **not** a tax invoice (it shows the total including VAT). When a buyer asks — a VAT-registered
  business or a government office — press **🧾 Tax invoice** on the receipt, in Returns & reprint (F8), or on a
  bill in Reports. It has everything Gazette 2481/22 asks for: **TAX INVOICE** in bold, the shop's and the buyer's
  TIN, name and address, the serial number **YYMMM_BRANCH_N** (e.g. `26DEC_MAIN_15`), invoice and supply dates
  (MM/DD/YYYY), the items that carry VAT, value without VAT, VAT and total. Prints on A4 or the receipt printer;
  asking again prints a copy with the same number
- Reports → **🏛 Tax invoices**: each month's invoices with totals and CSV, next to the VAT on all sales
- Check the format with your accountant: the IRD rules for tax invoices became mandatory on 1 October 2026

### 🔒 Customer Privacy (PDPA 2022)
- A new customer is only saved after they **agree** we keep their name and phone (the till and back office show
  the shop's privacy notice — Settings → Store → Customer privacy)
- Separate choices: **offers by SMS** (off unless they say yes) and **no SMS at all**; automatic SMS receipts end
  with "Stop SMS: tell us at the counter", and reminders are not sent to customers who said no
- **📄 Copy of their data** (supervisors): everything held about the customer as a file to give them
- **🗑 Erase personal data** (admin): name, phone and points removed; their sales stay without their name.
  Not while they owe money. Every change is in the audit log

### 🕒 Staff Attendance (optional — off by default)
- Turn it on in **Settings → Store → Staff attendance**. Shops that don't want it never see it
- Staff tap **🕒 Clock in / out** on the login screen, pick their name and type their PIN (the same tap clocks
  in, then out). Wrong PINs lock the person out like at login. Staff who don't use the till can be added in
  Settings → Users with a PIN
- Back office → **Attendance** (supervisors): who is **in now**, **hours per person** for today / this week /
  this month / any dates, side by side with their till shift hours; print a signed hours sheet or export CSV
- Someone still clocked in after **14 hours** (changeable) **forgot to clock out**: it is flagged, it counts
  0 hours until a supervisor fixes it, and their next tap starts a new day
- Supervisors can **fix times** or **add a missed day by hand**; a reason is always required and kept,
  and every change is in the audit log. Only the admin can delete a record

### 🚚 Suppliers, Purchase Orders, Batches & Expiry
- **Suppliers** and **purchase orders**: draft → ordered → (part) received; one click adds a supplier's low-stock items
- **Receiving** adds stock, updates the cost price, and records each **batch with its expiry date**
- Sales use up the **earliest-expiring batch first**; the **Expiry** report (Inventory) lists expired / soon-to-expire
  batches with one-click write-off; the checkout banner warns about batches expiring within 7 days
- Printable purchase orders for the supplier

### 🧠 Insights & Smart Reordering
- **Sales forecast per product** from the last 8 weeks — recent weeks count most, and the shop's busy weekdays are
  allowed for. Shows units sold per day, trend, **days of stock left** and the likely run-out date
- **Smart reorder**: orders when stock + goods already on order won't last until the supplier delivers (set each
  supplier's **delivery time**), sized for delivery time + 14 days with a safety buffer. One click creates draft
  purchase orders per supplier; Purchasing's "Add low-stock items" uses the same forecast
- **Slow & dead stock** (money sitting on the shelf) and **ABC best sellers** with profit and margin
- All plain statistics on your own server — no internet or AI needed

### 📱 Owner View (phone)
- **Owner view** (`/app/owner`) — a phone-sized live dashboard: today's sales vs yesterday and last week *at the same time of day*,
  hourly chart, cash/card/mobile, each till, open shifts and the cash each drawer should hold, top products,
  latest sales, and alerts (cash shortages, items about to run out, expiring stock, voids/refunds, failed SMS)
- Updates instantly when any till sells; works in light and dark mode
- Optional **AI briefing** ("Explain my day") using Claude — see below

### ✉️ E-receipts, SMS & WhatsApp
- **Send receipt** from the till by **SMS** or **WhatsApp**; optionally text every loyalty customer automatically
- SMS through **Notify.lk** (Sri Lanka) or any gateway with a send-by-URL API; every message is logged
- **Digital receipt page** `/r/<code>` (mobile friendly) and a **QR code on the printed receipt** — needs the POS
  to be reachable from the internet (see *Remote access*)
- **Owner's daily summary SMS** at a time you choose (sales, payments, refunds, cash over/short, top products)

### 🇱🇰 LankaQR & Card Payments
- Paste your bank's static **LankaQR** text once; for Mobile payments the till and the customer display show a QR
  **with the exact bill amount** (EMVCo dynamic QR with a fresh CRC). The cashier confirms when the customer's app
  shows success — automatic confirmation needs your bank's merchant API
- Card payments record the **approval code** and **last 4 digits**; the Z-report counts card and mobile slips so
  you can match them with the terminal's settlement slip. (Direct card-terminal links use each bank's private ECR
  protocol — ask your bank for it if you want this added)

### 💳 Payment Methods
| Method | Features |
|--------|----------|
| 💵 **Cash** | Quick-amount presets, automatic change calculation |
| 💳 **Card** | Approval/reference code entry |
| 📱 **Mobile Pay** | Reference number tracking |
| ⚡ **Split** | Combine any mix of Cash + Card + Mobile + On account + Gift voucher |
| 🎁 **Gift voucher** | Scan the voucher; pays all or part of the bill (inside Split) |
| 📒 **On account** | Customer pays later; added to their credit account |

### 📦 Inventory Management
- Full product CRUD (Create, Read, Update, Delete)
- Barcode assignment with auto-generate option
- Category, unit, cost/retail price, low-stock threshold
- **Profit margin** display per product
- Stock adjustment (+/−) with reason tracking
- **Low stock alerts** — banner warning on checkout screen
- CSV export of full inventory

### 📊 Sales Reports
- **Dashboard** — Today's revenue, transaction count, avg sale, low stock count
- **Daily** — Hourly revenue chart, payment method breakdown (doughnut), top products
- **Weekly** — 7-day revenue line chart
- **Monthly** — Bar chart with revenue vs. discounts, daily breakdown table
- **Top Products** — By revenue with date range filter
- **Transaction History** — Full searchable log with detail view

### ⚙️ Settings
- Store name, address, phone, email
- Cashier management (add/edit/deactivate, role-based: cashier/supervisor/admin)
- Quick Keys editor (name, price, color)
- Receipt footer message, printer width configuration
- Live receipt preview
- VAT rate & VAT registration number (prices include VAT; VAT shown on receipts)
- Till rules: max cashier discount, block/allow selling without stock, shifts required
- Audit log viewer and backup list

---

## 💿 Windows App (installer) — recommended for shops

One installer for every computer in the shop: **`JilMart-POS-Setup-<version>.exe`**
(build it with `npm run dist`, or download it from the GitHub *Releases* page).
No Node.js, no launcher, no typing addresses.

1. **Main computer** (one per shop): run the installer. The setup wizard opens — choose **Main computer**.
   - Already using JilMart? Click **Use existing data…** and choose your `database\jilmart.db`.
     It is copied safely (even while the old `npm start` is running); stop the old server afterwards.
   - Choose a backup folder on another drive / USB disk / Google Drive.
   - When Windows asks to allow JilMart on the network, choose **Allow** (private networks).
2. **Every other till**: run the same installer → **Extra till** → **🔍 Find** (or type the main computer's
   address, shown by right-clicking the JilMart icon next to the clock on the main computer).
3. Open **⚙ Till** on each till to pick the receipt printer (Windows printer prints **silently**, or network /
   USB), cash drawer, scale and customer display.

| | |
|---|---|
| Shop data | `C:\ProgramData\JilMart POS\` (`jilmart.db`, `backups\`, `logs\`) — never removed by uninstalling |
| Settings | **Ctrl+Shift+S**, or ⚙ Till → *Desktop settings…*, or the tray menu on the main computer |
| Full screen | **F11**, or *kiosk* mode in settings |
| Closing the main computer's window | Keeps the server running in the background (tray icon) so the tills keep working |
| Updates | Downloaded automatically from GitHub Releases; installed when JilMart closes (or *Restart now*) |
| Customer display | Opens full screen on the second monitor |

> **Windows "protected your PC" warning:** the installer is not code-signed yet. Click *More info → Run anyway*.
> Before selling to other shops, buy a code-signing certificate so this warning goes away.

**Publishing an update:** raise `version` in `apps/desktop/package.json`, commit, then
`git tag v2.0.1 && git push origin v2.0.1`. GitHub Actions tests everything, builds the installer and publishes
it; every installed JilMart picks it up within 4 hours.

---

## 🚀 Getting Started (developers / running from source)

### Prerequisites
- [Node.js](https://nodejs.org/) v20 or higher (v22 recommended)
- npm (comes with Node.js)

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/jiltone/JilMart_POS_Systerm.git
cd JilMart_POS_Systerm

# 2. Install dependencies
npm install

# 3. Start the server
npm start
```

Open your browser at **http://localhost:3000**

### 🖥️ The screens (React)
Everything is one React app at `/app` — `http://localhost:3000` opens the checkout:
selling, offline selling, returns / voids / reprints (**F8**), close shift with Z-report, till setup
(**⚙ Till**: network or USB printer, cash drawer, scale, customer display), sending receipts by SMS / WhatsApp,
and adding a product at the till (**F2**, supervisors).

- **Back office**: the **Back office ↗** button on the checkout — Inventory, Promotions, Purchasing, Customers,
  Insights, Reports, Owner view and Settings, with a menu on the left. Moving between screens keeps the login.
- What each role sees: cashiers get Inventory (read-only); supervisors everything except Settings; admins everything.
- Old bookmarks such as `/inventory` or `/owner` still work — they open the same screen in the app.
- **Customer display**: `/app/display` (opened from **⚙ Till**), no login needed.

`npm start` builds the app automatically.

### 🖧 Using several tills
Run the server on **one** computer (the "server PC"). When it starts it prints addresses like:

```
  This computer : http://localhost:3000
  Other tills   : http://192.168.1.2:3000
```

On every other till, open the **Other tills** address in Chrome or Edge. All tills share the same products,
stock and sales. Give the server PC a fixed IP address in your router so the address doesn't change.

### 🖥️ Till launcher (do this once on every till)
Browsers only allow offline mode and USB printers on `localhost` or HTTPS. The launcher makes a till trust your POS
server, and also turns on silent receipt printing:

1. On the till computer, open the POS (`http://<server-ip>:3000`) in Chrome or Edge
2. Go to **⚙ Till** (or **Settings → Printers & Devices**) and download **JilMart Till launcher**
3. Double-click the downloaded `.bat` file (copy it to the desktop). Use the **kiosk** version for a locked full-screen till
4. In **⚙ Till**, set the till name (e.g. `T1`), the printer type, and tick *Print automatically* / *Open cash drawer*

### 🌍 Remote access (owner's phone, digital receipts)
The POS runs inside the shop. To open the **Owner view** from anywhere, or to put working links/QR codes on
receipts, make it reachable over HTTPS **without opening router ports**:

- **Cloudflare Tunnel** (free): install `cloudflared` on the server PC, run
  `cloudflared tunnel --url http://localhost:3000` (or set up a named tunnel with your own domain). Put the HTTPS
  address in **Settings → Messages & Payments → Public address**.
- **Tailscale** (free for small teams): install on the server PC and the owner's phone — private access only
  (fine for the Owner view; customers can't open receipt links this way).

Everything still needs a PIN login except `/r/<code>` receipt pages, which use an unguessable 24-character code.
Use strong PINs before exposing the POS to the internet.

### 🤖 AI briefing (optional)
Add `ANTHROPIC_API_KEY=...` to `.env`, restart, and switch on **Settings → Messages & Payments → AI briefing**.
The Owner view then gets an **"Explain my day"** button. Only shop totals and product names are sent to Anthropic —
never customer names or phone numbers. Uses `claude-opus-5-5`, with automatic fallback to another model if a
request is declined. Results are cached for 10 minutes; usage is billed by Anthropic.

### ⚙️ Configuration
Copy `.env.example` to `.env` to change the port, backup folder, backups kept, or login session length.

> For development with auto-reload:
> ```bash
> npm run dev
> ```

The SQLite database (`database/jilmart.db`) is created automatically on first run with **41 sample products** and **3 default cashiers**.

---

## 🔑 Default Login PINs

| Cashier | Username | PIN | Role |
|---------|----------|-----|------|
| Administrator | admin | `1234` | Admin |
| John Silva | john | `1111` | Cashier |
| Mary Fernando | mary | `2222` | Cashier |

> ⚠️ **Change these PINs** via **Settings → Cashiers** before using the system in the shop. PINs are 4 digits.

---

## ⌨️ Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `F1` | Toggle sidebar |
| `F2` | Add new product (quick entry) |
| `F3` | Focus search / barcode input |
| `F4` | Open Cash payment |
| `F5` | Open Card payment |
| `F6` | Open Mobile payment |
| `F7` | Open Split payment |
| `F8` | Returns / void / reprint |
| `F9` | Hold (park) the cart |
| `F10` | Recall a parked cart |
| `Delete` | Clear cart |
| `Escape` | Close modal / clear search |

---

## 📁 Project Structure

The code is an npm **monorepo** (workspaces). Live data is kept outside the code.

```
JilMart_POS_Systerm/
├── package.json              # Workspace root: npm start / dev / test / typecheck / build
├── .env                      # Your settings (port, backup folder, API keys) — not in git
├── database/jilmart.db       # LIVE shop data — not in git
├── backups/                  # Automatic daily backups — not in git
│
├── apps/
│   ├── pos/                  # @jilmart/pos — all the screens (Vite + React 19 + TypeScript + Zustand), served at /app
│   │   └── src/              # api/ (client, types), store/ (cart, session, ui), checkout/ (till screen, dialogs, actions),
│   │                         # backoffice/ (inventory, promotions, purchasing, customers, insights, reports, owner, settings),
│   │                         # screens/ (login, customer display), router.ts, lib/ (totals, receipt, QR), *.test.ts(x)
│   ├── desktop/              # @jilmart/desktop — Windows app (Electron 45): runs the server, wizard, silent
│   │   ├── src/              #   printing, USB devices, auto-update. main.ts, preload.ts, updates.ts, setup.html
│   │   ├── scripts/build.mjs #   bundles everything into build/, makes the installer in release/
│   │   └── tests/            #   Playwright tests that drive the real app
│   └── server/               # @jilmart/server — API, database, backups, SMS, printing
│       ├── src/
│       │   ├── index.ts      # Starts the shop server
│       │   ├── app.ts        # Builds the web app (used by the server, tests, desktop app)
│       │   ├── paths.ts      # Where data, screens and .env live
│       │   ├── types.ts      # Shared server types
│       │   ├── db/index.ts   # SQLite connection, versioned migrations, seed data
│       │   ├── lib/          # auth, audit, events, stock (TypeScript); insights, notify, ai… (JS, moving to TS)
│       │   └── routes/       # REST API (JS, moving to TS)
│       ├── public/           # Icons, app manifest, offline helper (sw.js)
│       ├── scripts/          # backup.ts, make-icons.js
│       └── tests/            # Vitest: unit + full API tests (each file runs its own server + fresh DB)
│
├── packages/
│   └── shared/               # @jilmart/shared — code shared by server, tills and apps
│       ├── pricing.js/.d.ts  # The one pricing engine (promotions, discounts, scale labels)
│       └── lankaqr.js/.d.ts  # LankaQR static → dynamic QR
│
├── e2e/                      # Playwright browser tests (checkout, till, backoffice)
├── playwright.config.ts
└── .github/workflows/
    ├── ci.yml                # Type check + all tests + browser + desktop app tests on every push (Windows)
    └── release.yml           # On a version tag: test, build the installer, publish to GitHub Releases
```

### Developer commands
| Command | What it does |
|---|---|
| `npm start` | Build the new checkout, then start the shop server |
| `npm run dev` | Start the server and restart on every code change (**uses the live database** — back it up before changing `db/index.ts`) |
| `npm run dev:pos` | Work on the React screens with instant reload at `http://localhost:5173/app/` (needs `npm run dev` running) |
| `npm test` | Unit + API tests for server and React app (~15 s); never touches the live database |
| `npm run test:e2e` | Browser tests: real server + the app in Chrome, on a throw-away database |
| `npm run typecheck` | TypeScript type check (all workspaces) |
| `npm run build` | Build the React app (`apps/pos/dist`) and compile the server (`apps/server/dist`) |
| `npm run backup` | Back up the live database now |
| `npm run desktop` | Build and open the Windows app from source (set `JILMART_DESKTOP_DATA` to try it on a throw-away data folder) |
| `npm run dist` | Make the Windows installer: `apps/desktop/release/JilMart-POS-Setup-<version>.exe` |
| `npm run test:app -w @jilmart/desktop` | Drive the real Windows app: wizard, built-in server, till, data import |

---

## 🗄️ Database Schema

```sql
cashiers          — id, name, username, pin, role, is_active
products          — id, barcode, name, category, cost_price, retail_price,
                    stock_quantity, low_stock_threshold, unit, is_active
quick_keys        — id, product_id, name, price, color, position
transactions      — id, receipt_number, subtotal, discount_applied,
                    total_amount, payment_method, cash_given, change_given,
                    card_amount, mobile_amount, cashier_id, created_at
transaction_items — id, transaction_id, product_id, quantity,
                    price_at_sale, discount_amount
settings          — key, value
```

---

## 🎨 Design System

| Token | Value | Usage |
|-------|-------|-------|
| `--primary` | `#10B981` | Emerald green — active states, totals |
| `--bg` | `#F9FAFB` | Soft off-white background |
| `--surface` | `#FFFFFF` | Panel backgrounds |
| `--text` | `#111827` | Deep charcoal text |
| Font | Inter / Segoe UI | Clean sans-serif |

---

## 🔌 API Endpoints

All endpoints except `/api/auth/*` need the header `Authorization: Bearer <token>`.

### Auth
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/auth/users` | Names for the login screen |
| `POST` | `/api/auth/login` | `{ cashier_id, pin }` → `{ token, user }` |
| `POST` | `/api/auth/logout` | End the session |

### Products
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/products` | List all products (supports `?search=`, `?category=`, `?lowstock=1`) |
| `GET` | `/api/products/search?q=` | Live search (max 12 results) |
| `GET` | `/api/products/barcode/:barcode` | Exact barcode lookup |
| `POST` | `/api/products` | Create product |
| `PUT` | `/api/products/:id` | Update product |
| `DELETE` | `/api/products/:id` | Soft delete |

### Transactions
| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/transactions` | Create sale — server prices it, checks stock, needs an open shift |
| `GET` | `/api/transactions` | List transactions (`?date=`, `?cashier_id=`) |
| `GET` | `/api/transactions/:id` | Get transaction with items and refunds |
| `GET` | `/api/transactions/receipt/:number` | Find a sale by receipt number |
| `POST` | `/api/transactions/:id/refund` | Return items `{ items, reason, method }` (supervisor approval) |
| `POST` | `/api/transactions/:id/void` | Void a sale from an open shift (supervisor approval) |

### Shifts
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/shifts/current` | Your open shift with live totals |
| `POST` | `/api/shifts/open` | `{ opening_float }` |
| `POST` | `/api/shifts/:id/close` | `{ counted_cash, notes }` → Z-report |
| `GET` | `/api/shifts` | Shift history (supervisor) |

### Live updates & printing
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Public — tills use it to detect when the server is back |
| `GET` | `/api/events?token=` | Server-Sent Events: `stock`, `catalog`, `quickkeys`, `settings`, `sale` |
| `GET` | `/api/print/printers` | Network printers set up by an admin |
| `POST` | `/api/print` | `{ printer_id, data }` — send base64 ESC/POS bytes to a listed printer |
| `POST` | `/api/print/drawer` | Log a no-sale drawer opening (supervisor approval) |
| `GET` | `/till-launcher.bat` | Till launcher for this server (`?kiosk=1` for kiosk mode) |

Offline sales are uploaded to `POST /api/transactions` with `offline: true`, the original time, and the prices the
customer paid. They skip the stock check, keep their `OFF-…` number, and any price difference or unapproved
discount is flagged in the audit log.

### Phase 3
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/products/barcode/:code` | Also understands pack barcodes (`pack`) and scale labels (`scale_qty`) |
| `GET/POST` | `/api/products/:id/packs` · `DELETE /api/products/packs/:id` | Pack sizes |
| `GET` | `/api/products/:id/batches` | Batches with expiry |
| `GET` | `/api/inventory/expiry?days=` | Expired / expiring batches |
| `POST` | `/api/inventory/batches/:id/write-off` | Remove a batch from stock |
| `GET` | `/api/promotions/active` · `GET/POST/PUT/DELETE /api/promotions` | Promotions |
| `GET/POST` | `/api/customers` · `GET/PUT /api/customers/:id` | Customers (search with `?q=` name/phone) |
| `POST` | `/api/customers/:id/points` | Manual points correction |
| `GET` | `/api/customers?owes=1` · `/api/customers/credit/overview` | Customers who owe money · total owed and overdue |
| `GET` | `/api/customers/:id/ledger?from=&to=` | Credit statement (balance brought forward + every change) |
| `POST` | `/api/customers/:id/payments` | Customer pays off their account (`amount`, `method`) |
| `POST` | `/api/customers/:id/credit-adjust` | Opening balance or correction (supervisor) |
| `POST` | `/api/customers/:id/remind` | SMS reminder of the balance (supervisor) |
| `GET/POST/PUT` | `/api/purchasing/suppliers` | Suppliers (with `credit_due` from returns) |
| `GET/POST` | `/api/purchasing/returns` · `GET /api/purchasing/returns/:id` | Returns to suppliers (stock goes down) |
| `POST` | `/api/purchasing/returns/:id/credited` | The supplier settled the return (`credit_note`) |
| `POST` | `/api/vouchers` | Sell or give a gift voucher (`amount`, `method` CASH/CARD/MOBILE/FREE) |
| `GET` | `/api/vouchers/check/:code` | Balance and whether it can be used |
| `POST` | `/api/tax-invoices/sale/:id` · `GET /api/tax-invoices/sale/:id` | Make (or get a copy of) a sale's tax invoice (`buyer_name`, `buyer_address`, `buyer_tin` or `no_tin`) |
| `GET` | `/api/tax-invoices?month=YYYY-MM` · `/api/tax-invoices/:id` | A month's tax invoices with totals (supervisor) · one invoice |
| `GET` | `/api/customers/:id/export` · `POST /api/customers/:id/erase` | PDPA: copy of a customer's data (supervisor) · erase it (admin, `reason`) |
| `GET` | `/api/auth/options` | Public: whether the login screen shows the attendance clock |
| `POST` | `/api/auth/clock` | Public: clock in / out with `cashier_id` + `pin` (403 while attendance is off) |
| `GET` | `/api/attendance?from=&to=&cashier_id=` · `/api/attendance/me` | Hours, records, who is in now (supervisor) · my status |
| `POST/PUT/DELETE` | `/api/attendance` · `/api/attendance/:id` | Add by hand / fix (supervisor, `note` required) / delete (admin, `reason`) |
| `GET` | `/api/vouchers?q=` · `/api/vouchers/:id/history` · `POST /api/vouchers/:id/cancel` | Voucher list, history, cancel (supervisor) |
| `GET` | `/api/purchasing/suggest?supplier_id=` | Low-stock reorder suggestions |
| `GET/POST/PUT` | `/api/purchasing/orders` | Purchase orders |
| `POST` | `/api/purchasing/orders/:id/send` · `/receive` · `/cancel` | Order workflow |

New sale fields: items take `pack_id` and decimal `quantity` for weighed products; the sale takes `customer_id`
and `points_redeem`; a Split sale can take `voucher_code` + `voucher_amount`. Products take `price_tiers`
(`[{min_qty, price}]`, wholesale prices). The response includes `promo_savings`, `points_earned` and per-line `promo_name`.

### Phase 4
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/insights/overview` · `/forecast?supplier_id=` · `/slow?days=` · `/abc?days=` | Forecast & stock insights (supervisor) |
| `POST` | `/api/insights/ai-briefing` | AI daily briefing (needs `ANTHROPIC_API_KEY` + setting on) |
| `GET` | `/api/owner/summary` | Everything the Owner view shows |
| `POST` | `/api/notify/receipt/:id` | `{ phone, channel: 'sms' \| 'whatsapp' }` — send a receipt / get a wa.me link |
| `POST` | `/api/notify/test` · `/summary-now` · `GET /status` · `GET /log` | SMS admin tools |
| `GET` | `/r/:token` | Public digital receipt |

Sales accept `payment_ref` and `card_last4`; responses include `receipt_token`. Supplier `lead_time_days` drives
the forecast.

### Admin
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/admin/audit?date=` | Audit log |
| `GET` / `POST` | `/api/admin/backups` | List backups / back up now (also uploads to the cloud when it is on) |
| `GET` | `/api/admin/cloud` | Cloud backup status and the list of cloud backups |
| `POST` | `/api/admin/cloud/test` | Write, read back and delete a small test file |
| `GET` | `/api/admin/cloud/download?file=` | Download one cloud backup, unlocked, as a `.db` file |

### Reports
| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/reports/dashboard` | Today summary + low stock count |
| `GET` | `/api/reports/daily?date=` | Full daily breakdown |
| `GET` | `/api/reports/weekly` | Last 7 days |
| `GET` | `/api/reports/monthly?month=YYYY-MM` | Monthly breakdown |
| `GET` | `/api/reports/top-products` | Top products by revenue |

---

## 🖨️ Thermal Printer Support

Receipts are laid out for **ESC/POS** thermal printers: set **Settings → Receipt → Printer Width** to 48 characters for
80mm paper or 32 for 58mm. Choose how each till prints in **⚙ Till** on the checkout screen (see *Printing, Cash Drawer & Customer Display* above).

| Your printer | Choose | Cash drawer |
|---|---|---|
| USB, installed in Windows | Windows printer + till launcher | Turn on "open cash drawer" in the Windows driver |
| USB with a COM/serial port option | USB / COM printer | Opens automatically on cash sales |
| Ethernet / Wi-Fi | Network printer (add it in Settings → Printers & Devices) | Opens automatically on cash sales |

> Direct printing uses the printer's built-in font, which has no Sinhala/Tamil letters. Product names in Sinhala or
> Tamil print correctly only with the Windows printer option.
> A network printer is reached through the server, so while the server is down the till falls back to the Windows printer.

---

## 🛠️ Tech Stack

| Layer | Technology |
|-------|-----------|
| Language | **TypeScript 7** (server core; the rest is being converted) + JavaScript |
| Runtime | Node.js 22, run with `tsx` |
| Web Framework | Express 4 |
| Database | SQLite via `better-sqlite3` (WAL mode), versioned migrations |
| Shared code | `@jilmart/shared` workspace package (pricing engine, LankaQR) |
| Tests | **Vitest** + Testing Library (unit, API, screen), **Playwright** (real browser), GitHub Actions CI on Windows |
| Frontend | **React 19** + Vite + Zustand — every screen (`apps/pos`) |
| Desktop | **Electron** installer (planned) |
| Charts | Chart.js 4 (reports), inline SVG (owner view) |
| Auth | PIN login → server session token, scrypt-hashed PINs, role checks |

---

## 👤 Author

- GitHub: [@jiltone](https://github.com/jiltone)
- Email: pannilagesachinthadilshan@gmail.com


