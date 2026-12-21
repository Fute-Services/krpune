# KRC Pune

The KRC Pune project experience: VR tour, amenities, location and inventory.
It is built for the web and for Windows, with a monitoring and notification
service alongside.

| Folder | What it is |
|---|---|
| [`web/`](web/README.md) | Web app (React + Vite), deployed on Vercel |
| [`desktop/`](desktop/README.md) | Offline Windows app (React + Vite + Electron) |
| [`api/`](api/README.md) | Team notifications server (Vercel Functions) |
| [`watch/`](watch/README.md) | Project Watch: monitoring that runs on GitHub Actions |
| `scripts/` | Build and maintenance scripts used from the root |
| `test/` | Tests for `api/` |
| `docs/` | Project documents |

## Quick start

```bash
cd web
npm install
npm run dev
```

For the Windows app, see [`desktop/README.md`](desktop/README.md).

## Good to know

- `web/` and `desktop/` are separate copies. A change made in one must be
  applied to the other too.
- The root `package.json` has no dependencies. Run `npm install` inside
  `web/` or `desktop/`, not at the root.
- A push to `main` rebuilds the Windows installer.
