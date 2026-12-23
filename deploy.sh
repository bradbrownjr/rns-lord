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
tar --exclude=.git --exclude=node_modules --exclude=__pycache__ \
    -cf - Dockerfile .dockerignore igm src pages vendor/lord-ts | \
    ssh "$HOST" 'mkdir -p /mnt/user/appdata/rns-lord/build && tar -xf - -C /mnt/user/appdata/rns-lord/build'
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
if docker inspect rns-lord >/dev/null 2>&1; then
    docker rm -f rns-lord >/dev/null
fi
docker run -d --name rns-lord --restart unless-stopped --init \
    --network none --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m \
    --cap-drop ALL --security-opt no-new-privileges:true \
    --memory 1g --pids-limit 128 --user 65534:65534 \
    -v "$game_dir:/data:rw" rns-lord:test >/dev/null
for attempt in $(seq 1 30); do
    if docker exec rns-apps python3 -c 'import socket; s=socket.socket(socket.AF_UNIX); s.settimeout(2); s.connect("/data/apps/rns-lord/bridge.sock"); s.sendall(b"{}\n"); assert b"Invalid request" in s.recv(1024)' 2>/dev/null; then
        mv -f "$page_dir/lord.mu.new" "$page_dir/lord.mu"
        echo 'LoRD test service is running.'
        exit 0
    fi
    sleep 1
done
echo 'LoRD did not become ready; inspect docker logs rns-lord.' >&2
exit 1
REMOTE
