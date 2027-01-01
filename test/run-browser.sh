#!/bin/sh
# Run the browser tests against a throwaway stack:
#   test/run-browser.sh                 # all of them
#   test/run-browser.sh test/history.mjs test/brews.mjs
# Needs docker. Starts bl-api (dev identity on, data in tmpfs) and bl-web on
# a private network, runs each test in a Playwright container, then cleans up.
set -e
cd "$(dirname "$0")/.."
PW=mcr.microsoft.com/playwright:v1.50.1-noble
NET=bltest-$$
TESTS="$*"
[ -n "$TESTS" ] || TESTS=$(grep -l "from './lib/stack.mjs'\|from 'playwright'" test/*.mjs | tr '\n' ' ')
cleanup() { docker rm -f bl-api-$$ bl-web-$$ >/dev/null 2>&1; docker network rm $NET >/dev/null 2>&1; }
trap cleanup EXIT
docker build -q -t bl-api-test server >/dev/null
docker network create $NET >/dev/null
docker run -d --name bl-api-$$ --network $NET --network-alias bl-api --tmpfs /data:uid=1000,gid=1000 -e BREWLOG_DEV_IDENTITY=1 -e ADMIN_EMAIL=admin.admin@example.com bl-api-test >/dev/null
docker run -d --name bl-web-$$ --network $NET --network-alias bl-web -v "$PWD":/usr/share/nginx/html:ro -v "$PWD/test/nginx.conf":/etc/nginx/conf.d/default.conf:ro nginx:alpine >/dev/null
# the Node playwright package, installed once into a cache volume
docker volume create bl-pw-node >/dev/null
docker run --rm -v bl-pw-node:/n -w /n $PW sh -c '[ -d node_modules/playwright ] || (npm init -y >/dev/null && npm i -s playwright@1.50.1 >/dev/null 2>&1)'
sleep 4
failed=0
for t in $TESTS; do
  echo "=== $t"
  docker run --rm --network $NET -v "$PWD":/w -v bl-pw-node:/n -w /w $PW \
    node --import ./test/lib/pw-resolve.mjs "$t" || failed=$((failed + 1))
done
echo
[ $failed -eq 0 ] && echo "browser tests: all passed" || echo "browser tests: $failed file(s) failed"
exit $failed
