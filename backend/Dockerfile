# SAAS BY OCTORIN — API image. Chromium is required for Arabic PDF rendering (playwright-core drives a system Chromium).
FROM node:22-bookworm-slim
ENV NODE_ENV=production CHROMIUM_PATH=/usr/bin/chromium
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-core ca-certificates tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev   # tsx runs the TypeScript sources directly
COPY tsconfig.json ./
COPY src ./src
COPY migrations ./migrations
RUN useradd --system --uid 10001 octorin && mkdir -p /app/data/uploads && chown -R octorin /app/data
USER octorin
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["npx", "tsx", "src/server.ts"]
