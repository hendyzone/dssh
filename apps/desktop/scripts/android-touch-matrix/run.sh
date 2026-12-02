#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
    echo "Usage: $0 <debug APK> <new evidence directory>" >&2
    exit 2
fi

script_dir=$(dirname -- "${BASH_SOURCE[0]}")
app=dev.dssh.app
apk=$1
evidence=$2
adb_command=${DSSH_MATRIX_ADB:-adb}
cdp_port=${DSSH_MATRIX_CDP_PORT:-9222}
screen_top=${DSSH_MATRIX_SCREEN_TOP:-24}
session=${DSSH_MATRIX_SESSION:-dssh-touch-matrix-$$}
mode=${DSSH_MATRIX_MODE:-candidate}
: "${DSSH_MATRIX_SSH_HOST:?Set the SSH host as seen from Android}"
: "${DSSH_MATRIX_SSH_PORT:?Set the SSH port as seen from Android}"
: "${DSSH_MATRIX_SSH_USER:?Set the fixture SSH username}"
: "${DSSH_MATRIX_SSH_PASSWORD_FILE:?Set the fixture password file}"
: "${DSSH_MATRIX_FIXTURE:?Set the executable fixture wrapper}"

if [[ ! -r "$apk" || ! "$session" =~ ^[A-Za-z0-9_-]+$ || ! "$screen_top" =~ ^[0-9]+$ ||
      ! "$cdp_port" =~ ^[0-9]+$ || ! "$DSSH_MATRIX_SSH_PORT" =~ ^[0-9]+$ ||
      ( "$mode" != candidate && "$mode" != baseline ) ]]; then
    echo "Invalid APK, session name, numeric configuration or mode" >&2
    exit 2
fi
password=$(<"$DSSH_MATRIX_SSH_PASSWORD_FILE")
for value in "$DSSH_MATRIX_SSH_HOST" "$DSSH_MATRIX_SSH_USER" "$password"; do
    if [[ ! "$value" =~ ^[A-Za-z0-9._:@-]+$ ]]; then
        echo "Use a fixture host, user and password containing only letters, digits, . _ : @ or -" >&2
        exit 2
    fi
done

mkdir -- "$evidence"
export DSSH_MATRIX_CDP_ENDPOINT=${DSSH_MATRIX_CDP_ENDPOINT:-localhost:$cdp_port}
adb() { "$adb_command" "$@"; }
cdp() { node "$script_dir/cdp.mjs" "$1"; }
ssh_fixture() { "$DSSH_MATRIX_FIXTURE" tmux "$@"; }
seed_history() { "$DSSH_MATRIX_FIXTURE" seed-history; }

session_created=false
gesture_uploaded=false
reverse_started=false
forward_started=false
cleanup() {
    adb logcat -d -t 3000 > "$evidence/android.logcat" || true
    if "$session_created"; then ssh_fixture kill-session -t "$session" || true; fi
    if "$gesture_uploaded"; then adb shell 'rm -f "$ANDROID_DATA/local/tmp/dssh-touch-matrix.zip"' || true; fi
    if "$forward_started"; then adb forward --remove "tcp:$cdp_port" || true; fi
    if "$reverse_started"; then adb reverse --remove "tcp:$DSSH_MATRIX_SSH_PORT" || true; fi
}
trap cleanup EXIT

