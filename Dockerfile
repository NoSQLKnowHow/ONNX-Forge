# syntax=docker/dockerfile:1
#
# ONNX Forge: one image, built on Oracle's OML4Py client image (the only place `oml` runs).
#
#   docker login container-registry.oracle.com      # one-time; accept the OML4Py license first
#   docker build -t onnx-forge .
#
# The image runs as an unprivileged user (UID 10001) and listens on one port (7860).

# An ARG used in a FROM line must be declared before the first FROM.
# Oracle documents Python 3.13.5 in this image. Override OML4PY_IMAGE only for testing the
# web layer with a stand-in base (use ONNX_FORGE_CONVERTER=mock at run time in that case).
ARG OML4PY_IMAGE=container-registry.oracle.com/database/oml4py-client:2.1.1.0.0

# ---------- Stage 1: build the React UI ----------
FROM docker.io/library/node:22-slim AS frontend
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------- Stage 2: runtime ----------
FROM ${OML4PY_IMAGE}

USER root
WORKDIR /app

# Our dependencies only. The image already pins torch, transformers, onnx, onnxruntime and
# sentencepiece, so they are deliberately not in requirements.txt. The index is explicit because
# the demo found the base image pointing at an Oracle-internal index that does not resolve outside Oracle.
ARG PIP_INDEX_URL=https://pypi.org/simple
COPY backend/requirements.txt ./
RUN python3 -m pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" -r requirements.txt

COPY backend/onnx_forge ./onnx_forge
COPY --from=frontend /app/dist ./static

# An unprivileged user with a fixed UID, and a private data directory.
RUN groupadd --gid 10001 forge \
 && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin forge \
 && mkdir -p /data \
 && chown 10001:10001 /data \
 && chmod 700 /data

ENV ONNX_FORGE_DATA_DIR=/data \
    ONNX_FORGE_STATIC_DIR=/app/static \
    ONNX_FORGE_HOST=0.0.0.0 \
    ONNX_FORGE_PORT=7860 \
    ONNX_FORGE_CONVERTER=oml \
    HF_HOME=/data/cache/hf \
    PYTHONPATH=/app \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

VOLUME ["/data"]
# The only listening port. Publish it on the host's loopback: -p 127.0.0.1:7860:7860
EXPOSE 7860

# Everything from here on, including the process itself, is not root.
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:7860/api/health', timeout=3)"]

# The base image may define its own entrypoint or command; replace both.
ENTRYPOINT ["python3", "-m", "onnx_forge"]
CMD []
