// The server client of MIK ID and the rule that picks the product's account. What they must hold, whoever changes
// them: a product signs in only the answer to its own sealed question, from MIK ID, for this product, still valid,
// about one person; the secret travels only to MIK ID's token endpoint; an email counts only when MIK ID confirmed
// it; an account is joined only through that email, and never chosen between two silently.
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createServerClient, linkDecision, ANSWER_MINUTES } from '../lib/mikid-server.mjs';

const ISSUER = 'https://id.example';
const CLIENT = 'portavia';
const SECRET = 'portavia-secret-0123456789abcdef';
const BACK = 'https://product.example/auth/mikid/callback';

const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

// MIK ID stand-in: answers as the service does (mik-id tests/service.test.mjs: /token gives id_token and
// access_token to a client that proves itself, /me gives sub, name and the confirmed email for the bearer token)
function world({ claims = {}, info = {}, tokenStatus = 200, meStatus = 200, secret = SECRET } = {}) {
  const w = { clock: 1_800_000_000_000, calls: [] };
  w.fetch = async (url, init = {}) => {
    w.calls.push({ url, init });
    if (url === `${ISSUER}/token`) {
      const form = new URLSearchParams(init.body);
      const [id, pass] = Buffer.from(String(init.headers.Authorization).replace(/^Basic /, ''), 'base64').toString().split(':').map(decodeURIComponent);
      const ok = tokenStatus === 200 && id === CLIENT && pass === SECRET && form.get('code') === 'c0de' && form.get('redirect_uri') === BACK
        && createHash('sha256').update(form.get('code_verifier') || '').digest('base64url') === w.challenge && form.get('grant_type') === 'authorization_code';
      const body = { access_token: 'at-1', token_type: 'Bearer', expires_in: 3600, id_token: jwt({ iss: ISSUER, aud: CLIENT, sub: 'person-1', nonce: w.nonce, exp: w.clock / 1000 + 3600, ...claims }) };
      return { ok, status: ok ? 200 : (tokenStatus === 200 ? 400 : tokenStatus), json: async () => (ok ? body : { error: 'invalid_grant' }) };
    }
    if (url === `${ISSUER}/me`) {
      const ok = meStatus === 200 && init.headers.Authorization === 'Bearer at-1';
      return { ok, status: ok ? 200 : meStatus, json: async () => ({ sub: 'person-1', name: 'Ада Лавлейс', email: 'Ada@Example.org', email_verified: true, ...info }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  w.client = createServerClient({ issuer: ISSUER, clientId: CLIENT, clientSecret: secret, redirectUri: BACK, fetch: w.fetch, now: () => w.clock });
  // the person goes to MIK ID with the question; the product keeps the sealed attempt in its cookie
  w.ask = async (opts) => {
    const { url, sealed } = await w.client.start(opts);
    const u = new URL(url);
    w.sealed = sealed;
    w.challenge = u.searchParams.get('code_challenge');
    w.state = u.searchParams.get('state');
    w.nonce = u.searchParams.get('nonce');
    return u;
  };
  return w;
}

test('the question to MIK ID: code with PKCE, the email asked, the attempt sealed, nothing secret in the address', async () => {
  const w = world();
  const url = await w.ask({ uiLocale: 'uk' });
  assert.strictEqual(url.origin + url.pathname, `${ISSUER}/auth`);
  const p = Object.fromEntries(url.searchParams);
  assert.deepStrictEqual([p.client_id, p.response_type, p.scope, p.redirect_uri, p.code_challenge_method, p.ui_locales], [CLIENT, 'code', 'openid profile email', BACK, 'S256', 'uk']);
  const attempt = await w.client.open(w.sealed);
  assert.strictEqual(createHash('sha256').update(attempt.verifier).digest('base64url'), p.code_challenge, 'the challenge is the hash of the verifier');
  assert.ok(attempt.verifier.length >= 43 && p.state === attempt.state && p.nonce === attempt.nonce && attempt.redirectUri === BACK);
  assert.ok(!url.href.includes(attempt.verifier) && !url.href.includes(SECRET), 'the verifier and the secret stay with the product');
  assert.ok(!w.sealed.includes(SECRET));
  const first = attempt;
  await w.ask();
  const again = await w.client.open(w.sealed);
  assert.ok(again.state !== first.state && again.nonce !== first.nonce && again.verifier !== first.verifier, 'two questions share nothing');
  assert.strictEqual(w.calls.length, 0);
});

test('the answer signs the person in: the secret goes to the token endpoint only, the person comes with the confirmed email', async () => {
  const w = world();
  await w.ask();
  const answer = await w.client.finish(`?code=c0de&state=${w.state}`, w.sealed);
  assert.deepStrictEqual(answer, { status: 'signed-in', person: { sub: 'person-1', name: 'Ада Лавлейс', email: 'ada@example.org', emailVerified: true } });
  assert.deepStrictEqual(w.calls.map(c => c.url), [`${ISSUER}/token`, `${ISSUER}/me`]);
  const [token, me] = w.calls;
  assert.ok(!token.init.body.includes(SECRET) && !token.init.body.includes('client_secret'), 'the secret is in the Basic header, not in the body');
  assert.ok(!JSON.stringify(me.init).includes(SECRET), 'the secret never goes to userinfo');
});

test('an address that is not an answer of MIK ID is left alone', async () => {
  const w = world();
  await w.ask();
  for (const search of ['', '?utm_source=x', '?code=c0de', '?state=abc', '?error=access_denied']) {
    assert.deepStrictEqual(await w.client.finish(search, w.sealed), { status: 'none' }, search);
  }
  assert.strictEqual(w.calls.length, 0);
});

test('nobody is signed in by a question the product did not ask, a planted or damaged one, a refusal or a late answer', async () => {
  const cases = [
    ['no question kept', w => [`?code=c0de&state=${w.state}`, undefined], 'state'],
    ['somebody else\'s state', w => ['?code=c0de&state=not-ours', w.sealed], 'state'],
    ['a damaged seal', w => [`?code=c0de&state=${w.state}`, `${w.sealed.split('.')[0]}.AAAA`], 'state'],
    ['a question written by hand', w => [`?code=c0de&state=${w.state}`, `${Buffer.from(JSON.stringify({ state: w.state, nonce: 'n', verifier: 'v', redirectUri: BACK, at: w.clock })).toString('base64url')}.x`], 'state'],
    ['a refusal of MIK ID', w => [`?error=access_denied&state=${w.state}`, w.sealed], 'refused:access_denied'],
  ];
  for (const [name, make, reason] of cases) {
    const w = world();
    await w.ask();
    assert.deepStrictEqual(await w.client.finish(...make(w)), { status: 'failed', reason }, name);
    assert.strictEqual(w.calls.length, 0, `${name}: the code is never sent anywhere`);
  }
  // a question sealed by another product (another secret) does not open here
  const other = world({ secret: 'another-product-secret-000000000' });
  await other.ask();
  const w = world();
  await w.ask();
  assert.deepStrictEqual(await w.client.finish(`?code=c0de&state=${other.state}`, other.sealed), { status: 'failed', reason: 'state' });
  // the answer came after a quarter of an hour
  w.clock += (ANSWER_MINUTES + 1) * 60 * 1000;
  assert.deepStrictEqual(await w.client.finish(`?code=c0de&state=${w.state}`, w.sealed), { status: 'failed', reason: 'late' });
  assert.strictEqual(w.calls.length, 0);
});

test('the answer must be from MIK ID, for this product, for this attempt, still valid, and about one person', async () => {
  const cases = [
    [{ claims: { iss: 'https://evil.example' } }, 'claims'],
    [{ claims: { aud: 'another-product' } }, 'claims'],
    [{ claims: { aud: ['another-product', CLIENT], azp: 'another-product' } }, 'claims'],
    [{ claims: { nonce: 'replayed' } }, 'claims'],
    [{ claims: { exp: 1 } }, 'claims'],
    [{ claims: { sub: '' } }, 'claims'],
    [{ info: { sub: 'person-2' } }, 'userinfo'],
    [{ meStatus: 401 }, 'userinfo:401'],
    [{ tokenStatus: 400 }, 'token:400'],
    [{ secret: 'a-wrong-secret-of-this-product-00' }, 'token:400'],
  ];
  for (const [setup, reason] of cases) {
    const w = world(setup);
    await w.ask();
    assert.deepStrictEqual(await w.client.finish(`?code=c0de&state=${w.state}`, w.sealed), { status: 'failed', reason }, JSON.stringify(setup));
  }
  // MIK ID cannot be reached
  const w = world();
  await w.ask();
  const down = createServerClient({ issuer: ISSUER, clientId: CLIENT, clientSecret: SECRET, redirectUri: BACK, fetch: async () => { throw new Error('ECONNREFUSED'); }, now: () => w.clock });
  assert.deepStrictEqual(await down.finish(`?code=c0de&state=${w.state}`, w.sealed), { status: 'failed', reason: 'token:network' });
});

test('an email counts only when MIK ID confirmed it; a sign-in by Telegram brings none', async () => {
  const cases = [
    [{ email: undefined, email_verified: undefined }, { email: null, emailVerified: false }],
    [{ email_verified: false }, { email: 'ada@example.org', emailVerified: false }],
    [{ email_verified: 'true' }, { email: 'ada@example.org', emailVerified: false }],
    [{ email: '  ADA@example.org ' }, { email: 'ada@example.org', emailVerified: true }],
    [{ name: 'я'.repeat(500) }, { email: 'ada@example.org', emailVerified: true }],
  ];
  for (const [info, want] of cases) {
    const w = world({ info });
    await w.ask();
    const { status, person } = await w.client.finish(`?code=c0de&state=${w.state}`, w.sealed);
    assert.strictEqual(status, 'signed-in', JSON.stringify(info));
    assert.deepStrictEqual({ email: person.email, emailVerified: person.emailVerified }, want, JSON.stringify(info));
    assert.ok(person.name.length <= 120);
  }
});

test('MIK ID is turned on only whole: no secret, no id or no address of its own — the product does not start', () => {
  const base = { issuer: ISSUER, clientId: CLIENT, clientSecret: SECRET, redirectUri: BACK };
  for (const missing of ['clientId', 'clientSecret', 'redirectUri']) {
    assert.throws(() => createServerClient({ ...base, [missing]: '' }), new RegExp(missing), missing);
    assert.throws(() => createServerClient({ ...base, [missing]: undefined }), new RegExp(missing), missing);
  }
  assert.throws(() => createServerClient({ ...base, redirectUri: '/auth/mikid/callback' }), /absolute/);
  assert.throws(() => createServerClient({ ...base, redirectUri: 'javascript:alert(1)' }), /absolute/);
});

test('which account: the one with this MIK ID; else the one under the confirmed email; never a guess', () => {
  const ada = { sub: 'person-1', email: 'ada@example.org', emailVerified: true };
  const acc = (id, mikidSub = null) => ({ id, mikidSub });
  // already joined
  assert.deepStrictEqual(linkDecision(ada, { bySub: acc('u1', 'person-1'), byEmail: [acc('u1', 'person-1')] }), { action: 'use', account: acc('u1', 'person-1') });
  // joined even when MIK ID knows no email any more: the join was made through a confirmed one
  assert.deepStrictEqual(linkDecision({ sub: 'person-1', email: null, emailVerified: false }, { bySub: acc('u1', 'person-1') }).action, 'use');
  // the one account under the confirmed email (made by Google before) gets this MIK ID
  assert.deepStrictEqual(linkDecision(ada, { byEmail: [acc('u7')] }), { action: 'link', account: acc('u7') });
  // nothing under the email: the product's own gate decides
  assert.deepStrictEqual(linkDecision(ada, { byEmail: [] }), { action: 'new' });
  // no confirmed email (Telegram, or MIK ID did not confirm it): nothing joined, nothing made
  for (const p of [{ sub: 'p', email: null, emailVerified: false }, { sub: 'p', email: 'ada@example.org', emailVerified: false }, { sub: 'p' }, null]) {
    assert.deepStrictEqual(linkDecision(p, { byEmail: [acc('u7')] }), { action: 'refuse', reason: 'no-email' }, JSON.stringify(p));
  }
  // two accounts under one email — never chosen between
  assert.deepStrictEqual(linkDecision(ada, { byEmail: [acc('u7'), acc('u8')] }), { action: 'refuse', reason: 'ambiguous' });
  // the account under this email already carries another MIK ID
  assert.deepStrictEqual(linkDecision(ada, { byEmail: [acc('u7', 'person-9')] }), { action: 'refuse', reason: 'taken' });
});