wait_js() {
    for n in {1..30}; do
        if [[ "$(cdp "$1" 2>/dev/null || true)" == true ]]; then return; fi
        sleep .5
    done
    echo "Timed out: $1" >&2
    cdp 'document.body.innerText' >&2
    return 1
}
tap_expr() {
    local x y
    read -r x y < <(cdp "(() => {const r=($1).getBoundingClientRect(); return Math.round(r.x+r.width/2)+' '+Math.round(r.y+r.height/2+$screen_top);})()")
    adb shell input tap "$x" "$y"
}
type_expr() {
    tap_expr "$1"
    adb shell input keyevent KEYCODE_MOVE_END
    local length
    length=$(cdp "($1).value.length")
    for ((n=0; n<length; n++)); do adb shell input keyevent KEYCODE_DEL; done
    adb shell "input text '$2'"
}
ime() { adb shell dumpsys input_method | awk '/mInputShown=/ && !seen++ {print}' | tr -d '\r'; }
await_ime() {
    for n in {1..14}; do
        [[ "$(ime)" == *"mInputShown=$1"* ]] && return
        sleep .3
    done
    return 1
}
snap() { adb exec-out screencap -p > "$evidence/$1.png"; }
state() {
    local input_state active
    input_state=$(ime)
    active=$(cdp '(()=>{let e=document.activeElement;return [e.tagName,e.id,e.className,e.inputMode]})()')
    printf '%s: %s, active=%s\n' "$1" "$input_state" "$active" | tee -a "$evidence/matrix.log"
    snap "$1"
}
trace() { cdp 'JSON.stringify(window.gestureTrace || [])' > "$evidence/$1.events.json"; }
observe() {
    cdp '(() => {
      if(window.gestureTrace) return true;
      window.gestureTrace=[];
      const push=e=>{window.gestureTrace.push(e);if(window.gestureTrace.length>1000)window.gestureTrace.shift()};
      for(const t of ["touchstart","touchmove","touchend","touchcancel","pointerdown","pointerup","pointercancel","mousedown","click","focusin","focusout","contextmenu"]){
        document.addEventListener(t,e=>{const p=e.changedTouches?.[0]??e; const active=document.activeElement.tagName; setTimeout(()=>push({t:e.type,target:e.target.tagName,cls:e.target.getAttribute?.("class"),trusted:e.isTrusted,prevented:e.defaultPrevented,x:p.clientX,y:p.clientY,touches:e.touches?.length,active}));}, {capture:true,passive:true});
      }
      const focus=HTMLElement.prototype.focus;
      HTMLElement.prototype.focus=function(...args){if(this.tagName==="TEXTAREA") push({t:"focus()",stack:Error().stack}); return Reflect.apply(focus,this,args)};
      return true;
    })()' >/dev/null
}
reset_trace() { cdp 'window.gestureTrace.length=0; true' >/dev/null; }
swipe() { adb shell input touchscreen swipe "$@"; }
diagonal() { swipe 450 675 90 285 230; }
vertical() { swipe 270 675 270 285 230; }
gesture() {
    adb shell 'app_process_path=$(command -v app_process); CLASSPATH="$ANDROID_DATA/local/tmp/dssh-touch-matrix.zip" app_process "${app_process_path%/*}" Gesture' "$@"
}
check() {
    local label=$1
    shift
    reset_trace
    state "$label-before"
    "$@"
    sleep .65
    state "$label-after"
    trace "$label"
}
start() {
    adb shell am start -W -n "$app/.MainActivity"
    local pid
    pid=$(adb shell pidof "$app" | tr -d '\r')
    adb forward "tcp:$cdp_port" "localabstract:webview_devtools_remote_$pid"
    forward_started=true
    wait_js '!!document.querySelector(".mobile-add-server:not(:disabled)")'
}
connected() { wait_js '!!document.querySelector(".terminal-view canvas") && !!document.querySelector(".mobile-terminal-keys button:not(:disabled)") && !document.body.innerText.includes("已断开")'; }
reopen() {
    adb shell am force-stop "$app"
    start
    tap_expr 'document.querySelector(".mobile-server-open")'
    connected
    observe
}
if [[ -n ${DSSH_MATRIX_REVERSE_PORT:-} ]]; then
    adb reverse "tcp:$DSSH_MATRIX_SSH_PORT" "tcp:$DSSH_MATRIX_REVERSE_PORT"
    reverse_started=true
fi
adb shell wm size 540x960
adb shell wm density 160
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell settings put secure show_ime_with_hard_keyboard 1
adb shell getprop ro.product.cpu.abi
adb shell dumpsys webviewupdate | awk '/Current WebView package/'

gesture_bundle=${DSSH_MATRIX_GESTURE_DEX:-$evidence/helper/gesture.zip}
if [[ ! -v DSSH_MATRIX_GESTURE_DEX ]]; then
    bash "$script_dir/build-gesture.sh" "$evidence/helper"
