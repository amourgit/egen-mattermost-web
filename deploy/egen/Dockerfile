# syntax=docker/dockerfile:1.7
#
# Mattermost built from THIS repository, for the EGEN platform.
#   server : the Mattermost server (Go) + the web app (webpack), assembled like server/build/release.mk does,
#            but from our own tree. Team-edition build (no server/enterprise code compiled in): AGPL-3.0.
#   edge   : nginx in front of it; serves the EGEN declaration and carries the embedding headers.
#
#   docker build -f deploy/egen/Dockerfile --target server -t egen-mattermost-server .
#   docker build -f deploy/egen/Dockerfile --target edge   -t egen-mattermost-edge .
#
# Versions follow the tree: Node from .nvmrc / webapp engines (24.11.1), Go from server/go.mod.
ARG NODE_VERSION=24.11.1
ARG GO_VERSION=1.27.4
ARG NGINX_VERSION=1.31-alpine

# ---------------------------------------------------------------- web app
FROM node:${NODE_VERSION}-bookworm-slim AS webapp
# Slow or unstable networks: more patience and more retries per package, fewer parallel connections.
ENV NPM_CONFIG_FETCH_RETRIES=6 \
    NPM_CONFIG_FETCH_RETRY_FACTOR=3 \
    NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=15000 \
    NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=180000 \
    NPM_CONFIG_FETCH_TIMEOUT=900000 \
    NPM_CONFIG_MAXSOCKETS=6
COPY --chmod=755 deploy/egen/retry.sh /usr/local/bin/retry
WORKDIR /src
COPY i18n ./i18n
COPY webapp ./webapp
WORKDIR /src/webapp
# `npm ci` runs the postinstall (patch-package + the platform packages build).
# The cache mount keeps every downloaded package, so a retried `npm ci` only fetches what is still missing.
RUN --mount=type=cache,id=egen-mm-npm,target=/root/.npm retry 5 npm ci --prefer-offline --no-audit --no-fund
RUN npm run build

# ---------------------------------------------------------------- server
FROM golang:${GO_VERSION}-bookworm AS server-build
ARG TARGETARCH
ARG BUILD_NUMBER=dev
ARG BUILD_DATE
ARG BUILD_HASH=unknown
COPY --chmod=755 deploy/egen/retry.sh /usr/local/bin/retry
WORKDIR /src
COPY server ./server
COPY NOTICE.txt LICENSE.txt README.md ./
WORKDIR /src/server
# BUILD_ENTERPRISE=false: never compile ../../enterprise even if it exists; this is the AGPL build.
RUN --mount=type=cache,id=egen-mm-gomod,target=/go/pkg/mod \
    --mount=type=cache,id=egen-mm-gobuild,target=/root/.cache/go-build \
    mkdir -p bin && \
    retry 4 make BUILD_ENTERPRISE=false BUILD_NUMBER="${BUILD_NUMBER}" BUILD_DATE="${BUILD_DATE}" BUILD_HASH="${BUILD_HASH}" \
      "build-linux-${TARGETARCH}" \
 && mkdir -p /out/bin \
 && install -m 0755 "$(find bin -type f -name mattermost | head -n1)" /out/bin/mattermost \
 && install -m 0755 "$(find bin -type f -name mmctl | head -n1)" /out/bin/mmctl
# Same assembly as package-prep in build/release.mk (config, fonts, templates, i18n), minus the MIT licence of
# Mattermost, Inc.'s own binaries: a build of our tree is AGPL-3.0 (LICENSE.txt, NOTICE.txt).
RUN --mount=type=cache,id=egen-mm-gomod,target=/go/pkg/mod \
    --mount=type=cache,id=egen-mm-gobuild,target=/root/.cache/go-build \
    mkdir -p /out/config /out/i18n \
 && cp -L config/README.md /out/config/ \
 && OUTPUT_CONFIG=/out/config/config.json go run ./scripts/config_generator \
 && cp -RL fonts /out/fonts \
 && cp -RL templates /out/templates \
 && rm -rf /out/templates/*.mjml /out/templates/partials \
 && cp -L i18n/*.json /out/i18n/ \
 && sed -i -e 's|"ConsoleLevel": "DEBUG"|"ConsoleLevel": "INFO"|g' \
           -e 's|"SiteURL": "http://localhost:8065"|"SiteURL": ""|g' \
           -e 's|"SendEmailNotifications": true,|"SendEmailNotifications": false,|g' \
           -e 's|"FeedbackEmail": "test@example.com",|"FeedbackEmail": "",|g' \
           -e 's|"ReplyToAddress": "test@example.com",|"ReplyToAddress": "",|g' /out/config/config.json \
 && chmod 600 /out/config/config.json \
 && cp ../NOTICE.txt ../LICENSE.txt ../README.md /out/

FROM debian:bookworm-slim AS server
ARG UID=2000
# ca-certificates, tzdata and mailcap are what Mattermost needs at runtime; curl serves the healthcheck only.
RUN apt-get -o Acquire::Retries=5 update \
 && apt-get -o Acquire::Retries=5 install -y --no-install-recommends ca-certificates tzdata mailcap curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid ${UID} --no-create-home --home-dir /mattermost --shell /usr/sbin/nologin mattermost \
 && mkdir -p /mattermost/data /mattermost/plugins /mattermost/client/plugins /mattermost/logs
COPY --from=server-build --chown=${UID}:${UID} /out/ /mattermost/
COPY --from=webapp --chown=${UID}:${UID} /src/webapp/channels/dist/ /mattermost/client/
COPY --chown=${UID}:${UID} server/build/entrypoint.sh /entrypoint.sh
RUN chmod 0755 /entrypoint.sh \
 && chown -R ${UID}:${UID} /mattermost
ENV PATH="/mattermost/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    MM_INSTALL_TYPE="docker" \
    MM_SERVICESETTINGS_ENABLELOCALMODE="true"
USER ${UID}
WORKDIR /mattermost
EXPOSE 8065
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8065/api/v4/system/ping || exit 1
ENTRYPOINT ["/entrypoint.sh"]
CMD ["mattermost"]

# ---------------------------------------------------------------- edge
FROM nginx:${NGINX_VERSION} AS edge
COPY deploy/egen/edge/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/egen/edge/embed.conf.default /etc/nginx/snippets/egen-embed.conf
COPY deploy/egen/edge/sso/ /usr/share/nginx/egen-sso/
COPY --chmod=755 deploy/egen/edge/egen-guard.sh /docker-entrypoint.d/45-egen-guard.sh
ENV EGEN_CORE_ROUTE=chat \
    EGEN_GUARD_DEFAULT_EXCLUDE="/oauth/ /plugins/ /signup/openid" \
    EGEN_GUARD_OUT=/usr/share/nginx/egen-sso/egen-guard.js
RUN /docker-entrypoint.d/45-egen-guard.sh
COPY deploy/egen/edge/egen-config.json.template /usr/share/egen/egen-config.json.template
COPY --chmod=755 deploy/egen/edge/40-egen-embed.sh /docker-entrypoint.d/40-egen-embed.sh
RUN mkdir -p /usr/share/nginx/egen
EXPOSE 80
