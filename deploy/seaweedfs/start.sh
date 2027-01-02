#!/bin/sh
# Starts a single-node SeaweedFS with its S3 gateway. The one S3 identity comes from the
# S3_ACCESS_KEY / S3_SECRET_KEY environment, which scripts/dev-secrets.sh generates.
set -eu
: "${S3_ACCESS_KEY:?missing}" "${S3_SECRET_KEY:?missing}"
cat > /tmp/s3.json <<JSON
{"identities":[{"name":"fieldwatch","credentials":[{"accessKey":"${S3_ACCESS_KEY}","secretKey":"${S3_SECRET_KEY}"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
JSON
exec weed server -dir=/data -ip.bind=0.0.0.0 -s3 -s3.port=9000 -s3.config=/tmp/s3.json
