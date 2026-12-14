#!/bin/sh
# Build only the pinned engine. The model files never enter the native build.
set -eu
cd "$(dirname "$0")/.."
rev=70ba462fabf7683f1da0252f8223a94396aca4f6
source_dir="$PWD/.native/$rev"
toolchain=1.99.1
export PATH="$HOME/.cargo/bin:$PATH"
command -v rustup >/dev/null || { echo 'Install rustup for the TinyASR native build (https://rustup.rs).' >&2; exit 1; }
if [ ! -f "$source_dir/.ready" ]; then
  git init -q "$source_dir"
  (
    cd "$source_dir"
    git remote remove origin 2>/dev/null || true
    git remote add origin https://github.com/dkaraush/tinyasr.git
    git config remote.origin.promisor true
    git config remote.origin.partialclonefilter blob:none
    git fetch -q --depth=1 --filter=blob:none origin "$rev"
    git checkout -q "$rev" -- Cargo.toml src include LICENSE
    touch .ready
  )
fi
if ! rustup run "$toolchain" rustc --version >/dev/null 2>&1; then
  rustup toolchain install "$toolchain" --profile minimal --no-self-update
fi

build_rust() {
  target=$1
  if ! rustup target list --installed --toolchain "$toolchain" | grep -Fxq "$target"; then
    rustup target add --toolchain "$toolchain" "$target"
  fi
  cargo "+$toolchain" build --manifest-path "$source_dir/Cargo.toml" --target-dir "$source_dir/target" \
    --release --offline --features c-api --target "$target"
  lib="$source_dir/target/$target/release/libtinyasr.a"
}
case "$1" in
  android)
    ndk=$2
    out=$3
    shift 3
    for abi do
      case "$abi" in
        arm64-v8a) target=aarch64-linux-android ;;
        armeabi-v7a) target=thumbv7neon-linux-androideabi ;;
        x86_64) target=x86_64-linux-android ;;
        x86) target=i686-linux-android ;;
        *) echo "Unsupported ABI $abi" >&2; exit 1 ;;
      esac
      build_rust "$target"
      # TinyASR uses NEON assembly on ARMv7. The NDK calls the same ABI armv7.
      if [ "$abi" = armeabi-v7a ]; then target=armv7-linux-androideabi; fi
      mkdir -p "$out/$abi"
      "$ndk"/toolchains/llvm/prebuilt/*/bin/clang --target="${target}24" -shared -O2 -fPIC \
        -I"$source_dir/include" -Iios ios/KittyEngine.c android/jni.c "$lib" \
        -Wl,-z,max-page-size=16384,--exclude-libs,ALL,--gc-sections,--no-undefined -s -lz -llog -ldl -lm -o "$out/$abi/libkittyasr.so"
    done ;;
  ios)
    framework="$PWD/ios/TinyASR.xcframework"
    if [ -f "$framework/revision" ] && [ "$(cat "$framework/revision")" = "$rev" ]; then exit 0; fi
    build_rust aarch64-apple-ios
    device=$lib
    build_rust aarch64-apple-ios-sim
    arm_sim=$lib
    build_rust x86_64-apple-ios
    mkdir -p "$source_dir/simulator"
    lipo -create "$arm_sim" "$lib" -output "$source_dir/simulator/libtinyasr.a"
    if [ -d "$framework" ]; then mv "$framework" "$source_dir/old-$$"; fi
    xcodebuild -create-xcframework -library "$device" -headers "$source_dir/include" \
      -library "$source_dir/simulator/libtinyasr.a" -headers "$source_dir/include" -output "$framework"
    echo "$rev" > "$framework/revision" ;;
  *) exit 2 ;;
esac
