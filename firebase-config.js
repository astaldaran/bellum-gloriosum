/**
 * Bellum Gloriosum v2.0 — Optional Firebase Realtime Database Defaults
 *
 * PUBLIC REPO SAFETY: Leave `databaseURL` and `gmKey` BLANK in public
 * repositories (such as GitHub Pages). Random visitors will then land in
 * isolated Solo (Local) mode, while you configure your private Firebase URL,
 * random Room ID, and GM passphrase inside the app's "Live Sync" modal.
 *
 * Only fill these values in on a private repository or private self-host.
 * See FIREBASE_SETUP.md for the step-by-step free ($0/mo) setup guide.
 */
window.BELLUM_FIREBASE_CONFIG = {
  // Leave blank on public repos! Otherwise paste your Firebase RTDB URL, e.g.:
  // 'https://your-project-default-rtdb.firebaseio.com'
  databaseURL: '',

  // Default campaign room ID (lets one Firebase project host multiple campaigns).
  // For public hosting, generate a private random ID in-app using the "Rand" button.
  defaultRoom: 'bellum-gloriosum',

  // Leave blank on public repos! Optional default GM passphrase (private/self-host only).
  // Note: Anyone with the GM link (?gm=...) gets GM controls; share only the Player link with players.
  gmKey: ''
};
