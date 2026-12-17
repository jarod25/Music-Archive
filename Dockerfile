# Keep both runtimes on the same Alpine release and musl ABI. The final
# image does not need Debian's essential perl-base or Node's package manager.
FROM node:22-alpine3.24 AS node-runtime
FROM python:3.13-alpine3.24
# Refresh all inherited packages and install only Node's C++ runtime dependency.
RUN apk upgrade --no-cache \
    && apk add --no-cache libstdc++
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
RUN node --version \
    && python -c 'import sqlite3, ssl; print(sqlite3.sqlite_version, ssl.OPENSSL_VERSION)'
WORKDIR /app
COPY package.json .
COPY requirements.txt .
# Keep the package installer and its bundled libraries out of the running app.
# The image is immutable: dependency changes require rebuilding it.
RUN python -m pip install --no-cache-dir --only-binary=:all: -r requirements.txt \
    && python -m pip check \
    && python -m pip uninstall -y setuptools wheel pip \
    && python -c 'import shutil, sysconfig; from pathlib import Path; shutil.rmtree(Path(sysconfig.get_path("stdlib")) / "ensurepip")' \
    && python -c 'import importlib.util; assert all(importlib.util.find_spec(n) is None for n in ("pip", "setuptools", "wheel", "ensurepip"))'
COPY app ./app
RUN addgroup -S -g 10001 archive && adduser -S -D -H -u 10001 -G archive archive
ENV MUSIC_ARCHIVE_DB=/data/archive.sqlite3 MUSIC_ARCHIVE_MODE=prod PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000","--no-access-log","--no-server-header"]
