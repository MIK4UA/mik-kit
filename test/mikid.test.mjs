// The browser client of MIK ID — moved from the site mik4ua.pp.ua together with these tests (06.12.2026).
// What it must hold, whoever changes it: the site trusts only the answer to its own question, from MIK ID, for
// this site, still valid; it keeps the name and nothing else; an answer works once.
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createBrowserClient as createOidcClient } from '../lib/mikid.mjs';

const ISSUER = 'https://id.example';
const CLIENT = 'showcase';
const PAGE = 'https://site.example/ru/';
const DAY = 24 * 60 * 60 * 1000;

const store = () => {
  const data = new Map();
  return { data, getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { data.set(k, String(v)); }, removeItem: k => { data.delete(k); } };
};
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

// MIK ID stand-in: answers as the service does (tests/service.test.mjs of mik-id: /token gives id_token and
// access_token, /me gives sub and name for the bearer token)
function world({ claims = {}, info = {}, tokenStatus = 200, meStatus = 200 } = {}) {
  const w = { clock: 1_800_000_000_000, calls: [], pending: store(), memory: store() };
  w.fetch = async (url, init = {}) => {
    w.calls.push({ url, init });
    if (url === `${ISSUER}/token`) {
      const form = new URLSearchParams(init.body);
      const attempt = JSON.parse(w.sent);
      const ok = tokenStatus === 200 && form.get('code') === 'c0de' && form.get('client_id') === CLIENT && form.get('redirect_uri') === PAGE
        && createHash('sha256').update(form.get('code_verifier')).digest('base64url') === w.challenge && form.get('grant_type') === 'authorization_code';
      const body = { access_token: 'at-1', token_type: 'Bearer', expires_in: 3600, id_token: jwt({ iss: ISSUER, aud: CLIENT, sub: 'person-1', nonce: attempt.nonce, exp: w.clock / 1000 + 3600, ...claims }) };
      return { ok, status: ok ? 200 : (tokenStatus === 200 ? 400 : tokenStatus), json: async () => (ok ? body : { error: 'invalid_grant' }) };
    }
    if (url === `${ISSUER}/me`) {
      const ok = meStatus === 200 && init.headers.Authorization === 'Bearer at-1';
      return { ok, status: ok ? 200 : 401, json: async () => ({ sub: 'person-1', name: 'Ада Лавлейс', ...info }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  w.client = createOidcClient({ issuer: ISSUER, clientId: CLIENT, pending: w.pending, memory: w.memory, fetch: w.fetch, crypto: globalThis.crypto, now: () => w.clock });
  // the visitor goes to MIK ID and comes back with its answer
  w.ask = async () => {
    const url = new URL(await w.client.signInUrl({ redirectUri: PAGE, uiLocale: 'ru' }));
    w.sent = w.pending.data.get('mikid.pending');
    w.challenge = url.searchParams.get('code_challenge');
    w.state = url.searchParams.get('state');
    return url;
  };
  return w;
}

test('the question to MIK ID: authorization code with PKCE, the page to come back to, nothing secret in the address', async () => {
  const w = world();
  const url = await w.ask();
  assert.strictEqual(url.origin + url.pathname, `${ISSUER}/auth`);
  const p = Object.fromEntries(url.searchParams);
  assert.deepStrictEqual([p.client_id, p.response_type, p.scope, p.redirect_uri, p.code_challenge_method, p.ui_locales], [CLIENT, 'code', 'openid profile', PAGE, 'S256', 'ru']);
  const attempt = JSON.parse(w.sent);
  assert.strictEqual(createHash('sha256').update(attempt.verifier).digest('base64url'), p.code_challenge, 'the challenge is the hash of the verifier');
  assert.ok(attempt.verifier.length >= 43 && p.state === attempt.state && p.nonce === attempt.nonce);
  assert.ok(!url.href.includes(attempt.verifier), 'the verifier stays in the browser');
  // two questions never share state, nonce or verifier
  const again = JSON.parse((await w.ask(), w.sent));
  assert.ok(again.state !== attempt.state && again.nonce !== attempt.nonce && again.verifier !== attempt.verifier);
});

test('the answer of MIK ID signs the visitor in: the site keeps the name for thirty days and no token', async () => {
  const w = world();
  await w.ask();
  const answer = await w.client.complete(`?code=c0de&state=${w.state}`);
  assert.deepStrictEqual(answer, { status: 'signed-in', me: { name: 'Ада Лавлейс', until: w.clock + 30 * DAY } });
  assert.deepStrictEqual(w.client.current(), answer.me);
  assert.deepStrictEqual([...w.memory.data.keys()], ['mikid.me']);
  const kept = [...w.memory.data.values(), ...w.pending.data.values()].join(' ');
  assert.ok(!kept.includes('at-1') && !kept.includes('person-1') && !kept.includes('eyJ') && w.pending.data.size === 0, 'no token, no identifier, no attempt is left');
  assert.deepStrictEqual(w.calls.map(c => c.url), [`${ISSUER}/token`, `${ISSUER}/me`]);
  // the same answer a second time is nobody's answer: the code and the attempt work once
  assert.deepStrictEqual(await w.client.complete(`?code=c0de&state=${w.state}`), { status: 'failed', reason: 'state' });
  // the memory ends by itself, and the visitor can end it
  w.clock += 30 * DAY + 1;
  assert.strictEqual(w.client.current(), null);
  assert.strictEqual(w.memory.data.size, 0);
  w.clock -= DAY;
  await w.ask();
  await w.client.complete(`?code=c0de&state=${w.state}`);
  w.client.forget();
  assert.strictEqual(w.client.current(), null);
});

test('an address that is not an answer of MIK ID is left alone', async () => {
  const w = world();
  await w.ask();
  for (const search of ['', '?utm_source=x', '?code=c0de', '?state=abc', '?error=access_denied']) {
    assert.deepStrictEqual(await w.client.complete(search), { status: 'none' }, search);
  }
  assert.strictEqual(w.pending.data.size, 1, 'the attempt in progress is untouched');
  assert.strictEqual(w.calls.length, 0);
});

test('nobody is signed in by an answer the site did not ask for, by a refusal, or by a late answer', async () => {
  // somebody else's state (a link sent to the visitor with a code in it)
  let w = world();
  await w.ask();
  assert.deepStrictEqual(await w.client.complete('?code=c0de&state=not-ours'), { status: 'failed', reason: 'state' });
  assert.strictEqual(w.calls.length, 0, 'the code of a stranger is never sent anywhere');
  assert.strictEqual(w.client.current(), null);
  // no question was asked in this tab at all
  w = world();
  assert.deepStrictEqual(await w.client.complete('?code=c0de&state=abc'), { status: 'failed', reason: 'state' });
  // MIK ID refused
  w = world();
  await w.ask();
  assert.deepStrictEqual(await w.client.complete(`?error=access_denied&state=${w.state}`), { status: 'failed', reason: 'refused:access_denied' });
  // the answer came after a quarter of an hour
  w = world();
  await w.ask();
  w.clock += 16 * 60 * 1000;
  assert.deepStrictEqual(await w.client.complete(`?code=c0de&state=${w.state}`), { status: 'failed', reason: 'late' });
  assert.strictEqual(w.calls.length, 0);
});

test('the answer must be from MIK ID, for this site, for this attempt, still valid, and about one person', async () => {
  const cases = [
    [{ claims: { iss: 'https://evil.example' } }, 'claims'],
    [{ claims: { aud: 'another-product' } }, 'claims'],
    [{ claims: { nonce: 'replayed' } }, 'claims'],
    [{ claims: { exp: 1 } }, 'claims'],
    [{ claims: { sub: '' } }, 'claims'],
    [{ info: { sub: 'person-2' } }, 'userinfo'],
    [{ tokenStatus: 400 }, 'token:400'],
  ];
  for (const [setup, reason] of cases) {
    const w = world(setup);
    await w.ask();
    assert.deepStrictEqual(await w.client.complete(`?code=c0de&state=${w.state}`), { status: 'failed', reason }, JSON.stringify(setup));
    assert.strictEqual(w.client.current(), null, JSON.stringify(setup));
  }
  // an audience given as a list that names this site is accepted
  const w = world({ claims: { aud: ['another-product', CLIENT] } });
  await w.ask();
  assert.strictEqual((await w.client.complete(`?code=c0de&state=${w.state}`)).status, 'signed-in');
});

test('without the name the visitor is still signed in; a browser that keeps nothing asks no question', async () => {
  for (const setup of [{ meStatus: 401 }, { info: { name: undefined } }, { info: { name: '   ' } }]) {
    const w = world(setup);
    await w.ask();
    const answer = await w.client.complete(`?code=c0de&state=${w.state}`);
    assert.deepStrictEqual([answer.status, answer.me.name], ['signed-in', ''], JSON.stringify(setup));
  }
  const long = world({ info: { name: 'я'.repeat(500) } });
  await long.ask();
  assert.strictEqual((await long.client.complete(`?code=c0de&state=${long.state}`)).me.name.length, 120);
  // storage is forbidden: the attempt cannot be kept, so there is no address to go to
  const closed = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
  const client = createOidcClient({ issuer: ISSUER, clientId: CLIENT, pending: closed, memory: closed, fetch: async () => { throw new Error('no network'); }, crypto: globalThis.crypto });
  assert.strictEqual(await client.signInUrl({ redirectUri: PAGE }), null);
  assert.strictEqual(client.current(), null);
  client.forget();
  // a damaged memory is nobody
  const w = world();
  w.memory.setItem('mikid.me', '{"name":5,"until":"tomorrow"}');
  assert.strictEqual(w.client.current(), null);
  w.memory.setItem('mikid.me', 'not json');
  assert.strictEqual(w.client.current(), null);
});
