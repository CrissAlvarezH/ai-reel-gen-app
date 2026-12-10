# The runner: the image every isolated job runs in (server/isolation.ts, the cloud's docs/motor-central.md §3). An
# agent's turn (Claude Code), a carousel's render.sh, a video's npm install: Node, Python with tools/' requirements,
# ffmpeg, Remotion's headless Chrome and what it needs, and the Claude Code CLI. Built from the repo's root:
#   studio/scripts/build-runner-image.sh [tag]
FROM node:22-bookworm-slim

ARG CLAUDE_CODE_VERSION=latest
# faster-whisper and yt-dlp (tools/requirements-whisper.txt): tools/footage.py transcribes a recording with them.
ARG WITH_WHISPER=1

# ffmpeg; iptables and setpriv for the entrypoint; what Chrome headless needs on Linux (Remotion's list) and fonts
# with emoji and the usual scripts; git and curl, which an agent expects to find.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git bash ffmpeg iptables util-linux \
      python3 python3-venv python3-pip \
      libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 libasound2 libxrandr2 libxkbcommon0 libxfixes3 \
      libxcomposite1 libxdamage1 libpango-1.0-0 libcairo2 libcups2 libdrm2 libxshmfence1 \
      fonts-liberation fonts-noto-core fonts-noto-color-emoji fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

# Python with tools/' requirements, in /opt/venv: the entrypoint links it as the workspace's .venv, which the agent uses.
COPY tools/requirements.txt tools/requirements-whisper.txt /tmp/req/
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir -r /tmp/req/requirements.txt \
    && if [ "$WITH_WHISPER" = 1 ]; then /opt/venv/bin/pip install --no-cache-dir -r /tmp/req/requirements-whisper.txt; fi \
    && rm -rf /tmp/req
ENV PATH=/opt/venv/bin:$PATH

# Remotion's headless Chrome for this platform, once, where every video's shared-chrome.sh points
# (REEL_REMOTION_CACHE). Writable: a newer Remotion than the template's downloads its own there, inside its container.
COPY template/package.json /tmp/remotion/package.json
RUN cd /tmp/remotion && npm install --no-audit --no-fund --silent \
    && npx remotion browser ensure \
    && mkdir -p /opt/remotion && mv node_modules/.remotion/chrome-headless-shell /opt/remotion/ \
    && chmod -R a+rwX /opt/remotion \
    && cd / && rm -rf /tmp/remotion /root/.npm
ENV REEL_REMOTION_CACHE=/opt/remotion

RUN npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && rm -rf /root/.npm
ENV DISABLE_AUTOUPDATER=1

COPY studio/container/entrypoint.sh /usr/local/bin/reel-runner
RUN chmod 755 /usr/local/bin/reel-runner
ENTRYPOINT ["/usr/local/bin/reel-runner"]
CMD ["bash"]
