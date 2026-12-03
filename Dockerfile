FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ripgrep fd-find \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent@1.7.0 \
    && npm cache clean --force

COPY container/read-only.ts /opt/pi-telegram/read-only.ts
WORKDIR /workspace
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/pi"]
