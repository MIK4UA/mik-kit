# Changelog

## 0.4.0 — 2026-12-07
- **The visitor's address behind Cloudflare, one rule for every product** (`mik-kit/cloudflare`). Found 07.12.2026 on the door of the visit counter: the nginx template (and so likra.pp.ua, iibp.pp.ua, mik4ua.pp.ua) believed `CF-Connecting-IP` from anyone who reached Traefik — the trusted source was the docker network, and every request comes through it. A request sent straight to the server, around Cloudflare, could name any address: proven on the counter (the server's own address in the header → 403 «ignored address»), and on mik4ua.pp.ua the same address counted the rate limit of the brief form (core.md B3). MIK ID had it right since 22.11.2026; its rule moves here:
  - `CLOUDFLARE_V4`, `CLOUDFLARE_V6` (cloudflare.com/ips-v4 and /ips-v6, read 07.12.2026 — the same as MIK ID's of 22.11.2026), `fromCloudflare(ip)`, `visitorAddress(peer, named)` with the assertions of MIK ID's test. Node only (`node:net`), so it is a subpath and not in the main export, which also runs in browsers.
  - `mik-kit nginx-realip` — the nginx include: `$remote_addr` becomes the address that connected to Traefik (the last `X-Forwarded-For` address from the docker network: Traefik drops the one a client sent), `$mik_visitor` — `CF-Connecting-IP` when that address is Cloudflare's and the header holds one clean address, else the address itself; `log_format mik_visitor`.
  - The template: `coolify/nginx.conf` includes it and logs `$mik_visitor`; `coolify/Dockerfile.static` writes it and runs `nginx -t` — a broken config fails the build, and Coolify keeps the running site.
- Products: the three sites and the counter's door take it in the same pass (their limits and backends move to `$mik_visitor`). MIK ID keeps its own copy of the same rule until its next release, then imports it from here. CryptoProof had the same fault in Node — its rate limits took the header from anyone (`req.get('cf-connecting-ip') || req.ip`) — and took `visitorAddress` the same night (CryptoProof 0.2.1; corrected here 07.12.2026: this line first said it got nothing new). Portavia names no client address; Smetchik counts `req.ip` behind `trust proxy` 1 — one count per Cloudflare server, coarse but not forgeable; both move with their next release, Smetchik only by its careful release.
- Proof: `test/cloudflare.test.mjs` (4); six deliberate breaks (the header believed from the docker network, the named address taken from anyone, a range dropped, `visitorAddress` not asking where the request came from, the template without the include, the build without `nginx -t`) each fail it. The include passes `nginx -t` of `nginx:alpine` on the server.

## 0.3.0 — 2026-12-07
- **The visit counter of MIK, switched on with one line** (Mikhail 06.12.2026: who visits the sites, from where, after what; 07.12.2026 «б» — our own Umami on our server, LifeOS `_SYSTEM/site-stats`). `mik-kit/analytics`, no new dependency:
  - `analytics` in `mik-kit.config.mjs` (`true` or `{ websiteId, domains }`) — `nginx-headers` and `securityHeaders({ analytics })` add `https://stats.mik4ua.pp.ua` to `script-src` and `connect-src`, with `'self'` in `connect-src`: a connect-src of its own replaces default-src for every request, and without `'self'` the site's own calls and the Cloudflare beacon's `/cdn-cgi/rum` would stop.
  - `analyticsTag({ websiteId, domains })` — the script tag for the end of `<body>`, after the site's own module (the counter takes the page address the moment it runs); `domains` are required — on a local build or a test address the counter stays silent. Ids and hosts are checked, nothing else reaches the HTML.
  - `guardCounter()` — every report of the counter loses the answers of a sign-in and tokens (`code`, `state`, `iss`, `token`…) from the page address and the referrer; called from the site's module, before the counter script runs. `track(name, data)` — events from the site's own code; silent when the counter is blocked or missing.
- Without `analytics` the headers are byte for byte those of 0.2.0 (test «off changes nothing»). Products that do not count visits move to 0.3.0 with their next release — nothing in it is theirs; Smetchik only by its careful release (`ops/release/README.md`).
- Proof: `test/analytics.test.mjs` (8); four deliberate breaks (no `'self'` in connect-src, the guard keeping the code, a tag without domains, `track` letting an error out) each fail it.

## 0.2.0 — 2026-12-06
- **Sign-in through MIK ID, once for every product** (core.md B4; MIK ID passport, milestone m5: «the client moves into the kit before the second product»). Three modules, no new dependency — only Web APIs, the same code in a browser and in Node 20+:
  - `mik-kit/mikid` — the browser client (a public client, PKCE): moved from the site mik4ua.pp.ua (`src/auth/oidc.js`, 24.11.2026) with its six tests, behaviour unchanged. A site that only greets the visitor uses it; it decides no access.
  - `mik-kit/mikid-server` — the server client (a confidential client: `client_secret_basic` + PKCE). The product keeps the question sealed in its cookie (HMAC with a key from its secret: a question planted from another site of the domain does not open), exchanges the code on its server and gets `{ sub, name, email, emailVerified }`; the email and the name come from `/me`, which must name the same person. Without a secret, an id or an absolute address of its own it does not start.
  - `linkDecision` — which account of the product the person is: the one that carries their MIK ID; else the one account under the email MIK ID confirmed (it then carries the MIK ID); else the product's own gate. Without a confirmed email (Telegram) nothing is joined and nothing new is made; two accounts under one email, or an account with another MIK ID, are never chosen between.
- Proof: `test/mikid.test.mjs` (6, moved) and `test/mikid-server.test.mjs` (8); four deliberate breaks (seal, nonce, account taken, userinfo of another person) each fail them. Round trip against the real MIK ID (its test harness, `oidc-provider`, pg-mem): the question reaches its sign-in page, the code from the letter brings the person back, the product gets the same `sub` with the confirmed email; a replayed answer (400), a wrong secret (401) and a request without a secret (401) get nothing.

## 0.1.3 — 2026-12-01
- Base CSP: `script-src 'self' https://static.cloudflareinsights.com`. Every MIK site is behind Cloudflare, and Web Analytics injects its beacon at the edge; without `script-src` the base blocked it, so no kit product (mik4ua, likra, iibp, CryptoProof) counted a visit, and every page logged a CSP error. The beacon reports to `/cdn-cgi/rum` on the same origin, so `connect-src` stays covered by `'self'`. Visits are the first number of the shared sales service (LifeOS ADR 2026-12-01).

## 0.1.2 — 2026-10-26
- `check-headers --json`: one JSON array on stdout (`url`, `status`, `ok`, `problems`) for sensors — the LifeOS coherence sensor calls the kit instead of repeating the check. The lock file now carries the package version.

## 0.1.1 — 2026-10-26
- Connecting a product needs `.npmrc` with `allow-git=root`: npm 12 blocks git dependencies by default (found on the first install from GitHub). README and `Dockerfile.static` (copies `.npmrc`, installs git) updated.

## 0.1.0 — 2026-10-25
- Brand tokens generated from `wiki/brand-identity.md` (light + dark, Montserrat, type scale, weights); drift check.
- Self-hosted Montserrat 400/700/900.
- Security headers + CSP builder: Node object, nginx include, live audit; CLI `nginx-headers`, `check-headers`.
- Languages check generalized from mik4ua; CLI `check-i18n` with `mik-kit.config.mjs`.
- Coolify template: `Dockerfile.static` with healthcheck, `nginx.conf` with the headers include in every location.
