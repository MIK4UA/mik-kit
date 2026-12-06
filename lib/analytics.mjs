// The visit counter of MIK — Umami on our own server (LifeOS instance: _SYSTEM/site-stats). One address for every
// site; a site switches it on in mik-kit.config.mjs (`analytics`), and the kit adds the address to the CSP, writes
// the script tag and carries the event helper — no site keeps its own copy of any of it.
//
// Build side (Node): STATS_ORIGIN, analyticsCsp(), analyticsTag().
// Browser side: guardCounter() — before the counter script runs; track() — events from the site's own code.

export const STATS_ORIGIN = 'https://stats.mik4ua.pp.ua';

const SITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// What the CSP must allow when the counter is on: the script from the counter, its reports to the counter.
// A connect-src of its own replaces default-src for every request of the page, so 'self' is named too — same-origin
// calls of the site and the Cloudflare beacon's /cdn-cgi/rum keep working.
export function analyticsCsp(analytics) {
  if (!analytics) return {};
  return { 'script-src': [STATS_ORIGIN], 'connect-src': ["'self'", STATS_ORIGIN] };
}

// The script tag for the end of <body>. Put it AFTER the site's own module: both are deferred and run in document
// order, and the counter takes the page address the moment it runs — a sign-in code must be gone from it by then.
// `domains` — the live hosts of the site: on any other host (a local build, a test address) the counter stays silent.
export function analyticsTag({ websiteId, domains } = {}) {
  if (!SITE_ID.test(String(websiteId))) throw new Error('analytics: websiteId must be the id of the site in the counter (a UUID)');
  const hosts = [domains].flat().filter(Boolean);
  if (!hosts.length) throw new Error('analytics: name the live domains of the site — elsewhere the counter must stay silent');
  for (const h of hosts) if (!HOST.test(h)) throw new Error(`analytics: bad domain "${h}"`);
  return `<script defer src="${STATS_ORIGIN}/script.js" data-website-id="${websiteId}" data-domains="${hosts.join(',')}"></script>`;
}

// Query parameters that never reach the counter: answers of a sign-in (OpenID Connect / OAuth) and tokens.
export const SECRET_PARAMS = ['code', 'state', 'session_state', 'iss', 'token', 'access_token', 'id_token', 'refresh_token'];

function cleanAddress(value, base) {
  if (typeof value !== 'string' || !value.includes('?')) return value;
  try {
    const u = new URL(value, base);
    let changed = false;
    for (const p of SECRET_PARAMS) if (u.searchParams.has(p)) { u.searchParams.delete(p); changed = true; }
    if (!changed) return value;
    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(value);
    return absolute ? u.toString() : u.pathname + u.search + u.hash;
  } catch {
    return value;
  }
}

// Every report of the counter passes through here first (Umami: window.umamiConfig.beforeSend): the page address and
// the referrer lose the parameters above. Call it from the site's module, which runs before the counter script.
export function guardCounter(win = globalThis.window) {
  if (!win) return;
  const base = win.location?.href ?? 'https://invalid.local/';
  const previous = win.umamiConfig?.beforeSend;
  win.umamiConfig = {
    ...(win.umamiConfig ?? {}),
    beforeSend(type, payload) {
      const p = typeof previous === 'function' ? previous(type, payload) : payload;
      if (!p || typeof p !== 'object' || typeof p.then === 'function') return p;
      return { ...p, url: cleanAddress(p.url, base), referrer: cleanAddress(p.referrer, base) };
    },
  };
}

// An event from the site's own code: track('lead', { form: 'brief' }). Silent when the counter is blocked, not loaded
// or switched off — an event never breaks the page and never throws.
export function track(name, data, win = globalThis.window) {
  try {
    const umami = win?.umami;
    if (umami && typeof umami.track === 'function') umami.track(name, data);
  } catch { /* the counter is optional */ }
}
