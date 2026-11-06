# No dependencies: plain Node, global fetch, nothing to install.
FROM node:20-alpine

WORKDIR /app
COPY server.js index.html ./

ENV NODE_ENV=production
EXPOSE 8080

# Run as a non-root user.
USER node

CMD ["node", "server.js"]
