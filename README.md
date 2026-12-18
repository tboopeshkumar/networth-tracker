# Net Worth

A private dashboard and editor for a personal net-worth Google Sheet, built with React, TypeScript and Vite. It runs entirely in your browser and is published to GitHub Pages by GitHub Actions.

**The sheet stays the source of truth.** The app reads and writes it through the Google Sheets API, signed in as you. This repository and the published site contain code only, never data.

- Dashboard: totals, net worth trend, month-on-month change, and allocation by category
- Every Net Worth line drills into the holdings behind it
- Edit holdings, balances, NPS and FX rates
- Add mutual funds, fixed deposits, UAE gold and silver purchases, and monthly snapshots
- Every write goes through a review screen listing the exact cells, before → after
- Live checks for stale valuations, matured FDs, drifting totals and out-of-step ledgers
- Phone-friendly: tables become cards, and holdings are collapsible sections

---

## How your data is protected

The site is public. Your data is not. Anyone can load the page and read its JavaScript, so **no check inside the page is a security boundary**. The protection comes from Google, which checks every request before any data leaves its servers:

| Layer | Enforced by | What it stops |
|---|---|---|
| OAuth app in **Testing** mode, with only your accounts as test users | Google sign-in | Any other Google account is refused at sign-in |
| **`drive.file`** scope + Google Picker | Google Drive | The app can open only the one sheet you picked, nothing else in your Drive |
| The sheet's **sharing settings** | Google Sheets API | A token for an account without access gets `403`; a **Viewer** can't write |

Also:

- **Token in memory only.** It is never written to localStorage or cookies. Reloading the tab signs you out, and the app locks itself after 20 idle minutes.
- **No spreadsheet data in git or in the build.** Configuration lives in `.env.local` and GitHub repository variables, never in the code. A pre-commit hook blocks data files, `.env.local`, hardcoded email addresses, sheet URLs and OAuth client secrets, and the deploy workflow checks the built site carries no data.
- **Strict Content-Security-Policy** in production. Only this site's scripts and Google's sign-in and Picker libraries can run, and only Google APIs can be contacted. There are no inline scripts and no `eval`.
- **Escaped output.** React escapes every value read from the sheet, so a cell can't inject code.
- **Safe writes.** Before writing, the app re-reads the sheet, finds each target row by its content rather than its row number, and checks the value is still what you reviewed. If anything changed, nothing is written. All changes in one save go out as a single atomic `batchUpdate`.

**Everything in `VITE_*` is public.** Vite copies those values into the JavaScript it publishes, so treat the whole file as readable by anyone who opens the site — including the configured email addresses. That's safe for what's there: browser apps use no client secret, Google only accepts sign-ins from the *Authorized JavaScript origins* you register, the API key is restricted to your site and the Picker API, and the email lists decide nothing about who can reach your data.

**A Monthly Trend kept in dirhams** works too: headed *Month · Net Worth · Savings MoM · Note · … · AED/INR · Net Worth (INR) · Savings MoM (INR)*, with Net Worth typed in AED and the rupee columns worked out at each month's rate. Where there's a Net Worth (INR) column, the plain Net Worth and Savings MoM are taken as the AED ones; they may also say so, as Net Worth (AED). The rate column may be headed AED/INR or AED → INR. The app reads the rupees from Net Worth (INR), the AED view from the AED columns, and a new snapshot asks for Net Worth (AED) whenever Net Worth (INR) is a formula, so it never writes over one. The older layout (Net Worth, Savings (MoM)) still works.

**₹ / AED** on *Net worth over time* and *Month-on-month change* draws both in either currency. AED needs the AED → INR rate on each record's date: the first time, *Show in AED* adds an **AED → INR** column to Monthly Trend, in the first empty column past the table, with a formula on every row that looks the rate up from Google Finance (`GOOGLEFINANCE("CURRENCY:USDINR"…)/3.6725`, the dollar peg). Your figures stay as they are, and a new snapshot copies the formula from the row above. In AED each record is divided by its own month's rate, so a month's change is in your earning currency, with most of the rate swing gone (what's held in India still moves with it). The choice is remembered on the device.

**Saving vs income** (with an *Income* tab) shows each finished month's income and what was saved from it, in AED: the month's rise in invested capital (cash, deposits and what was paid for investments), so market and AED → INR moves are left out. Months the daily log covers in full use it, with UAE holdings at one rate at both ends; earlier months use the Monthly Trend's change in AED (its *Savings MoM (AED)* column where there is one). The month in progress isn't shown, since its salary usually comes in at the end.

