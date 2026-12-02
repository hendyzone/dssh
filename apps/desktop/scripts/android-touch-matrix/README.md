# Android terminal touch matrix

Run the matrix on a disposable Android emulator with a debug APK built for its
ABI. It replaces the installed dssh build, clears dssh app data, and sets the
emulator to 540×960 at 160 dpi. Use a dedicated SSH test account and
emulator. If the emulator is shared, hold the host's emulator lock for the
entire run.

## Setup

- Use Bash 4.3 or newer, Python 3, Node.js 22 or newer, and the Android SDK tools. Select
  an AVD with `emulator -avd "$AVD_NAME"` and set `ANDROID_SERIAL` when more
  than one emulator is connected.
- Enable an Android soft keyboard, unlock the screen, and hold the emulator
  in portrait orientation. The APK must expose
  the WebView DevTools socket. The script uses it to read DOM state, locate
  controls and observe events. All gestures and key presses use Android input.
- Set `DSSH_MATRIX_SSH_HOST` and `DSSH_MATRIX_SSH_PORT` to the fixture address
  as seen by Android. Set `DSSH_MATRIX_SSH_USER` to the test account and
  `DSSH_MATRIX_SSH_PASSWORD_FILE` to a file containing its password. Use
  letters, digits or `._:@-` in these text fields so ADB can type them.
- Set `DSSH_MATRIX_FIXTURE` to an executable wrapper for the same test account
  and tmux server. Handle two invocations:
  - `wrapper tmux <args...>` runs `tmux "$@"` with the supplied arguments
    after consuming the `tmux` verb. Preserve the arguments, including the
    single shell command used to seed the temporary session. The wrapper can
    run locally, in the fixture container or on a remote host.
  - `wrapper seed-history` writes at least 500 lines to the active plain SSH
    fixture PTY. This provides real scrollback for the button and inertia
    cases. Use a test account with just this connection to identify its PTY.
- For the native `MotionEvent` helper, set `ANDROID_SDK_ROOT` (or
  `ANDROID_HOME`), `DSSH_MATRIX_ANDROID_PLATFORM` (e.g. `android-35`) and
  `DSSH_MATRIX_BUILD_TOOLS` (e.g. `35.0.0`). The script builds `Gesture.java`
  with `javac` and D8. You can instead set `DSSH_MATRIX_GESTURE_DEX` to a
  previously built `gesture.zip` from `build-gesture.sh`.

Optional configuration:

| Variable | Use |
| --- | --- |
| `DSSH_MATRIX_ADB` | Path to an ADB executable or wrapper. Defaults to `adb`. A wrapper must preserve argument boundaries and forward stdin for streamed installs and pushes. |
| `DSSH_MATRIX_REVERSE_PORT` | Port of the SSH fixture on the ADB server. With this option the script forwards the device-side SSH port via `adb reverse`. |
| `DSSH_MATRIX_CDP_PORT` | Local TCP port for `adb forward`. Defaults to 9222. |
| `DSSH_MATRIX_CDP_ENDPOINT` | Host and port reachable from Node.js for the forwarded WebView DevTools socket. Defaults to localhost and the forwarding port. Override when ADB runs in a container and the forwarding port is proxied. |
| `DSSH_MATRIX_SCREEN_TOP` | Screen offset of the WebView in pixels. Defaults to 24 for the emulator status bar at 160 dpi. |
| `DSSH_MATRIX_SESSION` | Name for the temporary tmux session. Defaults to a process-specific name. |
| `DSSH_MATRIX_MODE` | `candidate` (default) expects the keyboard to stay hidden after Back. `baseline` checks for the known keyboard reappearance in v1.2.41. |

## Run

```bash
bash apps/desktop/scripts/android-touch-matrix/run.sh "$APK" "$EVIDENCE_DIR"
```

The evidence directory must be new. It receives before/after screenshots,
Android IME and DOM focus state in `matrix.log`, per-case event traces,
Android logcat, and `assertions.log`. The command exits nonzero if a case
fails. Retain the output privately because screenshots can show fixture data.

The matrix exercises vertical and diagonal swipes with tmux mouse reporting
enabled and disabled, swipes after Back dismisses the keyboard, a swipe while
the keyboard is visible, long-press drags, starts at terminal edges and
controls, a pinch followed by a swipe, and consecutive swipes during inertia.
Terminal taps and a keybar button verify that the keyboard can still open.
