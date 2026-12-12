#!/bin/sh
# Official Node.js security releases, with pinned SHA-256 checksums.
# The exact Docker release tags currently have no platform manifests.
set -eu

node_security_version=${1:?Pass the Node.js security release version}
case "$node_security_version" in
  24.24.0) ;;
  *) echo "Unsupported Node.js security release: $node_security_version" >&2; exit 1 ;;
esac

# Base images that already carry this exact release skip the download: installing it again
# only adds a second copy of Node to the image (about 80 MB).
if command -v node >/dev/null 2>&1 && [ "$(node --version)" = "v${node_security_version}" ]; then
  echo "Node.js ${node_security_version} is already installed."
  exit 0
fi

case "$(uname -m)" in
  x86_64) node_security_arch=x64 ;;
  aarch64|arm64) node_security_arch=arm64 ;;
  *) echo "Unsupported Node.js architecture: $(uname -m)" >&2; exit 1 ;;
esac

node_security_source=false
if [ -f /etc/alpine-release ]; then
  apk add --no-cache ca-certificates
  apk add --no-cache --virtual .node-security-download curl xz
  node_security_platform=linux-${node_security_arch}-musl
  # The official distribution provides a musl binary for x64. Build the same
  # verified release from source for Alpine arm64 rather than using glibc there.
  if [ "$node_security_arch" = arm64 ]; then
    node_security_source=true
    apk add --no-cache --virtual .node-security-compile g++ make python3 linux-headers
  fi
else
  apt-get update
  apt-get install -y --no-install-recommends ca-certificates curl xz-utils
  rm -rf /var/lib/apt/lists/*
  node_security_platform=linux-${node_security_arch}
fi

if [ "$node_security_source" = true ]; then
  node_security_archive=node-v${node_security_version}.tar.xz
  node_security_platform=source
else
  node_security_archive=node-v${node_security_version}-${node_security_platform}.tar.xz
fi

case "${node_security_version}:${node_security_platform}" in
  # From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt, whose signature was checked against the
  # Node.js release keys (github.com/nodejs/release-keys) before pinning.
  24.24.0:linux-x64) node_security_sha=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  24.24.0:linux-arm64) node_security_sha=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
  24.24.0:linux-x64-musl) node_security_sha=7b35d1d9da56face34504facaebbcdc8118cfcd691d20ae7cf23eeffac6fa595 ;;
  24.24.0:source) node_security_sha=8ee4652b61182ed3770d20d2d2e3ac9cdab571328ebd3f0289359ae2392fbbdd ;;
  *) echo "No checksum for this Node.js platform" >&2; exit 1 ;;
esac

node_security_tmp=$(mktemp -d /tmp/node-security.XXXXXX)
trap 'rm -rf "$node_security_tmp"' EXIT
curl --fail --show-error --silent --location --retry 3 \
  "https://nodejs.org/dist/v${node_security_version}/${node_security_archive}" \
  --output "$node_security_tmp/node.tar.xz"
echo "$node_security_sha  $node_security_tmp/node.tar.xz" | sha256sum -c -

if [ "$node_security_source" = true ]; then
  tar -xJf "$node_security_tmp/node.tar.xz" -C "$node_security_tmp"
  (cd "$node_security_tmp/node-v${node_security_version}" \
    && ./configure --prefix=/usr/local \
    && make -j2 \
    && make install)
  apk del .node-security-compile
else
  # Remove old bundled package-manager files before extracting the new release.
  rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack
  tar -xJf "$node_security_tmp/node.tar.xz" -C /usr/local --strip-components=1 --no-same-owner
fi

if [ -f /etc/alpine-release ]; then
  apk del .node-security-download
fi
test "$(node --version)" = "v${node_security_version}"
