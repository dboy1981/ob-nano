# Stdio MCP container for OB-Nano (zero npm dependencies).
FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json LICENSE ./
COPY bin ./bin
COPY src ./src
COPY skills ./skills

RUN mkdir -p /tmp/ob-nano-wiki && chown -R node:node /app /tmp/ob-nano-wiki

USER node

ENV OB_WIKI_DIR=/tmp/ob-nano-wiki

ENTRYPOINT ["node", "--no-warnings", "bin/ob-nano.js", "mcp"]
