FROM node:22-alpine
RUN apk add --no-cache wget
WORKDIR /app
COPY tjeneste/package.json /app/tjeneste/package.json
RUN npm install --prefix tjeneste --omit=dev
COPY . .
RUN mkdir -p /app/data/eboeger && chown -R node:node /app/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=15s --retries=12 CMD wget -qO- http://127.0.0.1:3000/ || exit 1
CMD ["node", "tjeneste/server.mjs"]
