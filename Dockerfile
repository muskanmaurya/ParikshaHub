FROM node:22.20.0-bookworm AS build
WORKDIR /app
COPY package*.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY services/application-service/package.json services/application-service/
COPY services/exam-service/package.json services/exam-service/
COPY services/evaluation-service/package.json services/evaluation-service/
COPY services/publication-service/package.json services/publication-service/
RUN npm ci --no-fund --no-audit
COPY . .
RUN npm run generate && npm run build

FROM build AS api
COPY --from=netvark/mc:20260920@sha256:e3f00efe7528001269aec430d74809b57123d8f280afaa8a31d5cc95000c8803 /opt/bin/mc /usr/local/bin/mc
RUN mkdir /app/pub-key && chown node:node /app/pub-key
RUN mkdir /app/scan-key /app/scan-store /app/scan-hubs && chown node:node /app/scan-key /app/scan-store /app/scan-hubs
RUN mkdir /app/card-read /app/card-write /app/card-auth && chown node:node /app/card-read /app/card-write /app/card-auth
RUN mkdir /app/runtime /app/gateway /app/photo-access && chown node:node /app/runtime /app/gateway /app/photo-access
USER node
CMD ["sh", "-ec", "cd services/$SERVICE && ../../node_modules/.bin/prisma migrate deploy && exec node dist/server.js"]

FROM nginx:1.28.0-alpine AS web
COPY infrastructure/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
