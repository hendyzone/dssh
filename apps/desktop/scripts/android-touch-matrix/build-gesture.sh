#!/usr/bin/env bash
set -euo pipefail

sdk=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
: "${sdk:?Set ANDROID_SDK_ROOT or ANDROID_HOME}"
: "${DSSH_MATRIX_ANDROID_PLATFORM:?Set DSSH_MATRIX_ANDROID_PLATFORM, e.g. android-35}"
: "${DSSH_MATRIX_BUILD_TOOLS:?Set DSSH_MATRIX_BUILD_TOOLS, e.g. 35.0.0}"
script_dir=$(dirname -- "${BASH_SOURCE[0]}")
out=$1
mkdir -p "$out"
jar="$sdk/platforms/$DSSH_MATRIX_ANDROID_PLATFORM/android.jar"
javac --release 8 -classpath "$jar" -d "$out" "$script_dir/Gesture.java"
"$sdk/build-tools/$DSSH_MATRIX_BUILD_TOOLS/d8" --lib "$jar" --output "$out/gesture.zip" "$out/Gesture.class"
