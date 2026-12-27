FROM node:24-trixie-slim
WORKDIR /app
COPY server.ts .
USER node
CMD ["node", "--max-old-space-size=64", "server.ts"]
