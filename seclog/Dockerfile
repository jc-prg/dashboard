# node:sqlite is built into Node 22 - no native module to compile (the server is a Raspberry Pi)
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --omit=dev
COPY src ./src
# runs unprivileged; read access to the logs via group seclog (group_add in docker-compose.yml),
# write access only to the mounted state directory (config/seclog-state)
USER node
EXPOSE 3002
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3002/health >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
