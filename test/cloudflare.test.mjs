// The visitor's address behind Cloudflare → Traefik, for a service (visitorAddress) and for nginx (nginxRealIp, the
// template): the visitor is the one Cloudflare names only when the request came from Cloudflare; a request sent
// straight to the server is the address that connected, whatever header it carries.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CLOUDFLARE_V4, CLOUDFLARE_V6, fromCloudflare, nginxRealIp, visitorAddress } from '../lib/cloudflare.mjs';

const kitFile = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('cloudflare: the visitor is the one Cloudflare names, and nobody can name an address for themselves', () => {
  // the assertions of MIK ID (tests/service.test.mjs, 22.11.2026), where the rule was born
  assert.strictEqual(visitorAddress('172.67.131.224', '203.0.113.7'), '203.0.113.7');
  assert.strictEqual(visitorAddress('2606:4700::1', '2001:db8::7'), '2001:db8::7');
  assert.strictEqual(visitorAddress('::ffff:104.21.4.88', ' 203.0.113.7 '), '203.0.113.7');
  assert.strictEqual(visitorAddress('198.51.100.9', '203.0.113.7'), '198.51.100.9');
  assert.strictEqual(visitorAddress('::ffff:127.0.0.1', '203.0.113.7'), '127.0.0.1');
  for (const junk of ['', undefined, 'not-an-address', '203.0.113.7, 10.0.0.1', ['203.0.113.7']]) {
    assert.strictEqual(visitorAddress('172.67.131.224', junk), '172.67.131.224');
  }
  assert.ok(fromCloudflare('188.114.96.11') && !fromCloudflare('159.195.136.162') && !fromCloudflare('nonsense') && !fromCloudflare(undefined));
  // as published at cloudflare.com/ips-v4 and /ips-v6 when last read: a range lost by an edit fails here
  assert.strictEqual(CLOUDFLARE_V4.length, 15);
  assert.strictEqual(CLOUDFLARE_V6.length, 7);
});

test('cloudflare: the nginx include takes the address that connected from Traefik, every Cloudflare range is in the geo', () => {
  const conf = nginxRealIp();
  for (const net of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']) assert.ok(conf.includes(`set_real_ip_from ${net};`), net);
  assert.match(conf, /^real_ip_header X-Forwarded-For;$/m);
  assert.match(conf, /^real_ip_recursive off;$/m);
  assert.doesNotMatch(conf, /real_ip_header CF-Connecting-IP/i, 'the header is never believed from the docker network as such');
  for (const cidr of [...CLOUDFLARE_V4, ...CLOUDFLARE_V6]) assert.ok(conf.includes(`\n    ${cidr} 1;\n`), cidr);
  assert.strictEqual(conf.match(/^ {4}\S+ 1;$/gm).length, CLOUDFLARE_V4.length + CLOUDFLARE_V6.length);
  assert.match(conf, /^map "\$mik_from_cloudflare:\$http_cf_connecting_ip" \$mik_visitor \{$/m);
  assert.match(conf, /^ {4}default \$remote_addr;$/m);
  assert.match(conf, /^log_format mik_visitor '\$mik_visitor /m);
});

test('cloudflare: the map takes the named address only from Cloudflare and only a clean one', () => {
  // the same pattern nginx runs (PCRE), read from the include and run here
  const pattern = nginxRealIp().match(/^ {4}"~(.+)" \$mik_named;$/m)[1];
  const named = (key) => new RegExp(pattern).exec(key)?.groups?.mik_named ?? null;
  assert.strictEqual(named('1:203.0.113.7'), '203.0.113.7');
  assert.strictEqual(named('1:2001:db8::7'), '2001:db8::7');
  assert.strictEqual(named('0:203.0.113.7'), null, 'a request around Cloudflare names nothing');
  for (const junk of ['1:', '1:203.0.113.7, 10.0.0.1', '1:203.0.113.7 ', '1:evil.example', '1:203.0.113.7;x']) {
    assert.strictEqual(named(junk), null, junk);
  }
});

test('cloudflare: the template takes the include, logs the visitor and checks the config in the build', () => {
  const nginx = kitFile('coolify/nginx.conf');
  assert.match(nginx, /^include \/etc\/nginx\/snippets\/mik-realip\.conf;$/m);
  assert.match(nginx, /^ {4}access_log \/var\/log\/nginx\/access\.log mik_visitor;$/m);
  assert.doesNotMatch(nginx, /real_ip_header|set_real_ip_from/);
  const docker = kitFile('coolify/Dockerfile.static');
  assert.match(docker, /^RUN npx mik-kit nginx-realip > \/app\/mik-realip\.conf$/m);
  assert.match(docker, /^COPY --from=builder \/app\/mik-realip\.conf \/etc\/nginx\/snippets\/mik-realip\.conf$/m);
  assert.match(docker, /^RUN nginx -t$/m);
});
