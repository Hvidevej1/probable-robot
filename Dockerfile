FROM node:22-alpine
WORKDIR /app
COPY tjeneste/package.json /app/tjeneste/package.json
RUN npm install --prefix tjeneste --omit=dev
COPY . .
USER node
EXPOSE 3000
CMD ["node", "tjeneste/server.mjs"]
