# mik-kit

Shared base for every MIK site and service on own code. Products **connect** it, they don't copy it: a change here reaches every product on its next version bump (inheritance in code — LAW 3, ADR 2026-10-24, TZ `docs/tz/2026-10-24-system-unity.md` Ф2).

| Part | What | Baseline |
|---|---|---|
| `brand/tokens.css`, `tokens.json` | MIK palette, light + dark theme, Montserrat stack, type scale — **generated** from `wiki/brand-identity.md`, never edited by hand | B1 |
| `brand/fonts.css` | Montserrat 400/700/900 self-hosted (Cyrillic + Latin) | B1, B3 (CSP `font-src 'self'`) |
| `lib/security.mjs` | headers + CSP builder → Node object, nginx include, live audit | B3 |
| `lib/i18n.mjs` | languages check (UK/RU/EN, no Cyrillic in components, every key defined) | B2 |
| `coolify/` | `Dockerfile.static` + `nginx.conf` for a Coolify Application from git, with healthcheck | B6 |
| `bin/mik-kit.mjs` | CLI: `check-i18n`, `nginx-headers`, `check-headers <url>…` | B2, B3 |
| `lib/mikid*.mjs` | sign-in through MIK ID: browser client, server client, the rule of accounts (since 0.2.0) | B4 |

## Connect a product

```json
"dependencies": { "mik-kit": "github:MIK4UA/mik-kit#v0.4.0" },
"scripts": { "prebuild": "mik-kit check-i18n" }
```

`.npmrc` in the product root — npm 12 blocks git dependencies by default (`allow-git=none`, supply-chain hardening); `root` allows only the ones written in the product's own `package.json`, transitive git deps stay blocked:

```
allow-git=root
```

```js
// main.jsx
import 'mik-kit/fonts.css';
import 'mik-kit/tokens.css';   // then use var(--accent), var(--bg), var(--mik-font), var(--mik-fs-h1)…
```

`mik-kit.config.mjs` in the product root:

```js
import { STRINGS } from './src/i18n/strings.js';
export default {
  i18n: { dictionaries: { strings: STRINGS }, data: {}, sourceDirs: ['src'] },
  csp: { 'connect-src': ['https://n8n.mik4ua.pp.ua'] },   // only ADD sources, after grepping the bundle
};
```

Node server instead of nginx:

```js
import { securityHeaders } from 'mik-kit/security';
const headers = securityHeaders({ csp: { 'style-src': ["'self'", "'unsafe-inline'"] } });
app.use((req, res, next) => { res.set(headers); next(); });
```

Static site: copy `coolify/Dockerfile.static` → `Dockerfile` and `coolify/nginx.conf` → `nginx.conf`. Keep the include in every `location` that has its own `add_header`.

## Behind Cloudflare: the visitor's address

Every MIK site and service stands behind Cloudflare → Traefik. Traefik reports the address that connected to it — behind Cloudflare a Cloudflare server, the same one for many visitors; the visitor's own address comes in `CF-Connecting-IP`. That header is believed **only when the request came from Cloudflare** (its published ranges): a request sent straight to the server could otherwise name any address and pass a rate limit. The rule was MIK ID's (22.11.2026); `mik-kit/cloudflare` holds it for everyone since 0.4.0.

- nginx: `npx mik-kit nginx-realip > mik-realip.conf` in the build (the static template does it), `include` it at the top of `nginx.conf`, outside `server {}`. Then `$mik_visitor` is the visitor: use it for `limit_req_zone`, for what goes to a backend (`proxy_set_header X-Forwarded-For $mik_visitor;`) and for the log (`access_log … mik_visitor;`) — never `$remote_addr`, which is now the address that connected to Traefik. Never `real_ip_header CF-Connecting-IP` with the docker network as the trusted source: that believes the header from anyone.
- Node: `visitorAddress(req.ip, req.headers['cf-connecting-ip'])` with `app.set('trust proxy', 1)`.
- The ranges: `CLOUDFLARE_V4`, `CLOUDFLARE_V6` — from cloudflare.com/ips-v4 and /ips-v6, the date of the reading in `CLOUDFLARE_RANGES_READ`. A range missing from the list fails safe: a limit counts per Cloudflare server, never per a forged address.
- The static template runs `nginx -t` in the build: a broken config fails the build, and Coolify keeps the running site.

## Sign in through MIK ID

