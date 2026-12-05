FROM ghcr.io/astral-sh/uv:0.13.9 AS uv
FROM python:3.12-slim
COPY --from=uv /uv /usr/local/bin/uv
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV HF_HUB_DISABLE_XET=1
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev
COPY --chown=1000:1000 app.py index.html config.js voice.js public-voice.js style.css ./
RUN useradd --create-home --uid 1000 ai-voice
USER ai-voice
EXPOSE 7860
CMD ["/app/.venv/bin/uvicorn", "app:app", "--host", "0.0.0.0", "--port", "7860"]
