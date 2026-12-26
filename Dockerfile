# Build stage
FROM node:26.15.0-alpine@sha256:6316205c61940e2821a5baabed2268a84599ab9e14b220781104dcadc62eae84 AS builder

# Install pnpm via corepack
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install -g corepack@0.37.0 && corepack enable

WORKDIR /app

# Copy package files
COPY package.json pnpm-lock.yaml ./
RUN corepack install

# Install dependencies
RUN pnpm install --frozen-lockfile

# Copy source code
COPY tsconfig.json ./
COPY src/ ./src/

# Build TypeScript
RUN pnpm run build

# Production stage
FROM node:26.15.0-alpine@sha256:6316205c61940e2821a5baabed2268a84599ab9e14b220781104dcadc62eae84

# Install pnpm via corepack
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install -g corepack@0.37.0 && corepack enable

WORKDIR /app

# Copy package files
COPY package.json pnpm-lock.yaml ./
RUN corepack install

# Install production dependencies only
RUN pnpm install --frozen-lockfile --prod

# Copy built files from builder
COPY --from=builder /app/dist ./dist

# Copy discovery responder
COPY mcp-announce.cjs ./

# Copy web files
COPY web/ ./web/

# Copy example config (user should mount their own config.json)
COPY config.example.json ./config.example.json

# Create data directory for config (writable by the unprivileged runtime user)
RUN mkdir -p /app/data && chown 1000:1000 /app/data

# Set default config path to writable data directory
ENV CONFIG_PATH=/app/data/config.json

# Default port
ENV PORT=9634

# Expose port
EXPOSE 9634

# Health check (probes / because /api/* answers 401 when AUTH_PASSWORD is set)
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:9634/ || exit 1

# Run as the unprivileged "node" user shipped with the image (UID/GID 1000).
# A bind mount on /app/data must be writable by it: see the upgrade note in README.md.
USER 1000:1000

# Run the application
CMD ["node", "dist/index.js"]
