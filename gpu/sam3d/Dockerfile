# syntax=docker/dockerfile:1.8
# Candidate build: no gated checkpoint download and no HF/API token build args.
# Linux/amd64 only. Real CUDA extension compilation requires owner validation.
FROM mambaorg/micromamba:2.3.2@sha256:ce2026639d612fbe837a35ca9d513292a8d776a24a5e6c82cccf9dddf45ad3d2 AS mamba
FROM nvidia/cuda:12.8.1-cudnn-devel-ubuntu22.04@sha256:ad6d59a3bbf3e82c1c849c9ac09cfc2a3e0bbb8655042fd899be6681b3fe2a85
COPY --from=mamba /bin/micromamba /usr/local/bin/micromamba
ENV DEBIAN_FRONTEND=noninteractive MAMBA_ROOT_PREFIX=/opt/micromamba \
    PYTHONUNBUFFERED=1 HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    SAM3_PYTHON=/opt/sam3-env/bin/python \
    SAM3_CHECKPOINT=/models/sam3/sam3.pt \
    SAM3D_CONFIG=/models/sam3d/checkpoints/pipeline.yaml \
    SAM3D_NOTEBOOK=/opt/sam-3d-objects/notebook \
    CONDA_PREFIX=/opt/sam3d-env CUDA_HOME=/opt/sam3d-env \
    TORCH_CUDA_ARCH_LIST="8.0;8.6;8.9;9.0"
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 git ca-certificates build-essential libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pins.json requirements*.txt requirements-cpu.lock install-stacks.sh record-install.py ./
COPY locks/ ./locks/
# record = initial candidate; verify = rebuild using approved full constraints.
# Neither mode is a claim that a CUDA build or reconstruction has passed.
ARG LOCK_MODE=record
RUN LOCK_MODE="$LOCK_MODE" bash /app/install-stacks.sh
COPY *.py ./
COPY fixtures/ ./fixtures/
COPY SOURCES.md ./
ENV PATH=/opt/sam3d-env/bin:$PATH
# Models are owner-provided, read-only mounted files, never image layers.
# Startup refuses missing model manifests, failed pip checks or missing CUDA.
CMD ["python", "-u", "handler.py"]
