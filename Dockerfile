# syntax=docker/dockerfile:1
#
# ONNX Forge: a self-contained image. It REPLACES Oracle's OML4Py client container: it installs the OML4Py client
# itself, on a plain Python 3.13 base, from the zip you download from Oracle (you accept Oracle's license on their site).
#
#   1. Download oml4py-client-linux-x86_64-2.1.1.zip from Oracle and put it in ./vendor/   (see vendor/README.md)
#      (the zip as downloaded, or the client/ folder from inside it; both work)
#   2. docker build -t onnx-forge .          (or: podman build -t onnx-forge .)
#
# Placeholder-only image (no Oracle files, no torch, NOT a real converter; for trying the interface):
#   docker build --build-arg ONNX_FORGE_CONVERTER=mock -t onnx-forge:mock .
#
# The image runs as an unprivileged user (UID 10001) and listens on one port (7860).

# An ARG used in a FROM line must be declared before the first FROM.
ARG PYTHON_IMAGE=docker.io/library/python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7

# ---------- Stage 1: build the React UI ----------
FROM docker.io/library/node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS frontend
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------- Stage 2: the Python environment, with Oracle's OML4Py client ----------
# This stage is thrown away after the build. Oracle's zip is COPYed in here (COPY is done by the builder itself, so it also works
# where SELinux blocks bind mounts, such as rootless Podman on Oracle Linux) and only the finished virtual environment is carried
# into the final image. Oracle's zip and wheel therefore never appear in the final image's layers.
# Oracle's OML4Py 2.1.1 client wheel is built for Python 3.13 on Linux x86_64 (cp313, linux_x86_64).
FROM ${PYTHON_IMAGE} AS pyenv

# "oml" installs the real OML4Py client. "mock" builds the placeholder-only image and skips every Oracle file.
ARG ONNX_FORGE_CONVERTER=oml
ARG PIP_INDEX_URL=https://pypi.org/simple
# The OML4Py client dependencies, pinned as Oracle documents them. CI points this at an empty file to test the mechanics.
ARG OML4PY_REQUIREMENTS=requirements-oml4py.txt

WORKDIR /build
RUN python -m venv /opt/venv
ENV PATH=/opt/venv/bin:${PATH}

# Our own dependencies, from the lock file: exact versions, each checked against its recorded hash.
COPY backend/requirements.txt backend/requirements-oml4py.txt backend/requirements-oml4py-ci.txt ./
RUN python -m pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" --require-hashes -r requirements.txt

# The OML4Py client (skipped for the placeholder-only image).
COPY vendor/ /vendor/
RUN set -eu; \
    if [ "${ONNX_FORGE_CONVERTER}" = "oml" ]; then \
      wheel=""; \
      zip="$(ls /vendor/oml4py-client-linux-x86_64-*.zip 2>/dev/null | head -n 1 || true)"; \
      if [ -n "${zip}" ]; then \
        echo "Installing the OML4Py client from ${zip}"; \
        mkdir /tmp/oml; \
        python -m zipfile -e "${zip}" /tmp/oml; \
        wheel="$(ls /tmp/oml/client/oml-*-cp313-cp313-linux_x86_64.whl 2>/dev/null | head -n 1 || true)"; \
      else \
        wheel="$(ls /vendor/client/oml-*-cp313-cp313-linux_x86_64.whl 2>/dev/null | head -n 1 || true)"; \
        if [ -n "${wheel}" ]; then echo "Installing the OML4Py client from the unzipped folder: ${wheel}"; fi; \
      fi; \
      if [ -z "${wheel}" ]; then \
        echo "ERROR: Oracle's OML4Py client was not found (looked for client/oml-*-cp313-cp313-linux_x86_64.whl)." >&2; \
        echo "  Put oml4py-client-linux-x86_64-2.1.1.zip (not unzipped) in ./vendor/, or the client/ folder from inside it (see vendor/README.md)." >&2; \
        echo "  Or build the placeholder-only image: --build-arg ONNX_FORGE_CONVERTER=mock" >&2; \
        echo "  What ./vendor/ contains:" >&2; \
        ls -R /vendor 2>&1 | head -n 40 >&2; \
        if [ -n "${zip}" ]; then echo "  What ${zip} contains:" >&2; python -m zipfile -l "${zip}" >&2; fi; \
        exit 1; \
      fi; \
      python -m pip install --no-cache-dir --only-binary=:all: --index-url "${PIP_INDEX_URL}" \
        --extra-index-url https://download.pytorch.org/whl/cpu -r "${OML4PY_REQUIREMENTS}"; \
      python -m pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" "${wheel}"; \
      python -c "from oml.utils import ONNXPipeline, ONNXPipelineConfig; print('OML4Py client installed: ONNXPipeline is available')" \
        || { echo "ERROR: the OML4Py client installed, but 'from oml.utils import ONNXPipeline, ONNXPipelineConfig' failed (see above)." >&2; exit 1; }; \
    else \
      echo "ONNX_FORGE_CONVERTER=${ONNX_FORGE_CONVERTER}: skipping the OML4Py client (placeholder-only image)"; \
    fi; \
    rm -rf /tmp/oml /vendor

# ---------- Stage 3: the runtime image ----------
FROM ${PYTHON_IMAGE}
ARG ONNX_FORGE_CONVERTER=oml

USER root
WORKDIR /app

# Only the finished environment comes across, never Oracle's zip or wheel.
COPY --from=pyenv /opt/venv /opt/venv
ENV PATH=/opt/venv/bin:${PATH}

COPY LICENSE ./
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
    ONNX_FORGE_CONVERTER=${ONNX_FORGE_CONVERTER} \
    HF_HOME=/data/cache/hf \
    XDG_CACHE_HOME=/data/cache \
    MPLCONFIGDIR=/data/cache/matplotlib \
    PYTHONPATH=/app \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

VOLUME ["/data"]
# The only listening port. Publish it on the host's loopback: -p 127.0.0.1:7860:7860
EXPOSE 7860

# Everything from here on, including the process itself, is not root.
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:7860/api/health', timeout=3)"]

ENTRYPOINT ["python", "-m", "onnx_forge"]
CMD []
