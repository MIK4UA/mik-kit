// Sign-in through MIK ID from the browser: a public client (no secret exists — everything bundled into a page is
// public). Moved here from the site mik4ua.pp.ua (src/auth/oidc.js, 24.11.2026) as the kit's one browser client.
//
// The site asks MIK ID who the visitor is and keeps only the name, in this browser, for `days`. The tokens are
// used once — to ask the name — and are never stored. Nothing here decides access to anything: a product that
// decides access signs people in on its server (./mikid-server.mjs).
//
// Everything the module touches comes from outside (storage, fetch, crypto, clock), so test/mikid.test.mjs runs
// it without a browser.
import { MIK_ID, newAttempt, authUrl, isAnswer, checkAttempt, readIdToken, claimsHold } from './mikid-core.mjs';

export { MIK_ID } from './mikid-core.mjs';

const PENDING = 'mikid.pending';   // a sign-in in progress: lives in the tab until MIK ID answers
const MEMORY = 'mikid.me';         // who signed in: the name and until when the site remembers it

export function createBrowserClient({ issuer = MIK_ID, clientId, scope = 'openid profile', days = 30, pending, memory, fetch, crypto, now = () => Date.now() }) {
  const read = (store, key) => { try { return JSON.parse(store.getItem(key)); } catch { return null; } };
  const write = (store, key, value) => { try { store.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
  const drop = (store, key) => { try { store.removeItem(key); } catch { /* nothing to drop */ } };

  // The address of MIK ID to send the visitor to. `null` when the browser cannot keep the attempt: its answer
  // could not be checked, so the question is not asked.
  async function signInUrl({ redirectUri, uiLocale }) {
    const attempt = newAttempt({ crypto, now, redirectUri });
    if (!write(pending, PENDING, attempt)) return null;
    return authUrl({ issuer, clientId, scope, attempt, crypto, uiLocale });
  }

  // The visitor is back; `search` is the query of the address they came back with. Answers
  //   { status: 'none' }               this is not an answer of MIK ID
  //   { status: 'signed-in', me }      me = { name, until }
  //   { status: 'failed', reason }     nobody is signed in
  async function complete(search) {
    const q = new URLSearchParams(search);
    if (!isAnswer(q)) return { status: 'none' };
    const attempt = read(pending, PENDING);
    drop(pending, PENDING);                                          // an attempt is answered once
    const failed = (reason) => ({ status: 'failed', reason });
    const refused = checkAttempt(attempt, q, now);
    if (refused) return failed(refused);

    let tokens;
    try {
      const res = await fetch(`${issuer}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: attempt.redirectUri, client_id: clientId, code_verifier: attempt.verifier }).toString(),
      });
      if (!res.ok) return failed(`token:${res.status}`);
      tokens = await res.json();
    } catch { return failed('token:network'); }

    const claims = readIdToken(tokens?.id_token);
    if (!claims) return failed('id_token');
    if (!claimsHold(claims, { issuer, clientId, nonce: attempt.nonce, now })) return failed('claims');

    // The name is asked from the userinfo endpoint. Its answer must be about the same person (Core 5.3.2).
    // If the name cannot be asked, the visitor is still signed in — without a name.
    let name = '';
    try {
      const res = await fetch(`${issuer}/me`, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      if (res.ok) {
        const info = await res.json();
        if (info.sub !== claims.sub) return failed('userinfo');
        if (typeof info.name === 'string') name = info.name.trim().slice(0, 120);
      }
    } catch { /* no name */ }

    const me = { name, until: now() + days * 24 * 60 * 60 * 1000 };
    write(memory, MEMORY, me);
    return { status: 'signed-in', me };
  }

  // Who the site remembers in this browser (null — nobody, or the memory is over)
  function current() {
    const me = read(memory, MEMORY);
    if (me && typeof me.name === 'string' && typeof me.until === 'number' && me.until > now()) return { name: me.name, until: me.until };
    if (me !== null) drop(memory, MEMORY);
    return null;
  }

  const forget = () => drop(memory, MEMORY);

  return { signInUrl, complete, current, forget };
}
