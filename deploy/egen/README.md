# Mattermost for EGEN: build, deploy, embed

Everything here builds **from this tree**: the server (Go), the web app (webpack) and an `edge` proxy. Nothing is
pulled from Mattermost's own images or release tarballs.

| Part | Where | Role |
| --- | --- | --- |
| `server` image | `deploy/egen/Dockerfile` target `server` | Server + web app assembled like `server/build/release.mk` does, team-edition build (no `server/enterprise` code), non-root, healthcheck |
| `edge` image | target `edge` | nginx in front of the server: proxies HTTP and WebSocket, serves `/egen-config.json`, carries the embedding headers |
| compose | `deploy/egen/docker-compose.yml` | `db` + `server` + `edge`; only `edge` is published, on loopback by default |
| CI | `.github/workflows/egen-images.yml` | builds both images on every change, publishes `ghcr.io/<owner>/egen-mattermost-{server,edge}` (`sha-…`, `latest`) from `main` |

## Build and run

```bash
cd deploy/egen
cp .env.example .env        # set POSTGRES_PASSWORD; the stack refuses to start without it
docker compose up -d --build
```

Open `http://localhost:8065` and create the first account. Build one image: from the repository root,
`docker build -f deploy/egen/Dockerfile --target server -t egen-mattermost-server .`

Versions follow the tree: Node 24.11.1 (`webapp` engines) and Go 1.27.4 (`server/go.mod`) are `ARG`s at the top of the
Dockerfile. When either changes upstream, change it there.

### Slow or unstable network

The build downloads a lot (Node packages, Go modules, base images). A reset (`npm error network`, `ECONNRESET`) no
longer ends it: `npm ci`, the Go build and `apt-get` retry, and the npm and Go caches are BuildKit cache mounts, so
each attempt resumes where the last stopped. If it still gives up, run the same command again: the progress is kept.
Build the heavy stage alone first if you prefer, then the rest:

```bash
docker build -f deploy/egen/Dockerfile --target webapp -t egen-mattermost-webapp-cache .   # from the repo root
docker compose up -d --build                                                              # from deploy/egen
```

## Embedding in the EGEN Core (iframe)

Off by default: with both variables empty, Mattermost keeps refusing to be framed.

| Variable | Role |
| --- | --- |
| `EGEN_FRAME_ANCESTORS` | Shell origin(s) allowed to frame the app: https, or http on localhost. **Space separated** (Mattermost puts it in its CSP). |
| `EGEN_PUBLIC_URL` | Public URL of this app. Published as `/egen-config.json`; also Mattermost's `SiteURL`. |

What happens: the server's own `FrameAncestors` setting (fed from `EGEN_FRAME_ANCESTORS`) puts the Core in its
`Content-Security-Policy`; the edge drops the legacy `X-Frame-Options: SAMEORIGIN` and publishes the allowed origins
(`/egen-host-origins.json`) and the declaration (`/egen-config.json`). The web app (`webapp/channels/src/egen/`) then
connects to the Core through the embed SDK, only when it runs inside an iframe, and asks for **navigation** only: the
Core's address bar and the app's show the same page. Language, theme and notifications stay Mattermost's own
(user preferences on the server). Identity does not go through the Core: users sign in to Mattermost.

In the Core's `external-apps.json` (`embed` array), approve the app (see the entry already added there), then
`yarn external:sync` and restart the Shell.

**Cookies.** Inside an iframe a cross-site cookie is dropped by browsers. Put Mattermost and the Core on the same
registrable domain (`chat.example.org` and `core.example.org`) and the session cookie keeps working. On unrelated
domains the server's embedded mode (cookie `MMEMBED=1`, `SameSite=None; Secure`) is the fallback and needs https.
**SSO** inside the frame is another limit: identity providers usually refuse to be framed, so prefer password login or
a same-site provider, or let the user sign in once in a normal tab.

**Calls / camera / microphone** are not granted. If you adopt the Calls plugin, add `microphone`, `camera` and
`display-capture` to the iframe `allow` list, both in `egen-config.json.template` and in the Core's grants.

## Keeping up with upstream

```bash
git remote add upstream https://github.com/mattermost/mattermost.git   # once
git fetch upstream --tags
git merge upstream/master    # or a release tag; resolve, then re-run the checks below
```

You now own security fixes: follow Mattermost's security bulletins and merge release branches promptly.

## Licence reminders

This build is AGPL-3.0 (`LICENSE.txt`, `NOTICE.txt` ship in the image) and must offer its source to its users. Keep
`server/enterprise/` out of production builds unless you hold a licence for it. A distributed rebrand must remove the
Mattermost name and logo (trademark policy); this tree is not rebranded yet.

## Checks

```bash
node deploy/egen/check-dockerignore.mjs                 # every COPY source reaches the build context
node --test deploy/egen/edge/40-egen-embed.test.mjs     # edge embedding script
```
