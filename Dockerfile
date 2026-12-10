FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION NODE_ENV=production DATA_DIR=/data
VOLUME /data
CMD ["node", "src/server.js"]
