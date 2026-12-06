import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { STATS_ORIGIN, analyticsCsp, analyticsTag, guardCounter, track } from '../lib/analytics.mjs';
import { securityHeaders, nginxHeaders } from '../lib/security.mjs';

const kit = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = promisify(execFile);
const ID = '9d10164a-d85d-4538-a27d-215637a26b3e';
const csp = (opts) => securityHeaders(opts)['Content-Security-Policy'];

test('analytics: off changes nothing in the CSP', () => {
  assert.deepEqual(analyticsCsp(undefined), {});
  assert.equal(csp({ analytics: false }), csp({}));
  assert.doesNotMatch(csp({}), /stats\.mik4ua/);
});

test('analytics: on adds the counter to script-src and connect-src, and keeps same-origin requests', () => {
  const c = csp({ analytics: true });
  assert.match(c, /script-src 'self' https:\/\/static\.cloudflareinsights\.com https:\/\/stats\.mik4ua\.pp\.ua(;|$)/);
  // without 'self' a connect-src of its own would cut the site's own calls and the beacon's /cdn-cgi/rum
  assert.match(c, /connect-src 'self' https:\/\/stats\.mik4ua\.pp\.ua(;|$)/);
  assert.match(c, /default-src 'self'/);
});

test('analytics: joins with the product own connect-src, no duplicates', () => {
  const c = csp({ csp: { 'connect-src': ["'self'", 'https://id.mik4ua.pp.ua'] }, analytics: { websiteId: ID } });
  assert.match(c, /connect-src 'self' https:\/\/id\.mik4ua\.pp\.ua https:\/\/stats\.mik4ua\.pp\.ua(;|$)/);
  assert.equal(c.match(/'self'/g).length, csp({ csp: { 'connect-src': ["'self'", 'https://id.mik4ua.pp.ua'] } }).match(/'self'/g).length);
  assert.match(nginxHeaders({ analytics: true }), /stats\.mik4ua\.pp\.ua/);
});

test('analytics: the tag names the site and its live hosts, and refuses anything else', () => {
  assert.equal(STATS_ORIGIN, 'https://stats.mik4ua.pp.ua');
  assert.equal(
    analyticsTag({ websiteId: ID, domains: ['likra.pp.ua'] }),
    `<script defer src="https://stats.mik4ua.pp.ua/script.js" data-website-id="${ID}" data-domains="likra.pp.ua"></script>`,
  );
  assert.throws(() => analyticsTag({ websiteId: 'x" onload="alert(1)', domains: ['likra.pp.ua'] }), /websiteId/);
  assert.throws(() => analyticsTag({ websiteId: ID }), /live domains/);
  assert.throws(() => analyticsTag({ websiteId: ID, domains: ['likra.pp.ua" x="'] }), /bad domain/);
});

test('analytics: the guard takes sign-in answers out of the address and the referrer, and nothing else', () => {
  const win = { location: { href: 'https://mik4ua.pp.ua/?code=c0de&state=s7&utm_source=tg' } };
  guardCounter(win);
  const out = win.umamiConfig.beforeSend('event', {
    url: 'https://mik4ua.pp.ua/ru/?code=c0de&state=s7&utm_source=tg#top',
    referrer: '/?state=s7&iss=https%3A%2F%2Fid.mik4ua.pp.ua',
    title: 'MIK',
  });
  assert.equal(out.url, 'https://mik4ua.pp.ua/ru/?utm_source=tg#top');
  assert.equal(out.referrer, '/');
  assert.equal(out.title, 'MIK');
  const plain = { url: 'https://likra.pp.ua/ru/?utm_campaign=x', referrer: 'https://t.me/' };
  assert.deepEqual(win.umamiConfig.beforeSend('event', plain), plain);
});

test('analytics: the guard keeps a hook that was there before, and its refusal', () => {
  const seen = [];
  const win = { location: { href: 'https://mik4ua.pp.ua/' }, umamiConfig: { beforeSend: (t, p) => (seen.push(t), t === 'skip' ? null : p) } };
  guardCounter(win);
  assert.equal(win.umamiConfig.beforeSend('skip', { url: '/?code=1' }), null);
  assert.equal(win.umamiConfig.beforeSend('event', { url: '/?code=1' }).url, '/');
  assert.deepEqual(seen, ['skip', 'event']);
});

test('analytics: track reaches the counter and never throws', () => {
  const got = [];
  track('lead', { form: 'brief' }, { umami: { track: (n, d) => got.push([n, d]) } });
  assert.deepEqual(got, [['lead', { form: 'brief' }]]);
  track('lead', {}, {});                                                   // counter blocked
  track('lead', {}, { umami: { track: () => { throw new Error('x'); } } }); // counter broken
  track('lead', {}, undefined);                                            // no window (build, tests)
});

test('cli: nginx-headers adds the counter when the config switches it on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mik-kit-analytics-'));
  writeFileSync(join(dir, 'on.mjs'), `export default { csp: {}, analytics: true };`);
  writeFileSync(join(dir, 'off.mjs'), `export default { csp: {} };`);
  const bin = join(kit, 'bin', 'mik-kit.mjs');
  const on = (await run(process.execPath, [bin, 'nginx-headers', '--config', join(dir, 'on.mjs')])).stdout;
  const off = (await run(process.execPath, [bin, 'nginx-headers', '--config', join(dir, 'off.mjs')])).stdout;
  assert.match(on, /connect-src 'self' https:\/\/stats\.mik4ua\.pp\.ua/);
  assert.doesNotMatch(off, /stats\.mik4ua/);
});
