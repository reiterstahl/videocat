#!/bin/sh
# cargo in a container, with limits and its own cache. The image is dev/Dockerfile.
cd "$(dirname "$0")/.." && mkdir -p target/cargo
exec nice docker run --rm --cpus 4 --memory 6g -u "$(id -u):$(id -g)" \
  -v "$PWD/..:/apps" -w /apps/companion -e CARGO_HOME=/apps/companion/target/cargo ${CARGO_IMAGE:-videocat-rust} cargo "$@"
