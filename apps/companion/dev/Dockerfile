# Builds the Companion for Windows from Linux and tries it with Wine.
FROM rust:1.100.1-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends \
      gcc-mingw-w64-x86-64 binutils-mingw-w64-x86-64 libc6-dev \
      wine wine64 xvfb xdotool x11-utils imagemagick xauth \
 && rm -rf /var/lib/apt/lists/*
RUN rustup target add x86_64-pc-windows-gnu && rustup component add clippy rustfmt
ENV CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=x86_64-w64-mingw32-gcc HOME=/tmp/h
WORKDIR /src