fi
adb shell -T pm install -r -d -S "$(wc -c < "$apk")" < "$apk"
adb shell -T 'cat > "$ANDROID_DATA/local/tmp/dssh-touch-matrix.zip"' < "$gesture_bundle"
gesture_uploaded=true
adb shell pm clear "$app"
start
tap_expr '[...document.querySelectorAll(".mobile-add-server")].find(b=>b.textContent.includes("新建"))'
wait_js '!!document.querySelector("form [type=password]")'
type_expr 'document.querySelector("[aria-label=\"地址 *\"]")' "$DSSH_MATRIX_SSH_HOST"
type_expr 'document.querySelector("[aria-label=\"端口 *\"]")' "$DSSH_MATRIX_SSH_PORT"
type_expr 'document.querySelector("[aria-label=\"用户名 *\"]")' "$DSSH_MATRIX_SSH_USER"
type_expr 'document.querySelector("form [type=password]")' "$password"
await_ime true
adb shell input keyevent KEYCODE_BACK
await_ime false
sleep .4
snap fixture-ready
tap_expr 'document.querySelector("form button[type=submit]")'
sleep .4
snap fixture-submit
connected
observe
ssh_fixture new-session -d -s "$session" 'i=1; while [ "$i" -le 500 ]; do printf "touch matrix row %03d\n" "$i"; i=$((i+1)); done; exec sh'
session_created=true
ssh_fixture set-option -t "$session" mouse on
tap_expr '[...document.querySelectorAll(".mobile-session-header button")].find(b=>b.textContent.trim()==="tmux")'
wait_js "!!document.querySelector('.tmux-session-card[title=$session]')"
tap_expr "document.querySelector('.tmux-session-card[title=$session]')"
connected
for n in {1..20}; do
    [[ -n "$(ssh_fixture list-clients -t "$session")" ]] && break
    sleep .5
done
[[ -n "$(ssh_fixture list-clients -t "$session")" ]]
ssh_fixture show-options -t "$session" mouse
check a-mouse-on-vertical vertical
check a-mouse-on-diagonal diagonal
ssh_fixture set-option -t "$session" mouse off
ssh_fixture show-options -t "$session" mouse
check a-mouse-off-vertical vertical
check a-mouse-off-diagonal diagonal
ssh_fixture set-option -t "$session" mouse on
adb shell input tap 275 350
await_ime true
state control-tmux-tap
check control-tmux-swipe-while-open swipe 390 485 115 165 225
await_ime true
adb shell input keyevent KEYCODE_BACK
await_ime false
check a-tmux-after-back-diagonal diagonal
adb shell input tap 275 350
await_ime true
state control-tmux-retap
adb shell input keyevent KEYCODE_BACK
await_ime false
check a-tmux-after-back-vertical vertical
reopen
adb shell input tap 275 350
await_ime true
state control-tap
adb shell input keyevent KEYCODE_BACK
await_ime false
check b-after-back-vertical vertical
adb shell input tap 275 350
await_ime true
adb shell input keyevent KEYCODE_BACK
await_ime false
check b-after-back-diagonal diagonal
reopen
check c-hold-300 gesture 300
reopen
check c-hold-600 gesture 600
seed_history
sleep 1
swipe 272 230 270 690 240
wait_js '!!document.querySelector(".mobile-terminal-bottom")'
read -r bottom_x bottom_y < <(cdp "(() => {const r=document.querySelector('.mobile-terminal-bottom').getBoundingClientRect();return Math.round(r.x+r.width/2)+' '+Math.round(r.y+r.height/2+$screen_top)})()")
check d-back-to-bottom swipe "$bottom_x" "$bottom_y" 150 340 240
read -r key_x key_y < <(cdp "(() => {const r=document.querySelector('.mobile-terminal-keys button:not(:disabled)').getBoundingClientRect();return Math.round(r.x+r.width/2)+' '+Math.round(r.y+$screen_top+3)})()")
check d-keybar-edge swipe "$key_x" "$key_y" 275 330 240
if [[ "$(ime)" == *mInputShown=true* ]]; then adb shell input keyevent KEYCODE_BACK; fi
read -r header_y < <(cdp "Math.round(document.querySelector('.mobile-session-header').getBoundingClientRect().bottom+$screen_top+2)")
check d-below-header swipe 450 "$header_y" 70 "$((header_y+210))" 240
reopen
cdp 'localStorage.getItem("dssh.mobile.terminalFontSize")' > "$evidence/e-before-font-size.txt"
check e-pinch-then-swipe gesture pinch
cdp 'localStorage.getItem("dssh.mobile.terminalFontSize")' > "$evidence/e-font-size.txt"
seed_history
sleep .8
check f-consecutive-swipes gesture double
tap_expr 'document.querySelector(".mobile-terminal-keys button:not(:disabled)")'
await_ime true
state control-keybar
python3 "$script_dir/verify-evidence.py" "$mode" "$evidence/matrix.log" "$evidence" | tee "$evidence/assertions.log"
