FROM node:22-bookworm-slim AS node-runtime
FROM python:3.13-slim
# Refresh the inherited distro packages as well as installing the Node runtime dependency.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
RUN node --version
WORKDIR /app
COPY package.json .
COPY requirements.txt .
# Keep the package installer and its bundled libraries out of the running app.
# The image is immutable: dependency changes require rebuilding it.
RUN python -m pip install --no-cache-dir -r requirements.txt \
    && python -m pip check \
    && python -m pip uninstall -y setuptools wheel pip \
    && python -c 'import shutil, sysconfig; from pathlib import Path; shutil.rmtree(Path(sysconfig.get_path("stdlib")) / "ensurepip")' \
    && python -c 'import importlib.util; assert all(importlib.util.find_spec(n) is None for n in ("pip", "setuptools", "wheel", "ensurepip"))'
COPY app ./app
RUN groupadd --gid 10001 archive && useradd --uid 10001 --gid 10001 --no-create-home archive
ENV MUSIC_ARCHIVE_DB=/data/archive.sqlite3 MUSIC_ARCHIVE_MODE=prod PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000","--no-access-log","--no-server-header"]
