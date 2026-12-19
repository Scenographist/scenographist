#!/usr/bin/env bash
# Synthetic fixture: a shell script a workflow runs, which runs one more test file.
set -euo pipefail
node --test tools/shell/from-shell.test.mjs
