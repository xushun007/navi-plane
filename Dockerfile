FROM node:24-bookworm-slim
RUN npm install --global pnpm@11.16.0
ARG NAVI_INSTALL_CODEX=false
RUN if [ "$NAVI_INSTALL_CODEX" = true ]; then npm install --global @openai/codex@0.180.0; fi
WORKDIR /app
COPY --chown=node:node . .
RUN chown node:node /app
USER node
RUN mkdir -p apps/agent-server/.local apps/control-plane/.local && pnpm install --frozen-lockfile
ENV HOST=0.0.0.0