**Where it's heading**, under *Net worth over time*, carries the recent pace forward from today's invested capital (the figure at the top of the dashboard, which is what the monthly records follow), drawn on the chart as a dashed line with a shaded range from a *Today* point. So anything since the last record, such as a drop in the AED rate or a big spend, is already counted. Its own switch picks how far: 6M, 1Y (the default) or 3Y, with four figures spread over that reach (1, 2, 3 and 6 months; 3, 6, 9 and 12; 6 months, 1, 2 and 3 years). The pace is a typical month: the median change per month over the last 12 recorded months, so a one-off jump doesn't drag the projection with it. For a month the daily log covers in full, it uses the money put away that month (what *Saving vs income* counts as saved) instead of the change between records: that leaves out AED → INR and market moves, so a rate swing isn't taken for saving. Older months, before the log, use the records; once Monthly Trend has the AED → INR column, taken at one rate (each record in AED at its own month's rate, then back to rupees at today's), so a rate swing isn't taken for saving there either. Recent months count most (a month's weight halves every 3 months back), so a lasting change, such as a raise or a slower saving rate, takes over the projection from its third month. The range carries the slower and faster months forward (the 25th and 75th percentiles of those changes, weighted the same way). It also says when the next round figure would be reached at that pace. It appears once there are 7 recorded months, and *Off* puts it away. The choice is remembered on the device. It's the recent pace continued, not a market forecast.

**Hide balances** (the eye in the header) is for looking at the app in public or while sharing your screen. It swaps every amount for a fixed row of dots (₹•••••, AED •••••), so not even a figure's width gives its size away, and sets aside the tooltips that would show one. It leaves percentages, exchange rates and market prices readable. Tap a single figure to see just that one; the eye shows them all again. The setting is remembered on the device, so the app opens with balances hidden if you left it that way. It only changes what's drawn on screen: an exported PDF still carries the figures.

**The honest limit:** the app is only as safe as your Google account and your unlocked devices, so use 2-step verification.

