/**
 * Bellum Gloriosum v2.0 — Cloudflare Worker CORS Proxy for RPG Sessions API
 *
 * Free tier ($0/mo, 100k requests/day, no credit card required).
 * See RPGSESSIONS_SETUP.md for the 5-minute paste-and-deploy instructions.
 *
 * Security:
 * - Strictly allowlists browser Origins (update ALLOWED_ORIGINS if you fork).
 * - Strictly allowlists only the routes needed for Story Point sync, Mass Combat
 *   dice rolling, war-report chat messages, and PC/Nemesis sheet sync:
 *     GET        /api/v1/me
 *     GET        /api/v1/games
 *     GET, POST  /api/v1/game/<uuid>/destiny-pool
 *     GET        /api/v1/game/<uuid>/rolls/context
 *     POST       /api/v1/game/<uuid>/rolls/preview
 *     POST       /api/v1/game/<uuid>/rolls
 *     GET        /api/v1/game/<uuid>/rolls/<uuid>
 *     GET, POST  /api/v1/game/<uuid>/rolls/<uuid>/actions
 *     POST       /api/v1/game/<uuid>/messages
 *     GET        /api/v1/game/<uuid>/roster
 *     GET        /api/v1/game/<uuid>/character/<uuid>
 *     PATCH      /api/v1/characters/<uuid>
 *     POST       /api/v1/characters/<uuid>/critical_injury
 *     PATCH, DEL /api/v1/characters/<uuid>/critical_injury/<uuid>
 * - Exposes X-RateLimit-* and Retry-After headers so Bellum Gloriosum can
 *   auto-pace polling to match your RPG Sessions Patreon tier (incl. Adventurer).
 */

const ALLOWED_ORIGINS = [
  'https://astaldaran.github.io',
  'http://localhost:8766',
  'http://127.0.0.1:8766',
  'http://localhost:8765',
  'http://127.0.0.1:8765'
];

const UPSTREAM = 'https://app.rpgsessions.com';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const UUID_DESTINY_RE = new RegExp(`^/api/v1/game/${UUID}/destiny-pool$`, 'i');
const UUID_ROLLS_CONTEXT_RE = new RegExp(`^/api/v1/game/${UUID}/rolls/context$`, 'i');
const UUID_ROLLS_PREVIEW_RE = new RegExp(`^/api/v1/game/${UUID}/rolls/preview$`, 'i');
const UUID_ROLLS_SUBMIT_RE = new RegExp(`^/api/v1/game/${UUID}/rolls$`, 'i');
const UUID_ROLL_GET_RE = new RegExp(`^/api/v1/game/${UUID}/rolls/${UUID}$`, 'i');
const UUID_ROLL_ACTIONS_RE = new RegExp(`^/api/v1/game/${UUID}/rolls/${UUID}/actions$`, 'i');
const UUID_MESSAGES_RE = new RegExp(`^/api/v1/game/${UUID}/messages$`, 'i');
const UUID_ROSTER_RE = new RegExp(`^/api/v1/game/${UUID}/roster$`, 'i');
const UUID_CHARACTER_RE = new RegExp(`^/api/v1/game/${UUID}/character/${UUID}$`, 'i');
const UUID_CHAR_PATCH_RE = new RegExp(`^/api/v1/characters/${UUID}$`, 'i');
const UUID_CHAR_CRIT_RE = new RegExp(`^/api/v1/characters/${UUID}/critical_injury$`, 'i');
const UUID_CHAR_CRIT_ITEM_RE = new RegExp(`^/api/v1/characters/${UUID}/critical_injury/${UUID}$`, 'i');

function isAllowedRoute(method, pathname) {
  if (pathname === '/api/v1/me' && method === 'GET') return true;
  if (pathname === '/api/v1/games' && method === 'GET') return true;
  if (UUID_DESTINY_RE.test(pathname) && (method === 'GET' || method === 'POST')) return true;
  if (UUID_ROLLS_CONTEXT_RE.test(pathname) && method === 'GET') return true;
  if (UUID_ROLLS_PREVIEW_RE.test(pathname) && method === 'POST') return true;
  if (UUID_ROLLS_SUBMIT_RE.test(pathname) && method === 'POST') return true;
  if (UUID_ROLL_GET_RE.test(pathname) && method === 'GET') return true;
  if (UUID_ROLL_ACTIONS_RE.test(pathname) && (method === 'GET' || method === 'POST')) return true;
  if (UUID_MESSAGES_RE.test(pathname) && method === 'POST') return true;
  if (UUID_ROSTER_RE.test(pathname) && method === 'GET') return true;
  if (UUID_CHARACTER_RE.test(pathname) && method === 'GET') return true;
  if (UUID_CHAR_PATCH_RE.test(pathname) && method === 'PATCH') return true;
  if (UUID_CHAR_CRIT_RE.test(pathname) && method === 'POST') return true;
  if (UUID_CHAR_CRIT_ITEM_RE.test(pathname) && (method === 'PATCH' || method === 'DELETE')) return true;
  return false;
}

function buildCorsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (!ALLOWED_ORIGINS.includes(origin)) {
      return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const corsHeaders = buildCorsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    if (!isAllowedRoute(request.method, url.pathname)) {
      return new Response(JSON.stringify({ error: 'Route or method not allowed by proxy' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Forward caller's Bearer token, or optionally fall back to a Worker secret (env.RPGS_API_TOKEN)
    const authHeader = request.headers.get('Authorization')
      || (env && env.RPGS_API_TOKEN ? `Bearer ${env.RPGS_API_TOKEN}` : '');

    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Missing Authorization header' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const upstreamHeaders = new Headers({
      Authorization: authHeader,
      Accept: 'application/json'
    });
    const fetchInit = {
      method: request.method,
      headers: upstreamHeaders
    };
    if (request.method === 'POST' || request.method === 'PATCH') {
      upstreamHeaders.set('Content-Type', 'application/json');
      fetchInit.body = await request.text();
    }

    const upstreamResp = await fetch(`${UPSTREAM}${url.pathname}${url.search}`, fetchInit);
    const respHeaders = new Headers(corsHeaders);
    const passthrough = [
      'Content-Type',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'Retry-After'
    ];
    for (const h of passthrough) {
      const val = upstreamResp.headers.get(h);
      if (val != null) respHeaders.set(h, val);
    }

    return new Response(await upstreamResp.arrayBuffer(), {
      status: upstreamResp.status,
      headers: respHeaders
    });
  }
};
