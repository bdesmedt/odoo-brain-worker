FROM node:22-slim

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev --no-audit --no-fund
COPY src ./src

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "src/worker.js"]
