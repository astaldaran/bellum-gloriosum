# Firebase Realtime Database Setup Guide (\$0/mo)

Bellum Gloriosum v2.0 uses **Firebase Realtime Database** (Spark free plan — no credit card required, always online, never auto-pauses) paired with any static host (**GitHub Pages** or **Netlify**).

Estimated one-time setup: **~10–15 minutes**.

---

## 1. Create a Free Firebase Project
1. Go to [Firebase Console](https://console.firebase.google.com/) and sign in with a Google account.
2. Click **Add project** (or **Create a project**), give it a name such as `bellum-gloriosum`, and disable Google Analytics (not needed).
3. Stay on the **Spark (Free)** plan.

## 2. Create the Realtime Database
1. In the left sidebar, open **Build → Realtime Database**.
2. Click **Create Database**, choose a region near you, and select **Start in test mode** (we will tighten rules in Step 3).
3. Copy your **Database URL** shown at the top of the data view — it looks like:
   ```text
   https://bellum-gloriosum-default-rtdb.firebaseio.com
   ```

## 3. Paste Database Rules
Open the **Rules** tab inside Realtime Database and replace the contents with:

```json
{
  "rules": {
    "rooms": {
      "$roomId": {
        ".read": true,
        ".write": true,
        "slices": {
          "$sliceKey": {
            ".validate": "newData.hasChildren() || !newData.exists()"
          }
        },
        "liveResolution": {
          ".validate": "newData.hasChildren(['json', 'clientId', 'seq']) || !newData.exists()"
        },
        "presence": {
          "$clientId": {
            ".validate": "newData.hasChildren(['role', 'label', 'onlineAt']) || !newData.exists()"
          }
        },
        "meta": {
          "gmKeyHash": {
            ".validate": "newData.isString()"
          }
        }
      }
    }
  }
}
```

Click **Publish**.

> **Note on trust model:** As chosen for v2.0, Fog of War (hidden Nemeses, hidden inactive fleets, and secret log entries) is enforced in the Player UI so the live table stays clean, while keeping setup simple without requiring per-player accounts or login screens. Anyone with your secret **GM Link** (`?gm=...`) gets GM controls; share only the **Player Link** (`?role=player`) in Discord.

## 4. Connect the App to Your Database

You have two options:

- **Option A — Bake defaults into `firebase-config.js` (Recommended for Discord sharing):**
  Edit `firebase-config.js` before pushing to GitHub Pages / Netlify:
  ```js
  window.BELLUM_FIREBASE_CONFIG = {
    databaseURL: 'https://bellum-gloriosum-default-rtdb.firebaseio.com',
    defaultRoom: 'bellum-gloriosum',
    gmKey: 'pick-a-secret-passphrase'
  };
  ```
  When baked in, players can open your clean site URL (or `?role=player` link) with no `?db=` parameter required.

- **Option B — Configure in-app (no file edits):**
  Click **`Solo (Local)`** in the top bar → paste your **Firebase Realtime Database URL**, choose a **Room ID**, generate a **GM Passphrase**, and click **`Connect to Firebase & Sync`**. The generated **Player Link** includes `?db=...` automatically.

## 5. Host the App for Free

### GitHub Pages
1. Push this repository (`bellum-gloriosum-v2`) to GitHub.
2. Open the repo's **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, pick **`main`** and **`/ (root)`**, and click **Save**.
4. Wait ~1 minute — your app is live at `https://<your-username>.github.io/<repo-name>/`.

### Netlify Drop (Alternative)
1. Visit [app.netlify.com/drop](https://app.netlify.com/drop).
2. Drag and drop the `bellum-gloriosum-v2/` folder.

## 6. Share Links on Game Night
Open the **`Live`** status button in the top bar:
- **Player Link (`?role=player`):** Post this in Discord — players are locked to **Player View** and automatically receive live updates and the **Live Phase Resolution** spectator panel.
- **GM Link (`?gm=...`):** Bookmark privately — gives full GM authority while preserving the **GM / Player preview toggle** so you can check what players see anytime.
- **Reset/Backup:** Use **Export JSON** regularly from GM Mode to keep local backups of your campaign.

## Troubleshooting
- **Status stuck on `Connecting...`:** Confirm the Realtime Database URL starts with `https://`, ends with `.firebaseio.com` (or `.firebasedatabase.app`), and has Rules published.
- **GM Link opens in Player View:** Check that the `?gm=...` passphrase matches the passphrase used when the room was first created (`rooms/<roomId>/meta/gmKeyHash`).
- **Offline / No Firebase yet:** Click **Test Locally (Open Player Tab)** inside the Live Sync modal to test GM + Player sync + Live Phase Resolution across two browser tabs with zero setup.
