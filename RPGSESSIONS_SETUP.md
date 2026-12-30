# RPG Sessions Story Point Sync Setup Guide (\$0/mo)

Bellum Gloriosum v2.0 can sync **Story Points** bidirectionally with any **RPG Sessions** table using only the GM's browser as the bridge:

```text
RPG Sessions API  ⇄  Free Cloudflare Worker (CORS proxy)  ⇄  GM Browser  ⇄  Firebase  ⇄  Players
```

- **Players need zero setup** (no RPG Sessions token, no Cloudflare account).
- **Your API token stays strictly in your GM browser's `localStorage`** — it is never written to Firebase, never included in Player Links, and never committed to GitHub.
- **Initial connect pulls from RPG Sessions** (RPG Sessions is the source of truth when you click Connect).
- **Adventurer-tier rate limits** are handled automatically via `X-RateLimit-*` headers, `429 Retry-After` backoff, and pausing polls whenever the GM tab is hidden.

---

## 1. Create an RPG Sessions API Token (~1 min)
1. Sign in to [RPG Sessions](https://app.rpgsessions.com/) (API access is available to Patreon supporters including **Adventurer** tier).
2. Open your **Profile / Account Settings → API Tokens**.
3. Create a new token with **both** scopes enabled:
   - `read` (required to list your tables and read Story Points)
   - `write` (required to push flips, spends, adds, and removes back to your table)
4. Copy the generated token (`rpgs_live_...`).

---

## 2. Deploy the Free Cloudflare Worker Proxy (~4 min)
Because `app.rpgsessions.com` does not currently send browser CORS headers, a tiny Cloudflare Worker relays the 3 Story Point API routes and adds CORS headers (free tier: **100,000 requests/day**, \$0/mo, no credit card required).

1. Sign up or log in at [dash.cloudflare.com](https://dash.cloudflare.com/).
2. In the left sidebar, go to **Workers & Pages → Create → Create Worker**.
3. Give it a name (e.g., `bellum-rpgs-proxy`) and click **Deploy**.
4. Click **Edit code**, delete the placeholder code, and paste the full contents of [`cloudflare-worker/rpgs-proxy.js`](cloudflare-worker/rpgs-proxy.js).
   - *If you forked this repo to your own domain:* update the first entry in `ALLOWED_ORIGINS` (`https://astaldaran.github.io`) to your own GitHub Pages / Netlify origin.
5. Click **Deploy** in the top right.
6. Copy your Worker URL — it looks like:
   ```text
   https://bellum-rpgs-proxy.<your-subdomain>.workers.dev
   ```

> **Note:** Leaving the Proxy URL **blank** points directly at `https://app.rpgsessions.com`, so if RPG Sessions ever adds browser CORS support in the future you can simply clear the Proxy URL field.

---

## 3. Connect Inside Bellum Gloriosum
1. Open your **GM Link** (or Solo Mode) in Bellum Gloriosum.
2. Click the **`Live` / `Solo (Local)`** status button in the top bar to open **Live Multiplayer Sync**.
3. Expand **RPG Sessions Story Point Sync**:
   - **CORS Proxy URL:** paste your `https://bellum-rpgs-proxy.<your-subdomain>.workers.dev` URL.
   - **API Token:** paste your `rpgs_live_...` token.
   - Click **`Load Tables`** — your active RPG Sessions games populate the dropdown.
   - Select your campaign table (or paste the Game UUID manually).
   - Choose a **Poll Interval** (default **`10s`**, recommended for Adventurer tier; pauses automatically when the tab is hidden).
   - Click **`Connect & Pull Story Points`**.
4. Bellum Gloriosum immediately pulls the table's current Light/Dark Story Points, updates all connected Players via Firebase, and shows a compact **`RPGS ●` / `↻`** status indicator right on the Story Points bar.

---

## How Sync & Rate Limits Behave on Game Night
- **All Story Point changes sync both ways:** manual badge flips, GM `+/-` buttons, ability spends (*War Sun Dread Strike*, *Crisis Point*, *Seize the Moment*, *Neuroglaive*, etc.), and Undo/Cancel Phase refunds.
- **Player flips relay automatically:** when a Player flips or spends a Story Point in Player View, Firebase delivers it to the GM tab, which pushes the matching flip to RPG Sessions (posting the usual chat message in RPG Sessions).
- **Live quota display:** inside the Live Sync modal you'll see your exact RPG Sessions quota (`Quota: remaining/limit`). If remaining quota drops below 25%, polling automatically slows down to stay within your Adventurer limit; on any `429`, it waits strictly for `Retry-After` before resuming.
- **Manual force sync:** click **`↻`** next to **`RPGS`** on the Story Points bar anytime to pull immediately without waiting for the next poll.
- **Stale poll protection:** in-flight `GET` polls are automatically discarded if you or a Player flip a point at the same instant, so flips never snap back or ping-pong.

---

## Troubleshooting
- **"Blocked by browser CORS or unreachable proxy":** Confirm your Worker URL starts with `https://`, ends in `.workers.dev` (no trailing slash needed), and includes your exact site origin in `ALLOWED_ORIGINS` (e.g. `https://astaldaran.github.io`, without the repo path).
- **401 / Invalid token:** Regenerate your `rpgs_live_...` token under your RPG Sessions profile and confirm there are no extra spaces.
- **Read-only warning:** Your token only has `read` scope — create a new token with both `read` and `write` checked.
