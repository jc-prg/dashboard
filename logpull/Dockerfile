# no runtime dependencies - fetch is built into Node 22
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
# runs unprivileged; writes only to the mounted /out (config/seclog-remote) and /state (config/logpull-state)
USER node
HEALTHCHECK --interval=60s --timeout=5s CMD node src/index.js health || exit 1
CMD ["node", "src/index.js"]
