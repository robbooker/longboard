FROM node:22-slim

WORKDIR /app

COPY guard.mjs oauth.mjs seal.mjs signature.mjs server.mjs ./

USER node

EXPOSE 8080

CMD ["node", "server.mjs"]
