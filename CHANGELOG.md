# Changelog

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
