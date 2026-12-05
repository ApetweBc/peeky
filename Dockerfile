FROM node:22-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && mkdir -p /app/data /app/logs && chown -R node:node /app
ENV PORT=3030
USER node
EXPOSE 3030
CMD ["node", "dist/server.js"]
