# RPG Sessions Integration Setup Guide (\$0/mo)

Bellum Gloriosum v2.0 can optionally connect to an **RPG Sessions** table using only the GM's browser as the bridge:

```text
RPG Sessions API  ⇄  Free Cloudflare Worker (CORS proxy)  ⇄  GM Browser  ⇄  Firebase  ⇄  Players
```

Everything stays **100% optional** — when not connected, Bellum Gloriosum works identically with zero extra buttons or external requests.

- **Players need zero setup** (no RPG Sessions token, no Cloudflare account).
- **Your API token stays strictly in your GM browser's `localStorage`** — it is never written to Firebase, never included in Player Links, and never committed to GitHub.
- **Hidden Fog-of-War Nemeses** are always redacted from public RPG Sessions chat posts.

### What Connects
1. **Story Points (bidirectional):** Initial connect pulls RPG Sessions as the source of truth; manual flips, GM `+/-` (down to `0`), ability spends, refunds, and Player flips via Firebase all stay synced.
2. **#1 Mass Combat & Dice Roller:** Defaults to **Roll in RPGS** (with an inline toggle to roll locally anytime). Submits full dice pools + manual symbols directly into RPG Sessions chat/Discord, reads back authoritative results for Casualties/Checklists/Crises, and records **One Last Push** single-die rerolls in RPG Sessions.
3. **#2 War Reports & Crisis Posts:** Choose your target **Chat & Roll Channel** inside the Live Sync modal. Auto-posts Phase Resolution summaries and Crisis Point declarations/outcomes (toggleable), plus manual **Post to RPGS** buttons on active Crisis cards, Phase Complete, and **Export Unified Logs** (automatically chunked & Fog-of-War redacted).
4. **#3 PC & Nemesis Sheet Sync:** Opt-in per character (click **`⚙`** on any PC or Nemesis). Pulls **Leadership ranks**, **Mass Combat talents**, **active Critical Injuries** (plus names & Wounds/Strain tooltip), and **character portraits** on connect or via **Sync Linked Sheets ↻**. **Battlefield Decapitation** also offers an inline **`+ Push to RPGS`** checkbox to add Critical Injuries directly onto a linked Nemesis's sheet.

---

