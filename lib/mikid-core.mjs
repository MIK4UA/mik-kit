// Sign-in through MIK ID (mikhail/projects/mik-id): OpenID Connect, authorization code with PKCE.
// The rules every MIK product keeps when it asks MIK ID who a person is and reads the answer — written once here,
// used by the browser client (./mikid.mjs) and the server client (./mikid-server.mjs).
//
// Only Web APIs (fetch, crypto.getRandomValues, crypto.subtle, TextEncoder, btoa/atob): the same code runs in a
// browser and in Node 20+.

export const MIK_ID = 'https://id.mik4ua.pp.ua';
export const ANSWER_MINUTES = 15;   // an answer that comes later than this after the question is refused

export const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64url = (text) => Uint8Array.from(atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const random = (crypto, n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

// A new question: its state, nonce and PKCE verifier are never shared with another question
export function newAttempt({ crypto, now, redirectUri }) {
  return { state: random(crypto, 16), nonce: random(crypto, 16), verifier: random(crypto, 32), redirectUri, at: now() };
}

// The address of MIK ID that asks the question. Only the hash of the verifier leaves; the verifier stays.
export async function authUrl({ issuer, clientId, scope, attempt, crypto, uiLocale }) {
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(attempt.verifier))));
  const q = new URLSearchParams({
    client_id: clientId, response_type: 'code', scope, redirect_uri: attempt.redirectUri,
    state: attempt.state, nonce: attempt.nonce, code_challenge: challenge, code_challenge_method: 'S256',
  });
  if (uiLocale) q.set('ui_locales', uiLocale);
  return `${issuer}/auth?${q}`;
}

// Is this address an answer of MIK ID at all? (anything else — a plain visit, a link with utm — is left alone)
export const isAnswer = (q) => q.has('state') && (q.has('code') || q.has('error'));

// Checked before anything is sent anywhere: the answer is to our own question, and in time.
// null — go on; otherwise the reason nobody is signed in.
export function checkAttempt(attempt, q, now) {
  if (!attempt || typeof attempt.state !== 'string' || attempt.state !== q.get('state')) return 'state';   // not the answer to our question
  if (typeof attempt.at !== 'number' || now() - attempt.at > ANSWER_MINUTES * 60 * 1000 || now() < attempt.at) return 'late';
  if (q.has('error')) return `refused:${q.get('error')}`;
  return null;
}

// The ID token came straight from MIK ID over TLS, as the answer of its token endpoint, so its signature needs no
// second check (OpenID Connect Core 3.1.3.7, item 6); what it says is checked: who issued it, for whom, for this
// very question, about one person, and that it is still valid.
export function readIdToken(idToken) {
  try { return JSON.parse(new TextDecoder().decode(fromB64url(String(idToken).split('.')[1]))); } catch { return null; }
}

export function claimsHold(claims, { issuer, clientId, nonce, now }) {
  if (!claims || typeof claims !== 'object') return false;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== issuer || !audience.includes(clientId) || claims.nonce !== nonce) return false;
  if (audience.length > 1 && claims.azp !== undefined && claims.azp !== clientId) return false;   // Core 3.1.3.7, items 4–5
  return typeof claims.sub === 'string' && claims.sub !== '' && typeof claims.exp === 'number' && claims.exp * 1000 > now();
}

// Which account of the product this person is. The rule of every MIK product (README «Sign in through MIK ID»):
//   1. the account that already carries this person's MIK ID;
//   2. else the one account under the email MIK ID confirmed — and it then carries this MIK ID;
//   3. else the product's own gate decides about a new account (`new`).
// Without a confirmed email nothing is joined and nothing new is made: the person may already have an account
// there under another sign-in (Google), and a second one would split their data. Two accounts under one email,
// or an account that carries another MIK ID, are never chosen between silently.
//   person   — { sub, email, emailVerified } from the server client
//   bySub    — the account whose MIK ID is person.sub, or null
//   byEmail  — the accounts under person.email: [{ id, mikidSub }]
// → { action: 'use' | 'link', account } | { action: 'new' } | { action: 'refuse', reason: 'no-email' | 'ambiguous' | 'taken' }
export function linkDecision(person, { bySub = null, byEmail = [] } = {}) {
  if (bySub) return { action: 'use', account: bySub };
  if (!(person && person.emailVerified === true && typeof person.email === 'string' && person.email)) return { action: 'refuse', reason: 'no-email' };
  if (byEmail.length > 1) return { action: 'refuse', reason: 'ambiguous' };
  if (byEmail.length === 1) {
    const account = byEmail[0];
    if (account.mikidSub && account.mikidSub !== person.sub) return { action: 'refuse', reason: 'taken' };
    return { action: 'link', account };
  }
  return { action: 'new' };
}
