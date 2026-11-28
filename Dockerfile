# One Bun/Nitro app; STT and IB Gateway remain separate private services.
FROM oven/bun:1.4.4 AS builder
WORKDIR /app
COPY . .
# Lifecycle scripts are reviewed; prepare installs the required Effect patches.
RUN bun install --frozen-lockfile --ignore-scripts && bun run prepare
ARG VITE_API_BASE_URL
# Build SDK assets before Nitro indexes public files; no runtime secret enters either bundle.
RUN VITE_API_BASE_URL="$VITE_API_BASE_URL" bun run --filter @heads-up/g2 build \
    && mkdir -p public/g2 \
    && cp -R apps/g2/dist/. public/g2/ \
    && bun run build

FROM oven/bun:1.4.4 AS production
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/app/data
COPY --from=builder --chown=bun:bun /app/.output ./.output
COPY --from=builder --chown=bun:bun /app/node_modules ./node_modules
COPY --from=builder --chown=bun:bun /app/packages ./packages
COPY --from=builder --chown=bun:bun /app/package.json ./package.json
COPY --from=builder --chown=bun:bun /app/prompts ./prompts
RUN mkdir -p /app/data && chown bun:bun /app/data
USER bun
EXPOSE 3000
CMD ["bun", ".output/server/index.mjs"]
