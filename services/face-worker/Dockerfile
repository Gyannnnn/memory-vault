FROM python:3.12-slim AS base
# No telemetry from onnxruntime or Hugging Face, ever (the service also turns it off in code).
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 HF_HOME=/models/hf \
    ORT_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_TELEMETRY=1
WORKDIR /app
COPY pyproject.toml ./
COPY face_worker face_worker
RUN pip install . && pip install --no-deps rapidocr-onnxruntime==1.4.4
RUN useradd --system --uid 10001 worker && mkdir -p /models && chown worker /models

# docker build --target test: the service's own tests (models come from the models volume).
FROM base AS test
RUN pip install "pytest>=8,<9"
COPY tests tests
USER worker
CMD ["python", "-m", "pytest", "-q"]

FROM base AS runtime
USER worker
EXPOSE 8090
CMD ["python", "-m", "face_worker.server"]
