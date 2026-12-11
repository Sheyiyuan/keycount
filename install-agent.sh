#!/bin/bash
# Build and install keycount-agent into ~/.local/bin and enable its user systemd service.
# Any extra arguments are forwarded to `keycount-agent init` when ~/.config/keycount/agent.toml
# does not exist yet (e.g. `./install-agent.sh --name "公司 98" --layout 98 --server https://... --token ...`).
set -euo pipefail

root=$(cd "$(dirname "$0")" && pwd)
bin_dir="${HOME}/.local/bin"
unit_dir="${HOME}/.config/systemd/user"
cfg_path="${XDG_CONFIG_HOME:-$HOME/.config}/keycount/agent.toml"

cargo build --release -p keycount-agent --manifest-path "$root/Cargo.toml"

mkdir -p "$bin_dir" "$unit_dir"
install -m 0755 "$root/target/release/keycount-agent" "$bin_dir/keycount-agent"

if [[ ! -f "$cfg_path" ]]; then
  "$bin_dir/keycount-agent" init "$@"
elif [[ $# -gt 0 ]]; then
  "$bin_dir/keycount-agent" config "$@"
fi

sed "s|/usr/local/bin/keycount-agent|${bin_dir}/keycount-agent|g" \
  "$root/crates/keycount-agent/keycount-agent.service" >"$unit_dir/keycount-agent.service"

systemctl --user daemon-reload
systemctl --user enable --now keycount-agent.service
systemctl --user restart keycount-agent.service

echo "keycount-agent installed to $bin_dir/keycount-agent (user service active)"
