FROM node:20-alpine

WORKDIR /app/engine
ENV NODE_ENV=production
LABEL org.opencontainers.image.description="Taktis Engine — 3D Micro-Genre Matrix & Queue Intelligence Service"

COPY package.json* ./
COPY . ./

RUN addgroup -S taktis && adduser -S taktis -G taktis && mkdir -p /app/engine/state && chown -R taktis:taktis /app/engine
USER taktis

EXPOSE 4536

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4536)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
