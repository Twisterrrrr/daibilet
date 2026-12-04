FROM node:22.13.1-bookworm-slim@sha256:83fdfa2a4de32d7f8d79829ea259bd6a4821f8b2d123204ac467fbe3966450fc
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates coreutils procps util-linux \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /benchmark
RUN npm install --global pnpm@11.7.0 && npm install --prefix /benchmark pg@8.13.0
COPY linux/preload-memory.mjs /benchmark/preload-memory.mjs
COPY linux/sample-processes.sh /benchmark/sample-processes.sh
COPY linux/start-api.mjs /benchmark/start-api.mjs
COPY linux/driver.mjs /benchmark/driver.mjs
COPY run/summarize-run.mjs /benchmark/summarize-run.mjs
COPY run/summarize-comparison.mjs /benchmark/summarize-comparison.mjs
RUN chmod 0555 /benchmark/sample-processes.sh
ENV NODE_OPTIONS=--import=/benchmark/preload-memory.mjs
