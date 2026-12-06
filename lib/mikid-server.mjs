// Sign-in through MIK ID on a product's server: a confidential client. The product has a server, keeps a secret
// (client_secret_basic, besides PKCE that MIK ID requires of every client) and decides access to its own data.
// The browser never sees the code exchange, a token or the secret: it carries only the sealed question between
// the two requests (a cookie of the product) and the answer of MIK ID to the product's own address.
//
// After the answer the product knows who the person is — { sub, name, email, emailVerified } — and which of its
// accounts that is decides linkDecision (./mikid-core.mjs), the same rule in every product.
//
//   const mikid = createServerClient({ clientId, clientSecret, redirectUri });   // from the environment
//   GET /auth/mikid           → const { url, sealed } = await mikid.start({ uiLocale });  cookie = sealed; 302 url
//   GET /auth/mikid/callback  → const answer = await mikid.finish(req.query string, cookie); clear the cookie
import { MIK_ID, newAttempt, authUrl, isAnswer, checkAttempt, readIdToken, claimsHold, b64url, fromB64url } from './mikid-core.mjs';

export { MIK_ID, ANSWER_MINUTES, linkDecision } from './mikid-core.mjs';

const TIMEOUT_MS = 10_000;
const signal = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined);

export function createServerClient({ issuer = MIK_ID, clientId, clientSecret, redirectUri, scope = 'openid profile email', fetch = globalThis.fetch, crypto = globalThis.crypto, now = () => Date.now() }) {
  // No defaults for a secret (security-code.md §5): a product that turns MIK ID on without it must not start
  for (const [name, value] of Object.entries({ clientId, clientSecret, redirectUri })) {
    if (typeof value !== 'string' || !value) throw new Error(`MIK ID: ${name} is required`);
  }
  let parsed = null;
  try { parsed = new URL(redirectUri); } catch { /* checked below */ }
  if (!parsed || !['https:', 'http:'].includes(parsed.protocol)) throw new Error('MIK ID: redirectUri must be an absolute https address');

  const text = new TextEncoder();
  let hmac;
  const key = () => (hmac ??= crypto.subtle.importKey('raw', text.encode(`mikid-attempt:${clientId}:${clientSecret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));

  // The question is kept by the browser between the two requests, sealed with a key of this product: a question
  // planted from elsewhere (another site under the same domain can set cookies) does not open.
  async function seal(attempt) {
    const body = b64url(text.encode(JSON.stringify(attempt)));
    const mac = b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await key(), text.encode(`mikid.${body}`))));
    return `${body}.${mac}`;
  }

  async function open(sealed) {
    if (typeof sealed !== 'string' || sealed.length > 2048) return null;
    const parts = sealed.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    try {
      if (!await crypto.subtle.verify('HMAC', await key(), fromB64url(parts[1]), text.encode(`mikid.${parts[0]}`))) return null;
      return JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
    } catch { return null; }
  }

  // The question: the address of MIK ID to send the person to, and the sealed attempt to keep until the answer
  async function start({ uiLocale } = {}) {
    const attempt = newAttempt({ crypto, now, redirectUri });
    return { url: await authUrl({ issuer, clientId, scope, attempt, crypto, uiLocale }), sealed: await seal(attempt) };
  }

  // The answer. `search` — the query of the address MIK ID sent the person back to; `sealed` — what start() gave.
  //   { status: 'none' }                  this is not an answer of MIK ID
  //   { status: 'failed', reason }        nobody is signed in (the reason is for the log, not for the person)
  //   { status: 'signed-in', person }     person = { sub, name, email, emailVerified }
  async function finish(search, sealed) {
    const q = new URLSearchParams(search);
    if (!isAnswer(q)) return { status: 'none' };
    const failed = (reason) => ({ status: 'failed', reason });
    const attempt = await open(sealed);
    const refused = checkAttempt(attempt, q, now);
    if (refused) return failed(refused);
    if (attempt.redirectUri !== redirectUri) return failed('state');

    let tokens;
    try {
      // RFC 6749 2.3.1: the id and the secret are form-encoded, then Basic. MIK ID secrets are url-safe characters.
      const basic = btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`);
      const res = await fetch(`${issuer}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basic}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: redirectUri, code_verifier: attempt.verifier }).toString(),
        signal: signal(),
      });
      if (!res.ok) return failed(`token:${res.status}`);
      tokens = await res.json();
    } catch { return failed('token:network'); }

    const claims = readIdToken(tokens?.id_token);
    if (!claims) return failed('id_token');
    if (!claimsHold(claims, { issuer, clientId, nonce: attempt.nonce, now })) return failed('claims');

    // The email and the name come from the userinfo endpoint (MIK ID keeps the ID token to what the protocol
    // needs). Its answer must be about the same person (Core 5.3.2). A product decides access by the email, so
    // without this answer nobody is signed in.
    let info;
    try {
      const res = await fetch(`${issuer}/me`, { headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: signal() });
      if (!res.ok) return failed(`userinfo:${res.status}`);
      info = await res.json();
    } catch { return failed('userinfo:network'); }
    if (!info || info.sub !== claims.sub) return failed('userinfo');

    const email = typeof info.email === 'string' ? info.email.trim().toLowerCase() : '';
    return {
      status: 'signed-in',
      person: {
        sub: claims.sub,
        name: typeof info.name === 'string' ? info.name.trim().slice(0, 120) : '',
        email: email || null,
        emailVerified: Boolean(email) && info.email_verified === true,
      },
    };
  }

  return { start, finish, seal, open };
}
