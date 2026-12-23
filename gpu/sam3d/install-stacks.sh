#!/usr/bin/env bash
set -euo pipefail
cd /app
case "${LOCK_MODE:-record}" in
  verify) python3 record-install.py --check-locks ;;
  record) ;;
  *) echo 'LOCK_MODE must be record or verify'; exit 1 ;;
esac
fetch_source() {
  local source_repo="$1" source_pin="$2" source_dir="$3"
  git init -q "$source_dir"
  git -C "$source_dir" remote add origin "https://github.com/facebookresearch/$source_repo.git"
  git -C "$source_dir" config core.sparseCheckout true
  printf '/*\n!/notebook/images/\n!/assets/\n!/examples/\n' > "$source_dir/.git/info/sparse-checkout"
  GIT_LFS_SKIP_SMUDGE=1 git -C "$source_dir" fetch --filter=blob:none --depth=1 origin "$source_pin"
  GIT_LFS_SKIP_SMUDGE=1 git -C "$source_dir" checkout --detach FETCH_HEAD
  test "$(git -C "$source_dir" rev-parse HEAD)" = "$source_pin"
}
sam3d_pin="$(python3 -c 'import json; print(json.load(open("pins.json"))["sam3d"]["commit"])')"
sam3_pin="$(python3 -c 'import json; print(json.load(open("pins.json"))["sam3"]["commit"])')"
fetch_source sam-3d-objects "$sam3d_pin" /opt/sam-3d-objects
fetch_source sam3 "$sam3_pin" /opt/sam3
# SAM3's tokenizer is required; restore just this small asset (not all examples).
printf '/sam3/assets/\n' >> /opt/sam3/.git/info/sparse-checkout
git -C /opt/sam3 read-tree -mu HEAD
if [ "${LOCK_MODE:-record}" = verify ]; then
  # Explicit, hashed owner-approved conda artifacts; no new solver result.
  micromamba create -y -p /opt/sam3d-env -f /app/locks/sam3d.conda-explicit.txt
  micromamba create -y -p /opt/sam3-env -f /app/locks/sam3.conda-explicit.txt
else
  micromamba create -y -p /opt/sam3d-env -f /opt/sam-3d-objects/environments/default.yml
  micromamba create -y -p /opt/sam3-env -c conda-forge python=3.12.9 pip=25.1.1
fi
mkdir -p /app/build-records
for env_name in sam3d sam3; do
  env_python="/opt/${env_name}-env/bin/python"
  if [ "${LOCK_MODE:-record}" = verify ]; then
    test -s "/app/locks/${env_name}.constraints" || { echo "Missing approved $env_name constraints"; exit 1; }
    export PIP_CONSTRAINT="/app/locks/${env_name}.constraints"
  elif [ "${LOCK_MODE:-record}" != record ]; then
    echo 'LOCK_MODE must be record or verify'; exit 1
  fi
  "$env_python" -m pip install pip==25.1.1 setuptools==75.8.2 wheel==0.45.1 hatchling==1.27.0 hatch-requirements-txt==0.4.1
  if [ "$env_name" = sam3d ]; then
    "$env_python" -m pip install torch==2.5.1 torchvision==0.20.1 --index-url https://download.pytorch.org/whl/cu121
    export PIP_EXTRA_INDEX_URL='https://pypi.ngc.nvidia.com https://download.pytorch.org/whl/cu121'
    export PIP_FIND_LINKS='https://nvidia-kaolin.s3.us-east-2.amazonaws.com/torch-2.5.1_cu121.html'
    # Preserve upstream's install order: Torch, core, PyTorch3D, inference.
    cd /opt/sam-3d-objects
    "$env_python" -m pip install -e .
    "$env_python" -m pip install --no-build-isolation -e '.[p3d]'
    "$env_python" -m pip install --no-build-isolation -e '.[inference]'
    "$env_python" patching/hydra
    "$env_python" -m pip install -r /app/requirements.txt
    unset PIP_EXTRA_INDEX_URL PIP_FIND_LINKS
    # Upstream notebook imports require these, omitted from base requirements.
    "$env_python" -m pip install omegaconf==2.3.0
  else
    export CUDA_HOME=/usr/local/cuda CONDA_PREFIX=/opt/sam3-env
    "$env_python" -m pip install torch==2.10.0 torchvision==0.25.0 --index-url https://download.pytorch.org/whl/cu128
    "$env_python" -m pip install --require-hashes -r /app/requirements-cpu.lock
    "$env_python" -m pip install timm==1.0.22 ftfy==6.1.1 huggingface-hub==0.36.0 einops==0.8.1
    "$env_python" -m pip install -e /opt/sam3
  fi
  cd /app
  "$env_python" -m pip check
  "$env_python" record-install.py "$env_name" "${LOCK_MODE:-record}"
  unset PIP_CONSTRAINT
  cp "/opt/$(test "$env_name" = sam3d && echo sam-3d-objects || echo sam3)/LICENSE" "/app/build-records/LICENSE.${env_name}"
done
micromamba clean --all --yes
