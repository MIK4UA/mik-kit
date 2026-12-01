# Changelog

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