MIK ID (`mikhail/projects/mik-id`, https://id.mik4ua.pp.ua) is the one sign-in of every MIK site and product. A product is registered there as a client (`OIDC_CLIENTS`, MIK ID README «Add a product»).

**A product with its own accounts** decides access, so it signs people in on its server — a confidential client (`client_secret_basic` + PKCE):

```js
import { createServerClient, linkDecision } from 'mik-kit/mikid-server';

// On only whole: none of the three set — no button and no routes; some set — the product does not start.
// The address to come back to comes from the environment, never from the Host header.
const mikid = process.env.MIKID_CLIENT_ID ? createServerClient({
  clientId: process.env.MIKID_CLIENT_ID,
  clientSecret: process.env.MIKID_CLIENT_SECRET,
  redirectUri: process.env.MIKID_REDIRECT_URI,          // https://<product>/auth/mikid/callback
}) : null;

app.get('/auth/mikid', async (req, res) => {             // the button is a plain link here
  const { url, sealed } = await mikid.start({ uiLocale: 'uk' });
  res.cookie('mikid_q', sealed, { httpOnly: true, secure: true, sameSite: 'lax', path: '/auth/mikid', maxAge: 15 * 60 * 1000 });
  res.redirect(302, url);
});
app.get('/auth/mikid/callback', async (req, res) => {
  const sealed = req.cookies.mikid_q;
  res.clearCookie('mikid_q', { path: '/auth/mikid' });   // a question is answered once
  const answer = await mikid.finish(new URL(req.originalUrl, 'http://local').search, sealed);
  if (answer.status !== 'signed-in') { console.warn('[mikid]', answer.reason); return res.redirect(303, '/?mikid=failed'); }
  const pick = linkDecision(answer.person, { bySub: /* account WHERE mikid_sub = person.sub */, byEmail: /* [{ id, mikidSub }] WHERE email = person.email */ });
  // use → sign in; link → store person.sub on the account, sign in; new → the product's own gate; refuse → say what to do
});
```

**The rule of accounts** (`linkDecision`, the same in every product): the account that already carries this MIK ID; else the one account under the email MIK ID confirmed — it then carries the MIK ID; else the product's own gate (open sign-up, a list of allowed people, or «sign in the way you did before»). Without a confirmed email (a sign-in by Telegram) nothing is joined and nothing is made — the person may have an account there under Google, and a second one would split their data; two accounts under one email, or one that carries another MIK ID, are refused, not guessed. Acceptance for each product: a person who signed in by Google before lands in the same account through MIK ID, and the number of accounts does not change.

**A site that only greets the visitor** (no accounts, no access) — the browser client, a public client without a secret: `createBrowserClient` from `mik-kit/mikid`; the working example is mik4ua.pp.ua, `src/data/mikid.js`.

## Count visits

The visit counter of MIK is Umami on our own server (LifeOS instance: `_SYSTEM/site-stats`, address `https://stats.mik4ua.pp.ua`; only the script and the collect endpoint face the internet). Every site has its id there. Switch it on:

1. `mik-kit.config.mjs`: `analytics: true` (or `{ websiteId, domains }`) — the CSP gets the counter's address (`npx mik-kit nginx-headers`).
2. The tag at the end of `<body>`, **after** the site's own module script: `analyticsTag({ websiteId, domains: ['likra.pp.ua'] })` from `mik-kit/analytics` (in a Vite site — a small `transformIndexHtml` step; in a static build — the page template).
3. In the site's module, first thing: `guardCounter()` — no sign-in code or token ever reaches the counter, even if the tag moves.
4. Events: `track('lead', { form: 'brief' })` after an application really went out; a link or a button — `data-umami-event="apply" data-umami-event-form="…"` in the markup, no code.

The privacy policy of the site names the counter: no cookies, no IP address stored, nothing shared.

## Check a live site

```
npx mik-kit check-headers https://mik4ua.pp.ua/ https://mik4ua.pp.ua/ru/ https://mik4ua.pp.ua/en/
npx mik-kit check-headers --json https://mik4ua.pp.ua/    # machine output for sensors
```

## Change the brand

Edit `wiki/brand-identity.md` (the only source), then in this folder: `npm run tokens`, `npm test`, bump the version, tag, push. `npm run tokens:check` fails when the committed tokens drifted from the book.

## Move a product to a new kit version

Every product that connects the kit moves in the same pass. The LifeOS coherence sensor marks a product left on an older tag (B1 «warn»). In each product: change the tag in `package.json`, then `npm install --allow-git=all` once, run its tests and build, and commit `package.json` with `package-lock.json`. The flag is a workaround, not an understood rule: on 01.12.2026 (0.1.2 → 0.1.3) npm 12.2 refused this root git dependency under `allow-git=root` with `EALLOWGIT … non-root`, both for `npm install <spec>` and for a changed tag in `package.json`; the cause is not established (LifeOS task `mx4jbn0d6m3i`). Until it is, the flag is used once, only for the kit bump. The build on the server runs `npm ci` from the lock and does not need it. Check the result live: `npx mik-kit check-headers <url>…`.

## Develop

`npm test` (node:test, no dependencies). Lives in the LifeOS instance at `mikhail/products/mik-kit/` as its own git repo (gitignored by the instance, like mik-toolkit).
