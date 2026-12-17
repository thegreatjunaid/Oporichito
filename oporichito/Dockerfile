FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /app/data && chown -R node:node /app/data
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/app/data
USER node
EXPOSE 3000
CMD ["node", "--max-old-space-size=1024", "server.js"]
