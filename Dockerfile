FROM node:22-slim AS app
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# devDependencies are kept on purpose: migrate/seed run through tsx
RUN npm ci --include=dev
COPY . .
RUN npx next build
EXPOSE 3000
# Migrations are forward-only and idempotent, so applying them on every start is safe.
CMD ["sh", "-c", "npm run migrate && npx next start -p 3000"]
