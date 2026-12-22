"""Optional development benchmark. Needs tiktoken, never imported by the runtime or CI."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

import tiktoken


def call(tool, **args):
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": tool, "arguments": args}}
    raw = subprocess.check_output(["node", str(BIN), "mcp"], cwd=project, env=env,
                                  input=(json.dumps(request) + "\n").encode(), timeout=90)
    result = json.loads(raw)["result"]
    if result.get("isError"):
        raise RuntimeError(result["content"][0]["text"])
    return result["content"][0]["text"]


def measure(label, full, compact):
    report = {"case": label, "utf8": [len(s.encode()) for s in [full, compact]]}
    for enc in encodings:
        report[enc.name] = [len(enc.encode_ordinary(s)) for s in [full, compact]]
    print(json.dumps(report))


BIN = Path(__file__).resolve().parents[1] / "bin" / "ob-nano.js"
encodings = [tiktoken.get_encoding(name) for name in ["o200k_base", "cl100k_base"]]
with tempfile.TemporaryDirectory(prefix="ob bench ") as project:
    env = {**os.environ, "OB_ROOTS": project}
    env.pop("OB_BUDGET_PATH", None)
    for varied in (False, True):
        shots = []
        for i in range(60):
            action = "陈默翻开泛黄卷宗，抬头望向窗外"
            if varied:
                action = f"陈默翻到第{i + 1}页，圈出档案编号{507 + 13 * i}，再看向窗外"
            shots.append(dict(id=f"s{i + 1:02}", duration=4, framing="中近景", camera="慢推",
                              characters=["陈默"], action=action, line="这份记录被人改过。"))
        args = dict(shots=shots, targetModel="seedance", style="都市悬疑电影感，冷色调，浅景深",
                    cast={"陈默": {"look": "短黑发深灰风衣", "ref": "assets/chenmo.png"}})
        full = call("ob_compile", **args)
        compact = call("ob_compile", detail="compact", maxBytes=65536, **args)
        assert "compiled" in json.loads(compact) and "truncated" not in json.loads(compact)
        measure("varied" if varied else "repeated", full, compact)

    subprocess.run([os.environ.get("OB_NANO_FFMPEG") or os.environ.get("OPENBACKLOT_FFMPEG") or "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                    "testsrc2=size=160x120:rate=24:duration=1", "-c:v", "libx264", "clip.mp4"],
                   cwd=project, check=True, timeout=30)
    timeline = {"clips": [{"src": "clip.mp4", "id": f"s{i}"} for i in range(60)]}
    source = Path(project) / "timeline.json"
    edit = dict(timelinePath=str(source), ops=[{"op": "set", "clip": 17, "speed": 1.2}])
    results = []
    for detail in ("full", "compact"):
        source.write_text(json.dumps(timeline), encoding="utf-8")
        results.append(call("ob_render", detail=detail, **edit))
    measure("edit-one-of-60", *results)