**Revoke access anytime:** in the app, open ⋯ → *Revoke Google access*, or visit [myaccount.google.com/connections](https://myaccount.google.com/connections).

### Who can view and who can edit

| To let someone… | Do this |
|---|---|
| Sign in at all | Add them as a **test user** (Google Auth Platform → Audience) |
| See the data | **Share the sheet** with them in Google Sheets |
| Only view, not write | Share as **Viewer**, which Google enforces, and leave them out of `VITE_EDITOR_EMAILS`, which hides the Edit buttons |

`VITE_ALLOWED_EMAILS` is optional. It only replaces Google's refusal with a friendlier message, so leaving it empty is perfectly fine.

---

## Setup

About 20 minutes, once. Replace `USERNAME` with your GitHub username throughout.

### 1. Google Cloud project

1. Open [console.cloud.google.com](https://console.cloud.google.com) → project picker → **New project**. No billing account is needed.
2. **APIs & Services → Library**, and enable **Google Sheets API**, **Google Picker API** and **Google Drive API**.
3. Note the **project number** on the project dashboard. It's the long number, not the project ID.

### 2. OAuth consent (Google Auth Platform)

1. **Branding**: app name `Net Worth`, your email as support and developer contact.
2. **Audience**: user type **External**, publishing status **Testing**. Under **Test users**, add every Google account that should be able to sign in.
3. **Data Access**: add the scopes `.../auth/drive.file`, `openid` and `.../auth/userinfo.email`. All three are non-sensitive, so Google won't ask for a review.

Keep the app in **Testing**: the test-user list is a gate that Google enforces.

### 3. Credentials

**Google Auth Platform → Clients → Create client**

- Application type: **Web application**
- Name: anything, e.g. `Net Worth web app`. Only you see it.
- Authorized JavaScript origins (click **+ Add URI** for each):
  - `https://USERNAME.github.io` (lowercase)
  - `http://localhost:8080` (local development)

  Enter the origin only: no path and no trailing `/`.
- Authorized redirect URIs: sign-in happens in the app's own tab, and Google sends it back to the app's address, so add exactly
  - `https://USERNAME.github.io/REPO/` (with the trailing `/`)
  - `http://localhost:8080/` (local development)

  Then click **Create**, and copy the **Client ID**.
- Ignore any client secret (`GOCSPX-…`). The app never uses one.
- New origins can take from 5 minutes to a few hours to start working.

**APIs & Services → Credentials → Create credentials → API key**

- API restrictions: **Restrict key** → **Google Picker API**
- Application restrictions: **Websites** → `https://USERNAME.github.io/*` and `http://localhost:8080/*`

### 4. Local configuration

```bash
cp .env.example .env.local
```

Fill in `.env.local` with the client ID, API key and project number. `VITE_ALLOWED_EMAILS` and `VITE_EDITOR_EMAILS` take comma-separated addresses:

```
VITE_ALLOWED_EMAILS=you@gmail.com,partner@example.com
VITE_EDITOR_EMAILS=you@gmail.com
```

### 5. GitHub

1. Create an empty repository named `networth-tracker`. Public is fine, since the repo contains no data.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. **Settings → Secrets and variables → Actions → Variables tab → New repository variable**, once for each value from your `.env.local`:

   | Variable | Required |
   |---|---|
   | `VITE_GOOGLE_CLIENT_ID` | yes |
   | `VITE_GOOGLE_API_KEY` | yes |
   | `VITE_GOOGLE_APP_ID` | yes |
   | `VITE_ALLOWED_EMAILS` | no |
   | `VITE_EDITOR_EMAILS` | no |
   | `VITE_IDLE_MINUTES` | no (default 20) |

4. Push:

   ```bash
   git remote add origin https://github.com/USERNAME/networth-tracker.git
   ```

   ```bash
   git push -u origin main
   ```

Every push to `main` builds, tests and deploys. The site appears at `https://USERNAME.github.io/networth-tracker/`. To change who has access, edit the variables and re-run the workflow (**Actions → Deploy to GitHub Pages → Run workflow**); no code change is needed.

### 6. First run

Open the site → **Sign in with Google** → **Choose from Google Drive** → pick your sheet. That browser remembers the choice.

---

## Development

Requires Node 22.12 or newer.

```bash
npm install
```

```bash
git config core.hooksPath tools/hooks
```

```bash
npm run dev
```

Open **http://localhost:8080**, using `localhost` rather than `127.0.0.1`, because the OAuth origin must match exactly.

### Demo mode

Runs the whole app against a local copy of your sheet, with no Google involved. It is available in development only and is compiled out of production builds.

```bash
pip3 install openpyxl
```

```bash
npm run fixture -- ~/Downloads/NetworthTracker.xlsx
```

Then open http://localhost:8080/?demo, or http://localhost:8080/?demo&viewer to see the read-only view. Writes change an in-memory copy only; reload to reset.

The fixture (`demo/fixture.json`) holds your real data. It is gitignored and blocked by the hook. The dev server serves it at a private path, and it never goes into `public/`, because Vite would publish anything placed there.

### Scripts

| Command | Does |
|---|---|
| `npm run dev` | Dev server on http://localhost:8080 |
| `npm run build` | Type-check, then production build into `dist/` |
| `npm run preview` | Serve the production build locally (CSP on) |
| `npm test` | Unit and render tests (Vitest) |
| `npm run typecheck` | TypeScript only |
| `npm run fixture -- <xlsx>` | Build the local demo fixture |

### Keeping your data out of the repo

- `demo/`, `.env.local`, `dist/` and spreadsheet exports are gitignored.
- `tools/hooks/pre-commit` refuses them even when force-added, along with email addresses, Google Sheets URLs and OAuth client secrets.
- **Tests and docs must never contain figures, fund names or people's names from the sheet.** Derive expectations from the fixture at run time instead; `tests/core.test.ts` shows the pattern. The hook can't catch this one for you.

---

## How it works

### Kept on the device

In production a service worker (`sw/service-worker.js`, built into `sw.js`) keeps the app's own files on the device, so opening it, especially from the Home Screen, shows the stored copy at once instead of downloading it again; a fresh copy is fetched behind it for next time. Reload (and pull to refresh) always fetches from the network, `version.json` is never stored, so the update check still sees new versions, and requests to Google (sign-in, the Sheets API) pass straight through: nothing from your sheet is stored. Each build has its own store and clears the previous one.

To switch it off, replace the body of `sw/service-worker.js` with `self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', () => self.registration.unregister());` and deploy; devices drop it on their next visit.

### Reading the sheet

The app finds each table by its **header text**, not by fixed cell addresses, and identifies rows by their content (e.g. fund + holder). Rearranging a tab or inserting rows by hand doesn't break it; renaming a header does. The expected headers are in `SPECS` in `src/lib/model.ts`.

Each Net Worth line drills into its holdings by following its own formula. For example, `=Receivables!$C$14` points at a family-loan row, and that row's *Detail Sheet* column names the ledger tab to open. No tab or person names are hardcoded.

**Totals are computed by the sheet, never by the app.** Section totals use `=SUM(INDIRECT("F5:F"&ROW()-1))`, which always sums down to the row just above the total, so rows the app inserts directly under the last row are counted automatically.

### What the app writes

| Action | Cells |
|---|---|
| Edit a fund, equity account, SGB, FD or bank balance | The edited cells, plus the valuation date |
| Add a fund or FD | A new row under the last one. Formula columns are copied from the row above; other columns are left blank |
| Add a UAE gold or silver purchase | A new row, and the summary's *Invested* and *Quantity* cells become `SUM` formulas |
| Add a monthly snapshot | A new row in *Monthly Trend*, with its helper formulas copied from the row above. Net worth is prefilled with today's invested capital, which is what the monthly records follow. On a Monthly Trend kept in dirhams (see below) it asks for Net Worth (AED) instead |
| Add, edit or delete a receivable | Add: a new row at the end of the Receivables list, above its total. Edit: the changed cells only (a formula amount is replaced only if you change it). Delete: the entry's row. Rows below move down or up; quoted row numbers in `INDIRECT` formulas (such as `"B19:B"`) move with them, as Sheets does for plain references |
| Link a family loan to its ledger | The loan's balance in Receivables becomes a formula pointing at the ledger's Net Balance |
| FX, NPS, gold value or price, silver price | That single cell, and the *Valued on* date under the metal's summary. With a *Value* (or *Sell price*) row under the Gold (UAE) summary, holding the price per gram, the app edits that price and leaves the *Current Value* formula to work out the rest |

Not in the app yet (do these in the sheet): adding equity accounts, SGB tranches or bank accounts, editing ledger entries, and closing FDs.

### Project layout

```
src/
  main.tsx, App.tsx          entry point and screen flow
  config.ts                  build-time configuration (VITE_* variables)
  hooks/                     useSession (sign-in → pick → load → write), idle lock, element width
  components/
    dashboard/               tiles, positions, holdings, rates, checks, allocation
    charts/                  SVG trend and month-on-month charts
    EditorDialog.tsx         form → review → write
    Header.tsx, Screens.tsx, Toast.tsx, ui.tsx
  lib/                       no React: the tested core
    model.ts                 finds tables by header, reads rows by content key
    writer.ts                write plans, conflict checks, atomic batchUpdate
    editors.ts               what each dialog asks, and the plan it produces
    checks.ts, links.ts      "Worth a look" rules; Net Worth → holdings links
    sheets.ts, demoSheets.ts Google Sheets client; in-memory dev backend
    auth.ts, picker.ts       Google sign-in (token in memory) and Picker
    access.ts, format.ts     who may view/edit; money, date and A1 helpers
  styles/app.css             colour-blind-safe palette, light and dark
tests/                       Vitest; most tests need the local fixture
apps-script/NavFeed.gs       daily AMFI NAVs, runs inside the sheet
apps-script/RatesFeed.gs     daily 22C gold and AED → INR rates
apps-script/EtoroFeed.gs     daily eToro positions (read-only API key)
apps-script/IbkrFeed.gs      daily IBKR positions (Flex Web Service)
apps-script/DailyLog.gs      nightly record of each Net Worth line, for "What changed"
apps-script/MonthlyReview.gs has Claude write the monthly review
tools/                       fixture builder, git hooks
.github/workflows/deploy.yml build, test, check and publish
```

---

## Automations inside the sheet

These run in Google Sheets itself, not in the app. To get there from the app, open ⋯ → *Open in Google Sheets*. After changing something there, tap Refresh in the app to bring it in.

**No feed ever wipes a value.** A price the source doesn't have on a given day keeps its previous value and date, an implausible jump is held back, and a broker statement that has lost every holding is refused. Each feed records how its last run went in a `Feed Status` tab (OK, Warning or Error, with the reason), and the app shows anything other than OK under *Worth a look*, along with any holding that has units but no price. The shared helpers for this live in `NavFeed.gs`, so paste it again whenever you update any of the other scripts.

### Live AED → INR rate

In the app, open *Rates & other inputs* → **AED → INR** → *Live rate from Google Finance*. It writes `=GOOGLEFINANCE("CURRENCY:USDINR")/3.6725`. AED is pegged to USD at 3.6725, so this tracks the market with no upkeep. Quotes can be up to 20 minutes old.

### Daily gold and AED rates

`IMPORTXML` and `GOOGLEFINANCE` formulas only refresh reliably while the sheet is open, and the web app reads the last saved values. `apps-script/RatesFeed.gs` fetches the rates on a schedule instead, into a `Rates Feed` tab:

| Rate | Source |
|---|---|
| Gold 22C (₹/g) | Gulf News, India gold prices (the day's 22 Carat rate) |
| Gold 999 (₹/g) | IBJA 999 closing rate, averaged over the last three business days — the formula sovereign gold bonds are redeemed at |
| AED → INR | Google Finance USD → INR ÷ 3.6725 (the AED peg) |
| Gold 24K UAE (AED/g) | Gulf News, UAE gold: the live 24 Carat price, which dealers' buyback prices track most closely (else the latest of the day's Dubai retail rates) |
| Gold 22K UAE (AED/g) | Gulf News's historical gold rates page: the day's Dubai 22K rate, as published; shown under *Rates & other inputs* and charted under *Price movements*. The first run fills in the six months the page holds |
| Silver UAE (AED/oz) | gold-api.com's world spot silver price (XAG, US dollars per troy ounce) × 3.6725; shown under *Rates & other inputs* as *Silver spot* |

The Gulf News rates (India 22C, UAE 24K and 22K) are read from the data Gulf News embeds in its pages, not from their tables, so a redesign doesn't break them (the tables are read only if that data is missing). If Gulf News can't be read at all, they're estimated from the world spot price (gold-api.com), at premiums measured against the published rates: UAE 24K at 1.36% over spot and 22K at 92.6% of that; India 22C at about 6% over spot in rupees (converted at the feed's AED → INR rate × 3.6725), which drifts more with duty and demand. An estimate says *Estimated from spot* in the feed's Source column and shows as a warning under *Worth a look*.

1. In **Extensions → Apps Script**, add a script file, paste `RatesFeed.gs` in, and also paste the updated `NavFeed.gs` (it adds the menu items). Save and reload the sheet.
2. **Net Worth** menu → **Refresh gold & AED rates now**. The first run asks you to approve fetching from the web.
3. **Net Worth** → **Refresh rates daily (AED 7am, all 11am IST)**. The AED → INR rate refreshes on its own around 7am IST (5:30am UAE), so a currency move shows from the start of the day; gold waits for the 11am run, when the day's Indian prices are set.
4. Point the cells at the feed: the gold rate cell `=VLOOKUP("Gold 22C (₹/g)",'Rates Feed'!A:B,2,FALSE)` and the AED → INR cell `=VLOOKUP("AED → INR",'Rates Feed'!A:B,2,FALSE)`.
5. To price sovereign gold bonds from the same feed, set each row's *Market Value* to `=D5*VLOOKUP("Gold 999 (₹/g)",'Rates Feed'!A:B,2,FALSE)` (D is Qty (g)) and its *Value Date* to `=INT(VLOOKUP("Gold 999 (₹/g)",'Rates Feed'!A:D,4,FALSE))`. That values them at redemption basis, which is below their exchange price when SGBs trade at a premium.
6. To price UAE gold from the feed, set the *Value* row under the Gold (UAE) summary (the price per gram) to the 24K rate less the dealer's buyback spread, e.g. 2.5%: `=ROUND(VLOOKUP("Gold 24K UAE (AED/g)",'Rates Feed'!A:B,2,FALSE)*(1-2.5%),2)`, and its *Valued on* to `=INT(VLOOKUP("Gold 24K UAE (AED/g)",'Rates Feed'!A:D,4,FALSE))`. The app shows the price under Holdings → Gold (UAE), as a daily rate rather than one to type.
7. To price UAE silver the same way, set the sell price row under the Silver (UAE) summary (*Sell price*, or *Last sell price ref (per oz)*) to the spot rate less a dealer's spread, as for gold, e.g. 2.7%: `=ROUND(VLOOKUP("Silver UAE (AED/oz)",'Rates Feed'!A:B,2,FALSE)*(1-2.7%),2)`, and its *Valued on* to `=INT(VLOOKUP("Silver UAE (AED/oz)",'Rates Feed'!A:D,4,FALSE))`. To size the spread, compare a past purchase price with the spot price that day: a bank buying at about 2.7% over spot buys back at about as much under it. The price then shows under Holdings → Silver (UAE).

A rate cell that reads from the feed (the AED → INR rate, the gold price) has an Edit that corrects the rate's last fetched value: its value in `Rates Feed` and its latest day in `Rates History`. The cells keep their formulas and follow it, and the next daily refresh fetches a new value as usual.

The app then shows each rate's date, and *Worth a look* flags the feed if it hasn't refreshed for three days. A failed fetch keeps the previous value.

### Closed bank accounts

Add a **Closed** header beside each bank table on Bank Balances, in the header row: in the free column right after *Balance (INR)*, and in the column right after *Balance (AED)*. An account with a date there is shown greyed out at the end of its list, with its closed date; Edit → Closed on sets the date, and emptying it reopens the account. Its balance still counts, as it does in the sheet, so set it to 0 once the money has moved out.

### Jewellery

A `Jewels` tab of lists, each a title over a header row with **Grams** and **Item** (and any of Date, Amount, Cur., Making, VAT, Total, Per Gram, Shop, Location), shows under Holdings → Gold (Physical), for reference only: it's part of no total. Its banner also shows what your net worth comes to with this gold added, and the share of all your gold (this plus the Gold lines already in net worth) in that combined figure. Each list's **+** adds a piece at its end, above its TOTAL row, asking only for the columns that list has; Total adds up Amount, Making and VAT when left empty. **Edit** on a piece changes it in place; a typed Total that was the sum of Amount, Making and VAT follows them when they change. Where the lists record a **Location**, a **By location** row at the end of the group totals each place across all the lists in pieces, grams and sovereigns (8 g), largest first; tap a place to list its pieces, each with the list it is in. Lists titled as exchanged or sold are kept in the sheet and not shown.

### Credit cards

A `Credit Cards` tab headed **Card | Type | Limit (AED)**, one row per card, shows under Holdings → Credit cards, with add, edit and delete. Limits are for reference: they're part of no total and don't change your net worth. An optional **Closed** column takes the date a card was closed: it's then shown greyed out at the end of the list and left out of the total limit; emptying the date (Edit → Closed on) reopens it. Card bills you owe belong in the Dues tables.

### Price history

`RatesFeed.gs` also keeps a `Rates History` tab: one row per day with AED → INR, the gold rates and silver. Its first run fills in what the sources hold at once (about six months of Gulf News's India 22C and Dubai 22K rates, and about a month of Google Finance's USD → INR closes); after that each daily refresh adds a row, and rows older than 400 days are removed. The app charts the last 30 days under **Price movements**: the AED → INR rate, and the UAE 22K gold price. The UAE gold and silver rates are kept there too. No setup beyond pasting the updated `RatesFeed.gs` and running **Refresh gold & AED rates now** once.

### Daily NPS NAVs

The same `NavFeed.gs` also prices NPS from NPS Trust's daily NAV report (`npstrust.org.in/nav-report-excel`, every scheme with its Scheme ID). On the NPS tab, add a holdings table headed **Scheme ID | Scheme | Units | NAV | Value | NAV date**, one row per scheme you hold (IDs such as `SM001004`; "POP" is the route you invested through, not a separate scheme). NAV, Value and NAV date are formulas over an `NPS Feed` tab the script rewrites. Point *Gain* at `=SUM(<values>)-<invested>` and *As of* at `=MIN(<nav dates>)`; Net Worth keeps reading Invested and Current Value as before. **Net Worth → Refresh NPS now** runs it once; afterwards it rides on the daily NAV refresh.

The daily report only holds the latest day any fund manager published, so on weekends and holidays it can miss your schemes entirely; and some schemes moved to new IDs on 1 Apr 2026 (SBI Scheme C - Tier I SM001004 → SM001026, LIC Scheme G - Tier I SM003007 → SM003027). Whatever the daily report lacks is looked up in that scheme's own NAV history (`scheme-wise-nav-report-excel`), which follows a scheme across its new ID; column F of `NPS Feed` notes when that happened.

### Daily eToro portfolio

`apps-script/EtoroFeed.gs` reads your real eToro portfolio through eToro's public API into an `eToro Feed` tab: one row per instrument (symbol, name, type, units, invested, value, P&L in USD), one per copy-trading portfolio, pending orders, cash, and a **Total** row. Value is priced from eToro's live rates: units × the current bid, converted to USD at eToro's rate.

1. In eToro: **Settings → Trading → API Key Management → Create New Key**, environment **Real**, permission **Read** (it can see the portfolio but never trade). You also need the public API key from the [eToro API portal](https://api-portal.etoro.com/). Your account must be verified for the option to appear.
2. In **Extensions → Apps Script**, add a script file, paste `EtoroFeed.gs`, and paste the updated `NavFeed.gs` (it adds the menu items). Save and reload the sheet.
3. **Net Worth → Set eToro keys** and paste both. They are kept in the script's user properties, private to your Google account: never in the sheet, this repo or the web app.
4. **Net Worth → Refresh eToro now**, then **Refresh eToro daily (3–4am IST, after the US close)**. Prices are live, so a run just after the US market closes (2:30am IST, 1:30am in the US summer) has the day's close. Apps Script runs a daily trigger at some minute within its hour.
5. Point the eToro line's *Current (Local)* on the Equity tab at the feed: `=VLOOKUP("Total",'eToro Feed'!A:F,6,FALSE)`.

The app lists each holding under Holdings → Investments → eToro, and *Worth a look* flags the feed if it hasn't refreshed for three days.

### Daily IBKR positions

`apps-script/IbkrFeed.gs` downloads an IBKR Flex Query (Open Positions and Cash Report) through the Flex Web Service into an `IBKR Feed` tab, in the account's base currency: one row per position, then cash and a **Total** row. Flex reports are statements, so values are as of the last close.

1. In IBKR Client Portal: **Performance & Reports → Flex Queries → Activity Flex Query → +**. Add **Open Positions** (Options: *Summary*; fields: Currency, FX Rate To Base, Asset Class, Sub Category, Symbol, Description, Quantity, Position Value, Cost Basis Money, Level Of Detail) and **Cash Report** (fields: Currency, Ending Cash); add **Account Information** (Currency) for the base currency. Period: *Last Business Day*, format *XML*. Save and note its **Query ID**.
2. On the same page, **Flex Web Service Configuration**: enable it and generate a **token**. It can only download reports.
3. In **Extensions → Apps Script**, add a script file, paste `IbkrFeed.gs`, and paste the updated `NavFeed.gs` (menu items). Save and reload the sheet.
4. **Net Worth → Set IBKR token** and enter the token and Query ID; they are kept in the script's user properties.
5. **Net Worth → Refresh IBKR now**, then **Refresh IBKR daily (as soon as the statement is out)**. IBKR publishes the statement for a session some hours after the US close, at no fixed time, so the script checks every hour from 2am to noon IST. Once it has the statement for the latest session (its *to* date), it stops until the next one; weekends cost nothing, and a US holiday just runs to noon. A failed try is left to the next hour, and only the noon one is reported in *Feed Status*. A manual refresh that gets the latest also stops the day's checks.
6. Point the IBKR line on the Equity tab at the feed: *Current (Local)* `=VLOOKUP("Total",'IBKR Feed'!A:F,6,FALSE)` and *NAV Date* `=INT(VLOOKUP("Total",'IBKR Feed'!A:H,8,FALSE))`.

**IBKR costs.** With a **Cash Transactions** section in the Flex Query (options *Withholding Tax*, *Broker Interest Paid*, *Other Fees*, *Commission Adjustments*, alongside *Deposits & Withdrawals*), and optionally a **Trades** section (Options: *Execution*; fields: Asset Class, Symbol, Buy/Sell, Quantity, Trade Date, Currency, FX Rate To Base, IB Commission, IB Commission Currency, Taxes, Trade ID, Level Of Detail), `IbkrFeed.gs` keeps what the account is charged in an `IBKR Costs` tab, adding new rows to what's there: commissions, currency conversion commissions, transaction taxes (stamp duty and the like), fees such as market data, margin interest, and tax withheld from dividends. A refund is a negative cost. The app shows this year's total and the last 12 months, each as a share of what's invested in the account, under Holdings → IBKR, below the invested bar, with what this year's is made of. With the period at *Last 365 Calendar Days*, the first refresh also brings in the past year. Fund expense ratios and bid/ask spreads come out of prices, not the account, so no statement lists them.

### Nightly record for "What changed"

Invested capital and net worth move by themselves from one day to the next: AED holdings are converted at the day's rate, and cash, deposits and loans count at their current balance. `apps-script/DailyLog.gs` records every Net Worth line (invested and current) and the AED → INR rate into a `Daily Log` tab each night. The app compares the sheet as it is now with the last day recorded before today and lists what moved, under **What changed** on the dashboard, split into what the market did and what the AED → INR move did. Overnight, before the morning feeds have moved anything, it shows the last full day instead: the last night's record against the one before. It only reads and writes the spreadsheet itself.

1. In **Extensions → Apps Script**, add a script file, paste `DailyLog.gs`, and paste the updated `NavFeed.gs` (menu items). Save and reload the sheet.
2. **Net Worth → Record daily log now**, then **Record daily log every night (11pm UAE)**.

The log also keeps the eToro and IBKR feeds' total invested each night, and the app turns the rise in those totals, and in the Mutual Funds line's invested, into **Monthly investments**. That's the change in each one's invested figure, not a list of transfers: profit from a sale left in a broker account counts too, and funds only move when their Invested column is updated. For IBKR the real deposits can be used instead: add a **Cash Transactions** section to the Flex Query (option *Deposits & Withdrawals*) and set its period to *Last 365 Calendar Days*; `IbkrFeed.gs` then keeps every deposit and withdrawal in an `IBKR Deposits` tab, adding new ones to what's there, and the app adds them up by month.

The section appears from the day after the first record. The same comparison against a week, a month and a year ago sits at the end of the dashboard under **Changes over time**; each opens once the log reaches back that far. *Worth a look* flags the log if it stops recording. Rows older than 400 days are removed.

### Monthly review, written by Claude

The **Monthly review** card, under the summary, gives the last finished month in a few lines: what was saved and its share of income, how that compares with earlier months, where money went, and how much of any change was the market or the AED → INR rate. The app works out the figures, with the same calculations as its cards, and **Write November's review** puts them in an `AI Review` tab. `apps-script/MonthlyReview.gs`, in the sheet, sends them to Claude (Claude Opus 5.5) and writes the note beside them, and the app shows it. The key never reaches the app.

1. In the [Claude Console](https://console.anthropic.com/), create an API key. API use is billed to the Console account, separately from any Claude subscription; a review costs a few cents.
2. In **Extensions → Apps Script**, add a script file, paste `MonthlyReview.gs`, and paste the updated `NavFeed.gs` (menu items). Save and reload the sheet.
3. **Net Worth → Set Claude key**. It's kept in the script's user properties, private to your Google account, and the `AI Review` tab is set up. It then asks when the key expires (like `2027-03-18`, or blank if it doesn't): that date alone goes in a `Keys` tab, and *Worth a look* says so from two weeks before it, and again once it has expired. Setting a new key the same way replaces the date.
4. **Net Worth → Write monthly reviews automatically (checks every 5 minutes)**.
5. In the app, after a month ends (and its income is on the Income tab), tap **Write *month*'s review**. It appears within about 5 minutes; tap Refresh. **Write again** asks for a fresh one.

Only what's in the tab's Facts column is sent: the month's saving and income, the monthly record, the biggest lines' changes from the daily log, and the titles of anything *Worth a look* flags. It's told to describe what happened, not to give advice. A failed try shows on the card and in *Feed Status*, and is tried again at the next check.

### Daily mutual fund NAVs

`apps-script/NavFeed.gs` pulls AMFI's official daily NAV file into a `NAV Feed` tab, a plain price list (code, NAV, NAV date, scheme name) that it rewrites on every refresh.

What you hold lives on the **Mutual Funds** tab, in two columns after NAV Date: **AMFI code** (from [NAVAll.txt](https://www.amfiindia.com/spages/NAVAll.txt)) and **Units** (from your CAS statement). Each fund's *Current* is `units × VLOOKUP(code, 'NAV Feed'!A:C, 2)` and its *NAV Date* is `VLOOKUP(code, 'NAV Feed'!A:C, 3)`. The script prices every code it finds there, so a new fund needs only its code and units.

1. In the sheet: **Extensions → Apps Script**, paste the file in and save, then reload the sheet.
2. **Net Worth → Refresh NAVs now**, then **Refresh NAVs daily (7am IST)**.

In the app, editing a fund then asks for units, invested amount and scheme code; its value follows from the NAV. Check each code's plan (Direct/Regular) and option (Growth/IDCW); NAV Feed's scheme-name column shows AMFI's full name so you can confirm.
