# Qitu 栖图

[简体中文](README.md) · **English**

![Qitu](public/logo.svg)

**Qitu — a home for your images.** A self-hosted image hosting system: upload an image, get a clean direct link. The Personal edition is free and open source (AGPL-3.0); the Pro edition is a one-time purchase with lifetime use — no subscription, no renewals.

- Website: https://slove.github.io/qitu/
- Live demo: https://img.cangbao.ge (demo account `demo@qitu.example` / `qitu-demo`, try uploading)
- Buy Pro: https://www.creem.io/product/prod_pt2DM0Afa83IBJzULbldk (launch price $14.99 one-time via Creem; Alipay, cards, Apple Pay and Google Pay accepted)

The interface is bilingual (中文 / English) — switch in the top-right corner; it follows your browser language on first visit.

## Screenshots

![Home](docs/screenshots/en/home.png)

| Public gallery | Admin overview |
|---|---|
| ![Public gallery](docs/screenshots/en/gallery.jpg) | ![Admin overview](docs/screenshots/en/admin.png) |

| Pricing | Dark home |
|---|---|
| ![Pricing](docs/screenshots/en/pricing.png) | ![Dark home](docs/screenshots/en/home-dark.png) |

<p align="center"><img src="docs/screenshots/en/home-mobile.png" width="320" alt="Mobile home"></p>

## Features

- Front end: home upload (drag & drop / click / paste), public gallery, image detail pages, pricing, API docs, sign-in & registration
- Admin: overview, upload (including remote URL fetch with SSRF protection), my images (search / filter / batch), albums (with whole-album sharing), storage & delivery, API tokens (scoped permissions), user management, analytics, moderation & safety (manual queue + AI pre-screening + report handling), license, settings
- Direct links with four embed formats (URL / Markdown / HTML / BBCode), public/private isolation
- Content-hash dedupe, thumbnails, automatic WebP, EXIF stripping, Referer anti-hotlinking, multiple domains, configurable CDN cache TTL, manual moderation queue, AI pre-screening (bring your own OpenAI-compatible vision API), new-user probation, optional guest upload, analytics
- Light/dark themes, mobile-friendly, Chinese/English interface
- Stack: a single Node.js service (only dependency: `sharp`) + SQLite (built-in `node:sqlite`) + local storage. Simple to deploy; backup is just copying the data volume

## Personal vs Pro

| | Personal (free) | Pro ($14.99 one-time) |
|---|---|---|
| License | AGPL-3.0 open source | Commercial license; closed-source parts are not in this repo |
| Users | Single admin | Multiple users & open registration |
| Storage | Local storage | Object storage S3 / R2 / OSS / COS (S3-compatible; fill in Endpoint/Bucket/keys in admin) |
| Domains | Site domain | Custom image domain / CDN |
| API tokens | 1 | Unlimited |
| Watermark | — | ✓ |
| Anti-hotlinking | Basic Referer allowlist | Advanced |
| Moderation & stats | Manual moderation, basic stats | AI moderation (your own OpenAI-compatible API), analytics |
| Branding | Qitu branding kept | White-label (remove branding) |
| Price | $0 | Launch price $14.99 one-time, lifetime use, no subscription |

After purchase, Creem emails you a license key (also shown on the order confirmation page). Paste it into the License page of your own Qitu admin to activate — same install, no reinstall, no data migration. The key never expires and can be active on up to 3 deployments at once. You can also start with Personal and upgrade later from the entry in the admin sidebar.

> Note: this repository is the Personal edition (the open-source part). Pro is closed-source commercial software; its feature code is not in this repository. The edition mechanism in this repo (purchase entries, license verification, locked-feature prompts) is public.

## Deploy with Docker (recommended)

Prerequisites: Docker and Docker Compose on your server, a domain pointing to it.

```bash
git clone https://github.com/slove/qitu.git qitu && cd qitu
cp .env.example .env
# Edit .env: set SESSION_SECRET to a long random string, ADMIN_* to your admin account
# Edit Caddyfile: replace img.example.com with your domain
docker compose up -d --build
docker compose logs -f
```

The app listens on `127.0.0.1:3000` only; Caddy reverse-proxies it and provisions HTTPS automatically. If Nginx/Baota already occupies 80/443, start only the app service and reverse-proxy it yourself:

```bash
docker compose up -d --build qitu
# See nginx.conf.example for proxying to 127.0.0.1:3000; manage certificates yourself
```

The first registered user becomes admin; alternatively preset an admin via `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env` on first boot.

## Manual deployment

Requires Node.js >= 22 (24 recommended).

```bash
cp .env.example .env   # set SESSION_SECRET and admin account
npm install
npm start              # http://localhost:3000
```

In production, put it behind an HTTPS reverse proxy and raise the request-body limit to at least the per-file limit set in admin.

## Environment variables

| Variable | Description |
|---|---|
| `SESSION_SECRET` | Session signing secret, required, long random string (without it, logins reset on restart) |
| `ADMIN_USERNAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Preset admin on first boot (optional) |
| `PORT` / `HOST` | Listen port / address, default `3000` / `0.0.0.0` |
| `DATA_DIR` | Data directory (SQLite + originals + thumbnails), default `./data`, `/data` in Docker |
| `CREEM_PRODUCT_ID` | Pro Creem product ID (built-in default; normally no need to change) |
| `CREEM_API_BASE` | Creem license API base, default `https://api.creem.io` (test mode: `https://test-api.creem.io`) |
| `QITU_BUY_URL` | Purchase link override (defaults to one generated from the product ID) |

Site name, registration toggle, default quota, upload limits, anti-hotlinking, image processing and moderation mode are all editable in the admin settings page and take effect immediately. Keep secrets in `.env` only — never commit them.

## Data & backup

Everything lives in the data directory/volume: `app.db` (SQLite) + `uploads/` (originals) + `thumbs/` (thumbnails).

```bash
# Back up the Docker volume (check the name with docker volume ls; usually <dir>_qitu-data)
docker run --rm -v qitu_qitu-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/qitu-data-$(date +%F).tar.gz -C /data .
```

## API summary

- `POST /api/upload` (multipart, field `file`, optional `album_id/visibility/tags`; session cookie or `Authorization: Bearer <token>`)
- `POST /api/upload/url` (JSON `{url, visibility}`; private addresses are blocked by SSRF protection)
- `GET/PATCH/DELETE /api/images[/:id]`, `POST /api/images/batch`
- `GET/POST/PATCH/DELETE /api/albums[/:id]`
- `GET /api/stats/overview?days=7|30`
- Direct link `GET /i/<public_id>.<ext>`, thumbnail `GET /t/<public_id>.webp`

For PicGo, choose "Custom Web Uploader": upload URL `https://your-domain/api/upload`, parameter name `file`, header `Authorization: Bearer <token>`, JSON path `url`. Typora works via PicGo.

## License

The Personal edition is open source under the **GNU Affero General Public License v3.0 (AGPL-3.0)**; see [LICENSE](LICENSE) for the full text.

In short: you may freely use, modify and self-host it; but if you offer a modified version as a network service to others, or distribute a modified version, you must publish your source code under AGPL-3.0 as well.

Pro is closed-source commercial software, is not in this repository, and is not covered by AGPL-3.0; purchasing Pro grants a commercial-use license (one-time purchase, lifetime use).