## 1. Create an RPG Sessions API Token (~1 min)
1. Sign in to [RPG Sessions](https://app.rpgsessions.com/) (API access requires a Patreon supporter tier such as **Adventurer** — 250 req/min, 12,500/day).
2. Open your **Profile / Account Settings → API Tokens**.
3. Create a new token with **both** scopes enabled:
   - `read` (required to list tables, read Story Points, channels, roster, sheets, and roll results)
   - `write` (required to flip Story Points, submit rolls/rerolls, post chat messages, and push Battlefield Decapitation crits)
4. Copy the generated token (`rpgs_live_...`).

---

## 2. Deploy or Update the Free Cloudflare Worker Proxy (~4 min)
Because `app.rpgsessions.com` does not currently send browser CORS headers, a tiny Cloudflare Worker relays strictly the allowlisted RPG Sessions routes and adds CORS headers (free tier: **100,000 requests/day**, \$0/mo, no credit card required).

### First-Time Deploy
1. Sign up or log in at [dash.cloudflare.com](https://dash.cloudflare.com/).
2. Go to **Workers & Pages** → **Create application** (or **Create**).
3. Click **Start with Hello World!** → **Get started** *(do **not** use the Upload box — that is Cloudflare's static site uploader and rejects `.js` Worker files)*.
4. Name it `bellum-rpgs-proxy` and click **Deploy**.
5. After it finishes deploying, click **Edit code** (the `</>` icon in the top-right).
6. Select all and delete the starter Hello World code in `worker.js`, then paste the full contents of [`cloudflare-worker/rpgs-proxy.js`](cloudflare-worker/rpgs-proxy.js).
   - *If you forked this repo to your own domain:* update the first entry in `ALLOWED_ORIGINS` (`https://astaldaran.github.io`) to your own GitHub Pages / Netlify origin.
7. Click **Deploy** in the top-right.
8. Copy your Worker URL (e.g. `https://bellum-rpgs-proxy.<your-subdomain>.workers.dev`).

### Updating an Existing Worker (for Integrations #1, #2, #3)
If you already deployed the Worker for Story Points only, open your Worker in Cloudflare → click **Edit code** (`</>`) → replace `worker.js` with the latest [`cloudflare-worker/rpgs-proxy.js`](cloudflare-worker/rpgs-proxy.js) → click **Deploy**.

Allowlisted routes:
- `GET /api/v1/me`
- `GET /api/v1/games`
- `GET, POST /api/v1/game/<uuid>/destiny-pool`
- `GET /api/v1/game/<uuid>/rolls/context`
- `POST /api/v1/game/<uuid>/rolls/preview`
- `POST /api/v1/game/<uuid>/rolls`
- `GET /api/v1/game/<uuid>/rolls/<uuid>`
- `GET, POST /api/v1/game/<uuid>/rolls/<uuid>/actions`
- `POST /api/v1/game/<uuid>/messages`
- `GET /api/v1/game/<uuid>/roster`
- `GET /api/v1/game/<uuid>/character/<uuid>`
- `PATCH /api/v1/characters/<uuid>` (update Wounds/Strain current values)
- `POST /api/v1/characters/<uuid>/critical_injury`
- `PATCH|DELETE /api/v1/characters/<uuid>/critical_injury/<uuid>` (heal or remove Critical Injuries)

> **Note:** Leaving the Proxy URL **blank** points directly at `https://app.rpgsessions.com`, so if RPG Sessions adds browser CORS support later you can clear the Proxy URL field.

---

## 3. Connect Inside Bellum Gloriosum
1. Open your **GM Link** (or Solo Mode) in Bellum Gloriosum.
2. Click the **`Live` / `Solo (Local)`** status button in the top bar to open **Live Multiplayer Sync**.
3. Expand **RPG Sessions Integration**:
   - **CORS Proxy URL:** paste your `https://bellum-rpgs-proxy.<your-subdomain>.workers.dev` URL.
   - **API Token:** paste your `rpgs_live_...` token.
   - Click **`Load Tables`** and select your campaign table (or paste the Game UUID manually).
   - Choose a **Poll Interval** (`5s` or `10s` works easily within Adventurer's 250 req/min limit; pauses automatically when the tab is hidden).
   - Click **`Connect & Pull Story Points`**.
   - Once connected, pick your **Chat & Roll Channel** (defaults to `General`) and adjust the 3 toggles:
     - *Roll Mass Combat & Dice in RPG Sessions by default* (ON)
     - *Auto-post Phase Summaries & Crisis Points to RPG Sessions chat* (ON)
     - *Auto-sync linked PC/Nemesis sheets on connect* (ON)
4. To link characters (**#3**): click **`⚙`** on any PC or Nemesis → pick their sheet in **RPG Sessions Sheet Link** → click **Pull Stats ↻** → **Save Changes**.
   - *For Player Character write-back (Wounds, Strain, Critical Injuries):* the player must enable **GM Control** in that character's RPG Sessions sheet settings so the GM's API token has permission to edit the sheet.

---

## Troubleshooting
- **"Not found." / "No edit access (404)" when syncing Wounds, Strain, or Critical Injuries:** RPG Sessions returns `404` when the GM's API token does not have edit permission on that sheet. Ask the character owner to open their sheet in RPG Sessions → **Sheet Settings / Configuration** → enable **GM Control**.
- **"Route or method not allowed by proxy (Update your Cloudflare Worker...)":** Your Worker is running the older Story-Points-only script. Paste the latest [`cloudflare-worker/rpgs-proxy.js`](cloudflare-worker/rpgs-proxy.js) in Cloudflare **Edit code** and click **Deploy**.
- **"Blocked by browser CORS or unreachable proxy":** Confirm your Worker URL starts with `https://`, ends in `.workers.dev` (no trailing slash needed), and includes your exact site origin in `ALLOWED_ORIGINS` (e.g. `https://astaldaran.github.io`, without the repo path).
- **401 / Invalid token:** Regenerate your `rpgs_live_...` token under your RPG Sessions profile and confirm there are no extra spaces.
- **Read-only warning:** Your token only has `read` scope — create a new token with both `read` and `write` checked.
