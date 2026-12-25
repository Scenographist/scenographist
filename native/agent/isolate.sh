#!/bin/sh
# Runs one recipe with no network, no privileges, no view of the agent's own
# files and nothing writable but its attempt folder (#448). isolation.ts starts it
# as root of a fresh user, mount, network, IPC and process namespace: that
# "root" has no rights outside it. Any step that fails stops the recipe.
#
#   isolate.sh <attempt folder> <scratch root> <private folder>... -- <command>...
set -eu
work=$1 scratch=$2
shift 2
cd "$work"
mount --make-rprivate /
# A new process list, so the agent's environment cannot be read through /proc.
mount -t proc proc /proc
while [ "$1" != -- ]; do mount -t tmpfs -o mode=0 tmpfs "$1"; shift; done
shift
# Other attempts disappear; this one is put back at the same path.
mount -t tmpfs -o mode=0755 tmpfs "$scratch"
mkdir -p "$work"
mount --no-canonicalize --bind . "$work"
cd "$work"
# The namespace made below is the last one: the recipe cannot make its own.
echo 1 > /proc/sys/user/max_user_namespaces
while read -r _ at _ options _; do
  at=$(printf '%b' "$at")
  # /proc stays writable for the step below; its settings need privileges the recipe does not have.
  case $at in "$work"|/proc) continue;; esac
  flags=ro
  for flag in nosuid nodev noexec noatime nodiratime relatime; do
    case ",$options," in *",$flag,"*) flags=$flags,$flag;; esac
  done
  # A mount hidden under another cannot be reached by path, so it needs no change.
  mount -o "remount,bind,$flags" "$at" 2>/dev/null || [ ! -w "$at" ] || { echo "isolate: $at stays writable" >&2; exit 1; }
done < /proc/self/mounts
ulimit -c 0
# An ordinary user with no capabilities, and no way to gain any.
exec unshare --user --map-user=65534 --map-group=65534 --keep-caps -- setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all "$@"
