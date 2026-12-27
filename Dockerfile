# better-sqlite3 is compiled here when it has no ready-made build for this
# machine. The full Node image has the compiler, which the final image doesn't need.
FROM node:22-bookworm AS modules
WORKDIR /app
COPY package.json package-lock.json ./
RUN YOUTUBE_DL_SKIP_DOWNLOAD=true npm ci --omit=dev

FROM node:22-bookworm-slim

# ffmpeg turns YouTube audio into MP3. yt-dlp[default] includes the scripts it
# needs to solve YouTube's JavaScript challenges, which it runs with Node.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
# YouTube changes often. A new value here installs the newest yt-dlp instead of
# reusing the cached one.
ARG YTDLP_REFRESH=
RUN echo "yt-dlp refresh: $YTDLP_REFRESH" \
 && python3 -m venv /opt/yt-dlp \
 && /opt/yt-dlp/bin/pip install --no-cache-dir "yt-dlp[default]" \
 && ln -s /opt/yt-dlp/bin/yt-dlp /usr/local/bin/yt-dlp \
 && echo "--js-runtimes node" > /etc/yt-dlp.conf

WORKDIR /app
COPY . .
COPY --from=modules /app/node_modules ./node_modules

ENV NODE_ENV=production \
    HOME=/home/node \
    PORT=3000 \
    ESOUND_DATA_DIR=/data \
    YTDLP_PLAYER_CLIENTS=default
VOLUME /data
EXPOSE 3000

ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "server.js"]
