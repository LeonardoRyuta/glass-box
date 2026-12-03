# Glass Box agent image, built in CI (.github/workflows/container.yml) and deployed to a Phala
# TDX CVM by digest. The base image is pinned by digest so the measured app is reproducible.
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.21.0 --activate

# Dependencies first (cached). All workspace manifests are needed for the frozen lockfile.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY agent/package.json agent/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@glass-box/agent..."

COPY packages/shared/src packages/shared/src
COPY packages/shared/tsconfig.json packages/shared/
COPY agent/src agent/src
COPY agent/tsconfig.json agent/

WORKDIR /app/agent
RUN mkdir -p /data
ENV NODE_ENV=production GLASS_BOX_DATA=/data
EXPOSE 8787

# Runs as root: the dstack guest-agent socket mounted at /var/run/dstack.sock is root-owned.
# Isolation comes from the confidential VM, which runs only this container.
CMD ["node", "--import", "tsx", "src/index.ts", "--serve", "--port", "8787", "--interval", "600"]
