# The crawler (Lane A) as a container: the sectionary-crawler task, which runs the crawler's commands in AWS so that no
# computer has to (docs/CRAWLER-AWS.md). .github/workflows/crawler.yml builds it and runs one command in it. Build from
# the repo root:
#
#   docker build -f ops/crawler/Dockerfile -t sectionary-crawler .
#   (then: docker run sectionary-crawler crawl --report, with the task's settings)
#
# It holds the crawler's code and settings (src/, scripts/, config/), the seed lists as this commit has them, the
# platform code the capture lane runs (import, retakes, recipes) with the web files that code shares, Chromium with its
# system libraries and fonts, and ffmpeg for clips. What the crawler keeps between runs is on the file system mounted at
# /mnt/crawler (EFS in AWS): data/, data-archive/, seeds/ and the plan files are links to it, so every command finds
# them where it does on a computer. ops/crawler/Dockerfile.dockerignore lists what goes in, and
# src/crawler-image.test.ts checks that it holds what the commands import.

FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c

# ffmpeg encodes clips (src/clip-encode.ts).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# tsx, which runs the TypeScript as npm run does, is a dev dependency: install those too. Chromium goes where every
# user finds it, with the system libraries and fonts it needs; playwright is pinned in package.json. Google Chrome too:
# captures run in it (CRAWLER_BROWSER below, src/capture-browser.ts) because Chromium on Linux cannot play H.264, the
# format of most stores' videos, so they never started and got no clip. The checks keep Playwright's Chromium.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npm ci --no-audit --no-fund \
 && npx playwright install --with-deps chromium chrome \
 && rm -rf /var/lib/apt/lists/* && npm cache clean --force
COPY platform/package.json platform/package-lock.json ./platform/
RUN cd platform && npm ci --no-audit --no-fund && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY config ./config
COPY ops/hello-capture.ts ./ops/
COPY ops/crawler/run.ts ./ops/crawler/
COPY platform/tsconfig.json ./platform/
COPY platform/src ./platform/src
COPY web/src/contracts ./web/src/contracts
COPY web/src/lib ./web/src/lib
COPY web/src/server ./web/src/server
# The seed lists as this commit has them: run.ts brings them into the kept seeds/ the way git pull would.
COPY seeds ./seeds-from-git

# What the crawler keeps lives under /mnt/crawler: the EFS file system in AWS, a folder of the container's own anywhere
# else. The links put it where the commands look. web/ has no packages of its own here: the web files the platform
# code imports find theirs among the platform's. And /app takes new files, as a checkout does (the checks write _tmp/).
RUN mkdir -p /mnt/crawler && chown node:node /mnt/crawler /app \
 && ln -s /mnt/crawler/data data \
 && ln -s /mnt/crawler/data-archive data-archive \
 && ln -s /mnt/crawler/seeds seeds \
 && for plan in retakes.json recipes.json; do ln -s "/mnt/crawler/plans/$plan" "$plan" && ln -s "/mnt/crawler/plans/$plan" "platform/$plan"; done \
 && ln -s /app/platform/node_modules web/node_modules

# CRAWLER_COMMIT is the commit the manifests say they were captured by (src/capture-page.ts); there is no git in here.
# Chromium's scratch profile goes on the task's own disk, not on the network file system (CRAWL_TMP, src/crawl.ts),
# and the queue keeps a journal that works there (QUEUE_JOURNAL_MODE, src/queue.ts).
ARG CRAWLER_COMMIT=""
ENV CRAWLER_COMMIT=$CRAWLER_COMMIT \
    CRAWLER_BROWSER=chrome \
    CRAWLER_STATE=/mnt/crawler \
    CRAWL_TMP=/tmp/crawl \
    QUEUE_JOURNAL_MODE=DELETE
USER node
ENTRYPOINT ["node", "--import", "tsx", "ops/crawler/run.ts"]
CMD ["crawl", "--report"]
