FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --omit=dev
COPY src ./src
# runs unprivileged; read access to the logs via group seclog (group_add in docker-compose.yml)
USER node
EXPOSE 3002
CMD ["node", "src/index.js"]
