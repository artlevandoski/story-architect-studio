# The self-hosted edition of Story Architect Studio (SELF_HOSTING.md).
# The build runs on the builder's own processor; its output is plain
# JavaScript, so the same result serves amd64 and arm64.
FROM --platform=$BUILDPLATFORM node:26-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
ARG RELEASE=unknown
RUN RELEASE="$RELEASE" npm run build:selfhost

FROM node:26-alpine
RUN apk add --no-cache tzdata
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
WORKDIR /app
COPY --from=build /src/dist-selfhost ./
VOLUME /data
EXPOSE 8080
# Starts as root only to give the data folder to PUID:PGID, then runs as that user.
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
