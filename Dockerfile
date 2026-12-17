# Pin Node.js to a supported major version. For reproducible builds, pin the digest as well:
#   docker buildx imagetools inspect node:24-alpine   ->   FROM node:24.11.1-alpine3.22@sha256:<digest>
# Dependabot (.github/dependabot.yml) proposes digest/tag updates automatically.
FROM node:24.11.1-alpine3.22

# bash/curl/jq are no longer needed: monitoring runs inside the Node process.
RUN apk add --no-cache iputils tzdata

ENV TZ=Europe/Stockholm
ENV NODE_ENV=production

WORKDIR /app
COPY server.js runtime-paths.js status-checker.js favicon-fetcher.js notify.js package.json start.sh check-services.sh ./
RUN chmod +x /app/start.sh /app/check-services.sh \
    && mkdir -p /site /data/backups /app/public /app/defaults \
    && chown -R node:node /site /data
COPY site/index.html site/app.js site/style.css site/manifest.json site/sw.js site/icon.svg /app/public/
COPY defaults/config.json /app/defaults/config.json

# Run unprivileged. Bind-mounted ./site and ./data must be writable by this user (uid 1000 by default).
USER node
EXPOSE 3000
CMD ["/app/start.sh"]
