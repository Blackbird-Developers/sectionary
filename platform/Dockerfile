# Blimp's AI commands (`npm run ai`, docs/AI.md) as a container: the blimp-ai task that runs them in AWS.
# .github/workflows/blimp-ai.yml builds it and runs one command in it. Build from the repo root:
#
#   docker build -f platform/Dockerfile -t blimp-ai .
#   (then: docker run blimp-ai export --clean 3, with the task's settings)
#
# It holds the platform's code, the model database's migrations, the trainer that is sent to SageMaker, and the two
# web files the platform reads: the capture rules, and what a version's scores are (shared with the app's page of versions).
# Nothing of the model goes in: its files are in S3. platform/Dockerfile.dockerignore lists what goes in, and
# src/ai-image.test.ts checks that it holds everything `npm run ai` imports.

FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /app/platform
COPY platform/package.json platform/package-lock.json ./
# tsx, which runs the TypeScript as `npm run ai` does, is a dev dependency: install those too.
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY platform/tsconfig.json ./
COPY platform/src ./src
COPY platform/ai-db ./ai-db
COPY platform/trainer ./trainer
COPY web/src/lib/review-rules.ts web/src/lib/model-versions.ts web/src/lib/people-data.ts /app/web/src/lib/
USER node
ENTRYPOINT ["node", "--import", "tsx", "src/ai.ts"]
CMD ["list"]
