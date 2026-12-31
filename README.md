# Strategic Dashboard v2.0 — *Bellum Gloriosum* (Multiplayer)

Real-time multiplayer edition of the *Genesys: Embers of the Imperium* strategic campaign dashboard, forked from the frozen **v1.0.0** standalone release.

## What's New in v2.0
- **Real-Time Sync (`sync.js`):**
  - Supports **Firebase Realtime Database** (\$0/mo Spark plan, always online — see [FIREBASE_SETUP.md](FIREBASE_SETUP.md)).
  - Includes **Local Multi-Tab Test Mode** (`BroadcastChannel` + `localStorage`) so you can test GM + Player + Live Phase Resolution across two browser tabs immediately with zero setup.
  - Falls back cleanly to **Solo (Local)** mode (`localStorage`) when disconnected.
- **Separate GM & Player Links:**
  - **Player Link** locks users to **Player View** (`PLAYER VIEW` pill, mode switch hidden) while keeping them in full control of their own zoom, search, collapsed panels, and modals.
  - **GM Link** grants full GM authority while retaining the **GM / Player preview toggle** (with a `Previewing Player View` pill when previewing).
- **Concurrent-Safe Slice Sync & Player Permissions:**
  - State is partitioned into `core`, `storyPoints`, per-PC `pcs/<id>`, `pcsOrder`, `fleets`, `logs`, and `liveResolution`.
  - Multiple players can simultaneously edit their own PC's **Leadership, Talents, and Critical Injuries**, **flip Story Points**, **move Allied fleets / PCs / Party**, and **roll in the standalone Dice Roller** into shared Roll History — without overwriting each other or modifying GM-only `core` state.
  - Local `meta.mode` (GM preview toggle) is never synced to other browsers.
- **Live Phase Resolution Spectator (Stage 2):**
  - When the GM opens **Resolve Phase**, Players automatically see a **non-blocking floating spectator drawer** (`#live-res-drawer`) showing:
    - Step progress bar & current stage (**Setup & Territory**, **🎲 Rolling Mass Combat**, **⚔ Assigning Casualties**)
    - Live dice pools, manual symbol modifiers, rolled dice faces (including **One Last Push** rerolls), and net results
    - Live casualty deltas, Triumph/Advantage/Surgeon/Crisis spends, spend checklist, and queued next-phase carryover chips
    - Hidden Nemeses remain masked inside the spectator view
  - Includes **`Map: Follow / Free`** toggle, **`Pop Out ↗`** separate browser window for second monitors, and **Minimize (`—`)**.
- **Online Presence Roster:** Shows connected GM and Player display names inside the **Live Sync** modal and live participant count in the top banner.
- **Optional RPG Sessions Integration (`rpgs-sync.js`):** Strictly optional GM-browser bridge (Players need zero setup/tokens; completely inert when disconnected). Supports bidirectional **Story Points**, **Mass Combat & Dice Rolling** (incl. One Last Push rerolls), **auto-posted Phase/Crisis reports & Export Logs** (Fog-of-War redacted), and **PC/Nemesis sheet sync** (portraits, Leadership, Mass Combat talents, Crits + optional Battlefield Decapitation crit write-back) — see [RPGSESSIONS_SETUP.md](RPGSESSIONS_SETUP.md).

## Quick Local Test (Zero Setup)
1. Serve this folder (e.g., `python3 -m http.server 8766 --bind 127.0.0.1`).
2. Open `http://localhost:8766`.
3. Click **`Solo (Local)`** in the top banner → **`Test Locally (Open Player Tab)`**.
4. Make edits on either tab or launch **`⚔ Resolve Phase`** on the GM tab to watch the Player tab update live (including the floating spectator drawer and `Pop Out ↗` window).

## Key Files
- `index.html` — Layout, top banner sync controls, and `#live-res-drawer` container.
- `styles.css` — Dark space-navy theme plus v2.0 multiplayer and spectator drawer styles.
- `data.js` — Sectors, regions, factions, base64 logos, talents, abilities, rules, dice math, and initial initiative state.
- `firebase-config.js` — Optional default Firebase Realtime Database config (leave blank on public repos; configure in-app with a private random Room ID).
- `sync.js` — `window.BELLUM_SYNC` real-time engine (Firebase + Local Multi-Tab Test + Solo fallback).
- `rpgs-sync.js` — `window.BELLUM_RPGS` optional RPG Sessions bridge (Story Points, Dice Rolls, Chat Reports, Sheet Sync; localStorage-only credentials).
- `cloudflare-worker/rpgs-proxy.js` — Copy-paste free Cloudflare Worker CORS proxy for RPG Sessions API routes.
- `app.js` — Campaign dashboard controller, Initiative tracker, Phase Resolution wizard, and Live Spectator integration.
- `FIREBASE_SETUP.md` — Step-by-step free Firebase + GitHub Pages / Netlify deployment guide.
- `RPGSESSIONS_SETUP.md` — Step-by-step free Cloudflare Worker + RPG Sessions integration guide.
