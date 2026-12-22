# Stdio MCP container for OB-Nano (zero npm dependencies).
FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json LICENSE ./
COPY bin ./bin
COPY src ./src
COPY skills ./skills
COPY system-wiki ./system-wiki

RUN mkdir -p /tmp/ob-nano-user-wiki && chown -R node:node /app /tmp/ob-nano-user-wiki

USER node

ENV OB_USER_WIKI_DIR=/tmp/ob-nano-user-wiki

ENTRYPOINT ["node", "--no-warnings", "bin/ob-nano.js", "mcp"]
