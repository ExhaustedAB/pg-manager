FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# With DATABASE_URL set, all data (including ID documents) lives in Postgres and /data is unused.
# Without it, a local database is kept in /data — mount a persistent volume there.
ENV DATA_DIR=/data PORT=3000 TZ=Asia/Kolkata
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
