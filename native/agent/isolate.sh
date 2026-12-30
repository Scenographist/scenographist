#!/bin/sh
# Runs one recipe with no network, no privileges and a file system that holds
# only what it needs: the system programs, this install and its attempt folder
# (#448). Everything else on the host, files and socket files alike, is absent
# instead of forbidden, so it does not matter which user runs the agent.
# isolation.ts starts it as root of a fresh user, mount, network, IPC and process
# namespace: that "root" has no rights outside it. Any step that fails stops the recipe.
#
# With a byte limit, the attempt folder is a file system of that size in memory, its
# inputs are read-only, and only the named outputs are copied out, each within its own limit.
#
#   isolate.sh <attempt folder> <scratch root> <bytes or -> <name:bytes ...> <readable folder>... -- <private folder>... -- <command>...
set -eu
work=$1 new=$2 limit=$3 outputs=$4
shift 4
cd "$work"
# Where outputs go. The recipe is started without it.
[ "$limit" = - ] || exec 9<./out
mount --make-rprivate /
# The new root covers the scratch root, so other attempts disappear with it.
mount -t tmpfs -o mode=0755 tmpfs "$new"
show() { mkdir -p "$new$1"; mount --rbind "$1" "$new$1"; }
show /usr
for link in /bin /sbin /lib /lib32 /lib64; do
  if [ -L "$link" ]; then ln -s "$(readlink "$link")" "$new$link"; elif [ -d "$link" ]; then show "$link"; fi
done
while [ "$1" != -- ]; do show "$1"; shift; done
shift
# In case one of them lies inside a readable folder.
while [ "$1" != -- ]; do [ ! -d "$new$1" ] || mount -t tmpfs -o mode=0 tmpfs "$new$1"; shift; done
shift
mkdir -p "$new/dev" "$new/etc" "$new/proc" "$new/.old" "$new$work"
for device in null zero random urandom; do : > "$new/dev/$device"; mount --bind "/dev/$device" "$new/dev/$device"; done
[ ! -f /etc/ld.so.cache ] || cp /etc/ld.so.cache "$new/etc/"
if [ "$limit" = - ]; then mount --no-canonicalize --bind . "$new$work"; else
  mount -t tmpfs -o "size=$limit,nr_inodes=16384,mode=0700" tmpfs "$new$work"
  mkdir "$new$work/in" "$new$work/out"
  : > "$new$work/job.json"
  mount --no-canonicalize --bind ./in "$new$work/in"
  mount --no-canonicalize --bind ./job.json "$new$work/job.json"
fi
# A new process list, so the agent's environment cannot be read through /proc.
mount -t proc proc "$new/proc"
cd "$new"
# Ubuntu 26.04 keeps this program in /usr/bin, in the package util-linux-extra.
PATH=/usr/sbin:/sbin:/usr/bin:/bin pivot_root . .old
cd /
umount -l /.old
rmdir /.old
cd "$work"
# The namespace made below is the last one: the recipe cannot make its own.
echo 1 > /proc/sys/user/max_user_namespaces
while read -r _ at _ options _; do
  at=$(printf '%b' "$at")
  # /proc stays writable for the last step below, which writes only about its own process. The rest of it follows.
  case $at in "$work"|/proc|/dev/*) continue;; esac
  flags=ro
  for flag in nosuid nodev noexec noatime nodiratime relatime; do
    case ",$options," in *",$flag,"*) flags=$flags,$flag;; esac
  done
  # A mount hidden under another cannot be reached by path, so it needs no change.
  mount -o "remount,bind,$flags" "$at" 2>/dev/null || [ ! -w "$at" ] || { echo "isolate: $at stays writable" >&2; exit 1; }
done < /proc/self/mounts
# The kernel checks who owns a setting, not which rights a process has left. If root runs the
# agent, the recipe is still root there, and could change settings of the whole machine.
settings=$(find /proc -mindepth 1 -maxdepth 1 ! -name '[0-9]*' ! -type l \( -type d -o -perm /222 \))
for at in $settings; do
  { mount --bind "$at" "$at" && mount -o remount,bind,ro,nosuid,nodev,noexec "$at"; } || { echo "isolate: $at stays writable" >&2; exit 1; }
done
ulimit -c 0
# An ordinary user with no capabilities, and no way to gain any.
set -- unshare --user --map-user=65534 --map-group=65534 --keep-caps -- setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all "$@"
[ "$limit" != - ] || exec "$@"
code=0
"$@" 9<&- || code=$?
# This shell is process 1 here: everything the recipe started ends now.
kill -9 -1 2>/dev/null || :
if [ "$code" != 0 ]; then
  # shellcheck disable=SC2046
  set -- $(stat -f -c '%a %d' "$work")
  # Limits.ts reads these two codes: 75 the disk is full, 76 an output is too large.
  if [ "$1" -lt 4 ] || [ "$2" -lt 4 ]; then exit 75; fi
  exit "$code"
fi
for output in $outputs; do
  file=$work/out/${output%%:*}
  if [ -L "$file" ] || [ ! -f "$file" ]; then continue; fi
  [ "$(stat -c %s "$file")" -le "${output#*:}" ] || exit 76
  cp "$file" "/proc/self/fd/9/${output%%:*}"
done
