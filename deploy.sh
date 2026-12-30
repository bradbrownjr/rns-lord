#!/bin/bash
# Build on the Docker host and install the isolated BBS test service.
# The rns-apps code, including pages/lord.mu, must be deployed separately.
set -euo pipefail
HOST="${RNS_LORD_HOST:?set RNS_LORD_HOST to the Docker SSH target}"
cd "$(dirname "$0")"
if [[ ! -f vendor/lord-ts/package-lock.json ]]; then
    echo 'Initialize the LORD.ts submodule before deploying.' >&2
    exit 1
fi
# Build context contains no runtime data, private identities, or node_modules.
# Unpack into an empty directory so files deleted here do not linger there.
tar --exclude=.git --exclude=node_modules --exclude=__pycache__ \
    -cf - Dockerfile .dockerignore src pages vendor/lord-ts | \
    ssh "$HOST" 'set -e; base=/mnt/user/appdata/rns-lord; rm -rf "$base/build.new"; mkdir -p "$base/build.new"; tar -xf - -C "$base/build.new"; rm -rf "$base/build"; mv "$base/build.new" "$base/build"'
ssh "$HOST" 'bash -s' <<'REMOTE'
set -euo pipefail
app_data=/mnt/user/appdata/rns-apps/data/apps
game_dir="$app_data/rns-lord"
page_dir="$app_data/rns-lord-page"
docker build -t rns-lord:test /mnt/user/appdata/rns-lord/build
install -d -m 700 -o 65534 -g 65534 "$game_dir"
install -d -m 755 -o 0 -g 0 "$page_dir"
tmp_id=$(docker create --entrypoint /bin/true rns-lord:test)
trap 'docker rm -f "$tmp_id" >/dev/null 2>&1 || true' EXIT
docker cp "$tmp_id:/opt/rns-lord/pages/lord.mu" "$page_dir/lord.mu.new"
chown 0:0 "$page_dir/lord.mu.new"
chmod 644 "$page_dir/lord.mu.new"
# Stop the running service gracefully (SIGTERM lets it mark players offline
# and remove its socket) and keep it until the new one answers.
had_previous=0
if docker inspect rns-lord >/dev/null 2>&1; then
    docker rm -f rns-lord-previous >/dev/null 2>&1 || true
    docker stop -t 20 rns-lord >/dev/null
    docker rename rns-lord rns-lord-previous
    docker update --restart no rns-lord-previous >/dev/null
    had_previous=1
fi
ready() {
    docker exec rns-apps python3 -c 'import socket; s=socket.socket(socket.AF_UNIX); s.settimeout(2); s.connect("/data/apps/rns-lord/bridge.sock"); s.sendall(b"{}\n"); assert b"Invalid request" in s.recv(1024)' 2>/dev/null
}
started=0
if docker run -d --name rns-lord --restart unless-stopped --init \
    --network none --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m \
    --cap-drop ALL --security-opt no-new-privileges:true \
    --memory 1g --pids-limit 128 --user 65534:65534 \
    -v "$game_dir:/data:rw" rns-lord:test >/dev/null; then
    started=1
    for attempt in $(seq 1 30); do
        if ready; then
            mv -f "$page_dir/lord.mu.new" "$page_dir/lord.mu"
            if [[ $had_previous == 1 ]]; then docker rm rns-lord-previous >/dev/null; fi
            echo 'LoRD test service is running.'
            exit 0
        fi
        sleep 1
    done
fi
echo 'LoRD did not become ready. Last log lines:' >&2
if [[ $started == 1 ]]; then
    docker logs --tail 40 rns-lord >&2 || true
    docker stop -t 20 rns-lord >/dev/null 2>&1 || true
fi
docker rm -f rns-lord >/dev/null 2>&1 || true
rm -f "$page_dir/lord.mu.new"
if [[ $had_previous == 1 ]]; then
    docker rename rns-lord-previous rns-lord
    docker update --restart unless-stopped rns-lord >/dev/null
    docker start rns-lord >/dev/null
    echo 'Restored the previous LoRD container.' >&2
fi
exit 1
REMOTE
