# Madar Gate — serves a sold copy of the system and refuses to serve it until
# the copy holds a valid license. Build context is the repo root:
#   docker build -f deploy/gate/Dockerfile -t madar-suite .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL \
    VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
RUN npm run build

FROM node:22-alpine
WORKDIR /gate
COPY deploy/gate/package.json ./
COPY deploy/gate/server.mjs deploy/gate/activation.js deploy/gate/limits.mjs deploy/gate/public.pem ./
COPY --from=build /app/dist /srv
ENV PORT=8080 DIST_DIR=/srv DATA_DIR=/data
VOLUME /data
EXPOSE 8080
CMD ["node", "server.mjs"]
