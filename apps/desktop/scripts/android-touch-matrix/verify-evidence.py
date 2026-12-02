import json
import re
import sys
from pathlib import Path

mode, log, evidence = sys.argv[1:]
raw = Path(log).read_text()
root = Path(evidence)
states = {label: (ime == "true", json.loads(active)[0]) for label, ime, active in re.findall(
    r"^([a-z][a-z-]*[\w-]*):\s*mInputShown=(true|false), active=(\[.*\])$", raw, re.MULTILINE
)}
cases = {}
for side in ("on", "off"):
    for direction in ("vertical", "diagonal"):
        cases[f"a-mouse-{side}-{direction}"] = ((False, "BODY"), (False, "BODY"))
for scope in ("a-tmux", "b"):
    for direction in ("vertical", "diagonal"):
        cases[f"{scope}-after-back-{direction}"] = (
            ((False, "TEXTAREA"), (True, "TEXTAREA"))
            if mode == "baseline"
            else ((False, "BODY"), (False, "BODY"))
        )
for label in (
    "c-hold-300", "c-hold-600", "d-back-to-bottom", "d-keybar-edge", "d-below-header",
    "e-pinch-then-swipe", "f-consecutive-swipes",
):
    cases[label] = ((False, "BODY"), (False, "BODY"))
cases["control-tmux-swipe-while-open"] = ((True, "TEXTAREA"), (True, "TEXTAREA"))
for label, (before, after) in cases.items():
    for phase, expected in (("before", before), ("after", after)):
        key = f"{label}-{phase}"
        assert states.get(key) == expected, (key, states.get(key), expected)
        assert (root / (key + ".png")).stat().st_size > 0, key
    ev = json.loads((root / (label + ".events.json")).read_text())
    starts = [i for i in ev if i["t"] == "touchstart"]
    assert starts and all(i["trusted"] for i in starts), label
    expected_target = "BUTTON" if label in ("d-keybar-edge", "d-back-to-bottom") else "CANVAS"
    assert starts[0]["target"] == expected_target, (label, starts[0])
    if "after-back" in label:
        assert not any(i["t"] in ("focus()", "focusin", "focusout", "click", "mousedown") for i in ev), label
    if label == "e-pinch-then-swipe":
        assert [i["touches"] for i in starts] == [1, 2, 1], starts
    if label == "f-consecutive-swipes":
        assert len(starts) == 2, starts
    print(f"{label}: {before[0]}/{before[1]} → {after[0]}/{after[1]}")
for label in ("control-tmux-tap", "control-tmux-retap", "control-tap", "control-keybar"):
    assert states.get(label) == (True, "TEXTAREA"), (label, states.get(label))
    assert (root / (label + ".png")).stat().st_size > 0, label
    print(f"{label}: True/TEXTAREA")
font_before = (root / "e-before-font-size.txt").read_text().strip()
font_after = (root / "e-font-size.txt").read_text().strip()
assert font_before in ("null", "14") and font_after == "8", (font_before, font_after)
print(f"pinch: {font_before if font_before != 'null' else '14 (default)'}px → {font_after}px")
