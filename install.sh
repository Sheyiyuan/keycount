#!/bin/bash
# Install the system unit for one account. SupplementaryGroups=input is
# applied to the service only; the account is not added to the input group.
set -euo pipefail

root=$(cd "$(dirname "$0")" && pwd)

usage() {
  echo "usage: install.sh [user]" >&2
}

check_user() {
  local user=$1
  if [[ ! $user =~ ^[a-zA-Z0-9._-]+$ ]]; then
    echo "refusing unusual username: $user" >&2
    exit 1
  fi
  if [[ $user == root ]]; then
    echo "pass the account that should own the counter" >&2
    exit 1
  fi
  if ! getent passwd "$user" >/dev/null; then
    echo "user $user does not exist" >&2
    exit 1
  fi
}

check_input_devices() {
  if ! getent group input >/dev/null; then
    echo "group input does not exist" >&2
    exit 1
  fi

  local found=0 readable=0
  local dev grp mode group_bits
  shopt -s nullglob
  for dev in /dev/input/event*; do
    found=1
    grp=$(stat -c '%G' "$dev")
    mode=$(stat -c '%a' "$dev")
    group_bits=$(((8#$mode >> 3) & 7))
    if [[ $grp == input && $((group_bits & 4)) -ne 0 ]]; then
      readable=1
    fi
  done

  if [[ $found -eq 0 ]]; then
    echo "no /dev/input/event* devices" >&2
    exit 1
  fi
  if [[ $readable -eq 0 ]]; then
    echo "no event device is group-readable by input" >&2
    exit 1
  fi
}

if [[ $# -gt 1 ]]; then
  usage
  exit 1
fi

if [[ $(id -u) -ne 0 ]]; then
  user=${1:-$(id -un)}
  check_user "$user"
  check_input_devices
  cargo build --release -p keycount --manifest-path "$root/Cargo.toml"
  exec sudo -- "$root/install.sh" "$user"
fi

user=${1:-${SUDO_USER:-}}
if [[ -z $user ]]; then
  usage
  exit 1
fi
check_user "$user"
check_input_devices

if [[ ! -x $root/target/release/keycount ]]; then
  echo "missing $root/target/release/keycount; run install.sh as $user" >&2
  exit 1
fi

group=$(id -gn "$user")
install -m 0755 "$root/target/release/keycount" /usr/local/bin/keycount
sed -e "s/@USER@/${user}/g" -e "s/@GROUP@/${group}/g" \
  "$root/keycount.service.in" >/etc/systemd/system/keycount.service

systemctl daemon-reload
systemctl enable keycount.service
systemctl restart keycount.service

pid=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  pid=$(systemctl show -p MainPID --value keycount.service)
  if [[ -n $pid && $pid != 0 ]] && journalctl _PID="$pid" --no-pager | grep -q 'keyboard /dev/input/'; then
    break
  fi
  pid=""
  sleep 0.2
done

if [[ -z $pid ]]; then
  echo "keycount did not open a keyboard" >&2
  journalctl -u keycount.service -n 20 --no-pager >&2
  exit 1
fi

echo "keycount installed for $user ($group), socket /run/keycount/keycount.sock"
