# SAM 3D Objects worker for Scenographist image to layout (#31).
# Built and deployed by the owner; nothing in CI builds or runs it.
#
#   docker build \
#     --build-arg SAM3D_COMMIT=<sha> --build-arg SAM3_COMMIT=<sha> \
#     --secret id=hf_token,env=HF_TOKEN \
#     -t scenographist-sam3d gpu/sam3d
#
# The Hugging Face token is a build secret: it is used to download the gated
# checkpoints and is not stored in any image layer. Needs a GPU with at least
# 32 GB of memory at run time (docs/image-layout.md).
FROM nvidia/cuda:12.1.1-cudnn8-devel-ubuntu22.04

ARG SAM3D_COMMIT
ARG SAM3_COMMIT
RUN test -n "$SAM3D_COMMIT" && test -n "$SAM3_COMMIT" || (echo "Pin SAM3D_COMMIT and SAM3_COMMIT" && exit 1)

ENV DEBIAN_FRONTEND=noninteractive PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3.11 python3.11-venv python3.11-dev git git-lfs libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
RUN python3.11 -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
RUN pip install --no-cache-dir torch==2.5.1 torchvision==0.20.1 --index-url https://download.pytorch.org/whl/cu121

# SAM 3D Objects (SAM License) and SAM 3 (SAM License), at pinned commits.
RUN git clone https://github.com/facebookresearch/sam-3d-objects /opt/sam-3d-objects \
    && cd /opt/sam-3d-objects && git checkout "$SAM3D_COMMIT" && pip install --no-cache-dir -e '.[inference]'
RUN git clone https://github.com/facebookresearch/sam3 /opt/sam3 \
    && cd /opt/sam3 && git checkout "$SAM3_COMMIT" && pip install --no-cache-dir -e .

RUN --mount=type=secret,id=hf_token \
    pip install --no-cache-dir "huggingface_hub[cli]" \
    && HF_TOKEN="$(cat /run/secrets/hf_token)" huggingface-cli download facebook/sam-3d-objects \
         --local-dir /opt/sam-3d-objects/checkpoints/hf \
    && HF_TOKEN="$(cat /run/secrets/hf_token)" huggingface-cli download facebook/sam3 \
         --local-dir /opt/hf/sam3
ENV HF_HOME=/opt/hf HF_HUB_OFFLINE=1

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY pose.py handler.py ./
# Both licences ship with the image, as the SAM License asks of redistribution.
RUN cp /opt/sam-3d-objects/LICENSE /app/LICENSE.sam-3d-objects && cp /opt/sam3/LICENSE /app/LICENSE.sam3
CMD ["python", "-u", "handler.py"]
