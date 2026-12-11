# Keycount Cloudflare Hub (Workers + D1 + Static Assets)

Zero-VPS hub for `keycount-agent` using Cloudflare Workers, D1 (SQLite), and Workers Static Assets, plus blog-ready SVG heatmap & badge endpoints.

## Deploy Steps

```bash
cd cloudflare
pnpm install

# 1. Create D1 database and paste the returned database_id into wrangler.toml
npx wrangler d1 create keycount

# 2. Apply schema migration
pnpm run db:migrate:remote

# 3. Set your sync / admin Bearer token
npx wrangler secret put HUB_TOKEN

# 4. Build static web app and deploy Worker
pnpm run deploy
```

## Connect `keycount-agent` (Multi-Hub)

Add the Cloudflare hub alongside your local hub without touching your existing config:

```bash
keycount-agent hub add \
  --name cloudflare \
  --url https://keycount-hub.<your-subdomain>.workers.dev \
  --token <your-hub-token>

keycount-agent sync
```

## Embed in Blogs / GitHub README

```markdown
![Keyboard Heatmap](https://keycount-hub.<your-subdomain>.workers.dev/embed/heatmap.svg?range=7d&layout=98&theme=dark)
![Keystrokes](https://keycount-hub.<your-subdomain>.workers.dev/embed/badge.svg?range=7d)
```

Supported query parameters for `/embed/heatmap.svg`:
- `device`: `all` (default) or specific `device_id`
- `range`: `today` | `7d` | `30d` | `all` (or `day=YYYY-MM-DD`)
- `layout`: `full` | `98` | `tkl` | `75` | `60`
- `palette`: `ember` | `github` | `indigo` | `rose`
- `scale`: `log` | `sqrt` | `linear`
- `theme`: `dark` | `light`
- `title`: custom card title
