# Dependabot (.github/dependabot.yml) proposes tag/digest updates automatically; the Trivy scan in CI reports known
# vulnerabilities of the base image. The application itself has no npm dependencies.
FROM node:26.3.0-alpine3.22

# bash/curl/jq are no longer needed: monitoring runs inside the Node process.
RUN apk upgrade --no-cache \
    && apk add --no-cache iputils tzdata \
       'busybox>=1.37.0-r24' 'busybox-binsh>=1.37.0-r24' 'ssl_client>=1.37.0-r24' \
    && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
       /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && test ! -e /usr/local/lib/node_modules

ENV TZ=Europe/Stockholm
ENV NODE_ENV=production

WORKDIR /app
COPY server.js runtime-paths.js fs-atomic.js http-body.js config-schema.js config-store.js password.js \
     monitor-lock.js status-checker.js notify.js icon-service.js sse.js metrics.js favicon-fetcher.js \
     package.json start.sh check-services.sh ./
RUN chmod +x /app/start.sh /app/check-services.sh \
    && mkdir -p /site /data/backups /app/public /app/defaults \
    && chown -R node:node /site /data
COPY site/index.html site/app.js site/style.css site/manifest.json site/sw.js site/icon.svg /app/public/
COPY defaults/config.json /app/defaults/config.json

# Run unprivileged. Bind-mounted ./site and ./data must be writable by this user (uid 1000 by default).
USER node
EXPOSE 3000
CMD ["/app/start.sh"]
