# Builder image for libsignal's JNI native.
#
# Mirrors upstream's `java/Dockerfile` minus the Android SDK — we only want the
# desktop cdylib, and the SDK is ~2GB of setup for targets we do not build.
#
# Deps are unremarkable and all come from upstream's own list:
#   clang / libclang-dev  boring-sys's bindgen
#   cmake                 BoringSSL
#   protoc                pinned at the version upstream pins
#
# Base is jammy to match upstream. Nothing here is celilo-specific; if this
# stops working, diff it against libsignal's java/Dockerfile.

FROM ubuntu:22.04

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git unzip make cmake clang libclang-dev \
      build-essential python3 pkg-config \
    && rm -rf /var/lib/apt/lists/*

# The Rust toolchain is pinned by libsignal itself (./rust-toolchain in their
# tree), so it is installed at build time by build.sh rather than baked here —
# it changes with the libsignal version we target.
ENV PATH="/root/.cargo/bin:/opt/proto/bin:${PATH}"
ENV RUSTUP_HOME=/root/.rustup
ENV CARGO_HOME=/root/.cargo

ARG PROTOC_VERSION=29.3
RUN curl -fsSL -o /tmp/protoc.zip \
      "https://github.com/protocolbuffers/protobuf/releases/download/v${PROTOC_VERSION}/protoc-${PROTOC_VERSION}-linux-aarch_64.zip" \
    && unzip -q /tmp/protoc.zip -d /opt/proto && rm /tmp/protoc.zip

# libsignal has a git dependency declared over ssh; without a key that fails.
RUN git config --global url."https://github".insteadOf ssh://git@github

COPY build.sh /usr/local/bin/build-libsignal
RUN chmod +x /usr/local/bin/build-libsignal

WORKDIR /work
ENTRYPOINT ["/usr/local/bin/build-libsignal"]
