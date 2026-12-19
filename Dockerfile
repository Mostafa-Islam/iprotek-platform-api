# File: Dockerfile
# Purpose: The API image for staging / demo servers (Step 45). Three stages:
#          build   → all packages, Prisma client, `nest build`
#          tools   → the build stage as it is (has tsx + the sources): used ONLY by deploy/seed-demo.sh for `prisma db seed`
#          runtime → production packages + the Prisma CLI (for `migrate deploy`), the compiled app, non-root user "node"
# Build: docker build -t iprotek-api .

# ---------- Build ----------
FROM node:24.12.0-alpine3.22 AS build
WORKDIR /app
# Packages first, so a code change doesn't reinstall them
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The Prisma client is generated into src/generated/prisma, then compiled with the app
RUN npx prisma generate --config prisma7.config.ts && npm run build

# ---------- Tools (demo seed) ----------
FROM build AS tools
ENV NODE_ENV=development

# ---------- Runtime ----------
FROM node:24.12.0-alpine3.22 AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    UPLOAD_DIR=/app/uploads
WORKDIR /app
COPY package.json package-lock.json ./
# Production packages only, plus the pinned Prisma CLI (a dev dependency) so the start can run `migrate deploy`
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm install --no-save --no-audit --no-fund prisma@7.10.1 \
    && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY prisma ./prisma
COPY prisma7.config.ts docker-entrypoint.sh ./
# The uploads folder belongs to "node": a new Docker volume mounted here copies this owner, so the app can write to it
RUN mkdir -p /app/uploads && chown -R node:node /app/uploads && chmod +x docker-entrypoint.sh
USER node
EXPOSE 4000
# Healthy = the API answers and the database is reachable
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
    CMD wget -qO- http://127.0.0.1:4000/health > /dev/null || exit 1
ENTRYPOINT ["./docker-entrypoint.sh"]
