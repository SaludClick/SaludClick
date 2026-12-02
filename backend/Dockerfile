FROM node:22-bookworm-slim AS build
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates curl gnupg \
    && rm -rf /var/lib/apt/lists/*
ARG CLAMAV_VERSION=1.5.5
RUN set -eu; \
    curl -fL --retry 3 "https://www.clamav.net/downloads/production/clamav-${CLAMAV_VERSION}.linux.x86_64.deb" -o /tmp/clamav.deb; \
    curl -fL --retry 3 "https://www.clamav.net/downloads/production/clamav-${CLAMAV_VERSION}.linux.x86_64.deb.sig" -o /tmp/clamav.deb.sig; \
    curl -fL --retry 3 https://raw.githubusercontent.com/Cisco-Talos/clamav-documentation/main/src/manual/cisco-talos.gpg -o /tmp/clamav-signing-key.gpg; \
    mkdir -m 0700 /tmp/clamav-gnupg; \
    gpg --homedir /tmp/clamav-gnupg --batch --import /tmp/clamav-signing-key.gpg; \
    gpg --homedir /tmp/clamav-gnupg --batch --verify /tmp/clamav.deb.sig /tmp/clamav.deb; \
    rm -rf /tmp/clamav.deb.sig /tmp/clamav-signing-key.gpg /tmp/clamav-gnupg
WORKDIR /app
COPY package*.json ./
COPY scripts/generate-prisma-client.cjs ./scripts/
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npm ci
COPY . .
RUN npm prune --omit=dev

FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini gosu ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /app ./
COPY --from=build /tmp/clamav.deb /tmp/clamav.deb
COPY --chown=node:node container-entrypoint.sh /usr/local/bin/container-entrypoint.sh
RUN dpkg -i /tmp/clamav.deb \
    && rm /tmp/clamav.deb \
    && sed -i 's/\r$//' /usr/local/bin/container-entrypoint.sh \
    && chmod 0755 /usr/local/bin/container-entrypoint.sh \
    && mkdir -p /var/lib/clamav /tmp/clamav /var/data/saludclick \
    && chown -R node:node /var/lib/clamav /tmp/clamav /var/data/saludclick \
    && chmod 0700 /var/data/saludclick
ENV NODE_ENV=production \
    CLAMSCAN_PATH=/usr/local/bin/clamscan \
    CLAMAV_DB_DIR=/tmp/clamav \
    PRIVATE_UPLOADS_DIR=/var/data/saludclick
EXPOSE 10000
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/container-entrypoint.sh"]
CMD ["node", "server.js"]
