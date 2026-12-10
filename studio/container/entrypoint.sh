#!/bin/sh
# The runner's entrypoint (server/isolation.ts starts it with docker run). As root only long enough to close the local
# network inside this container's own network namespace, then the job's command runs as REEL_RUNNER_UID, with no
# capabilities left and no way to get them back (no-new-privs), so it can't open the network again.
set -eu

uid=${REEL_RUNNER_UID:-1000}
gid=${REEL_RUNNER_GID:-1000}
if [ "$uid" = 0 ] || [ "$gid" = 0 ]; then
  echo "reel-runner: un trabajo nunca corre como root" >&2
  exit 70
fi

# Out to the internet only (images, npm, fonts): loopback (Docker's DNS is 127.0.0.11), and nothing private, link-local
# (cloud metadata), shared (CGNAT), multicast or reserved, nor this computer's addresses (REEL_RUNNER_BLOCK). Besides
# that, on the central motor, its job's gate (server/gate.ts: Claude, ElevenLabs and the motor's API, with the job's
# token): the address docker wrote for reel-gate in /etc/hosts and REEL_RUNNER_GATE_PORT, that one port alone. If a
# rule can't be set, the job doesn't run.
iptables -w -P OUTPUT ACCEPT
iptables -w -A OUTPUT -o lo -j ACCEPT
if [ -n "${REEL_RUNNER_GATE_PORT:-}" ]; then
  gate=$(getent ahostsv4 reel-gate | head -n 1 | cut -d ' ' -f 1)
  if [ -z "$gate" ]; then
    echo "reel-runner: no encuentro la puerta del trabajo (reel-gate)" >&2
    exit 70
  fi
  iptables -w -A OUTPUT -d "$gate" -p tcp --dport "$REEL_RUNNER_GATE_PORT" -j ACCEPT
fi
for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 \
  192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 ${REEL_RUNNER_BLOCK:-}; do
  iptables -w -A OUTPUT -d "$net" -j REJECT
done
# IPv6 is off (--sysctl); closed too, in case it isn't.
if ip6tables -w -L OUTPUT >/dev/null 2>&1; then
  ip6tables -w -A OUTPUT -o lo -j ACCEPT
  ip6tables -w -P OUTPUT DROP
fi

# The image's Python as the workspace's .venv (the one here is the motor's, for another system, and isn't mounted).
root=${REEL_STUDIO_ROOT:-}
if [ -n "$root" ] && [ -d "$root" ] && [ ! -e "$root/.venv" ]; then ln -s /opt/venv "$root/.venv"; fi

unset REEL_RUNNER_UID REEL_RUNNER_GID REEL_RUNNER_BLOCK REEL_RUNNER_GATE_PORT
export HOME=/tmp/home
exec setpriv --reuid="$uid" --regid="$gid" --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs \
  -- sh -c 'mkdir -p "$HOME" && exec "$@"' reel-runner "$@"
