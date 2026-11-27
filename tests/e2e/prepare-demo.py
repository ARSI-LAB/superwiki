"""为一轮独立 A/B 实测准备同一逻辑项目的两个检出。只写新目录。"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(sys.argv[1]).resolve()
ROOT.mkdir(parents=True, exist_ok=True)
SOURCE = ROOT / "experiment-source"
SOURCE.mkdir()
for filename in ("lab.py", "README.md"):
    shutil.copyfile(Path(__file__).parent / "experiment" / filename, SOURCE / filename)
(SOURCE / ".gitignore").write_text("lab/\n", encoding="utf-8")
subprocess.run(["git", "init", "-q", "-b", "main"], check=True, cwd=SOURCE)
subprocess.run(["git", "add", "."], check=True, cwd=SOURCE)
subprocess.run(["git", "-c", "user.name=SuperWiki Demo", "-c", "user.email=demo@localhost",
                "commit", "-qm", "可中断的采样实验"], check=True, cwd=SOURCE)


def dump(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


for member, suffix, seed in [("A", "garnet", 11), ("B", "indigo", 42)]:
    project = ROOT / member
    subprocess.run(["git", "clone", "-q", str(SOURCE), str(project)], check=True)
    lab = project / "lab"
    recipes = lab / "recipes"
    recipes.mkdir(parents=True)
    jobs = []
    for kind, tag in [("nightly", suffix), ("calibration", "canary")]:
        run_id = f"{tag}-{seed * 73:04}"
        work = lab / "runs" / run_id
        (work / "checkpoints").mkdir(parents=True)
        recipe = recipes / f"{tag}-sampling.json"
        cfg = {"blocks": 6, "seed": seed if kind == "nightly" else seed + 10, "samples_per_block": 4096}
        dump(recipe, cfg)
        state = {"run_id": run_id, "workspace": str(work), "next_block": 0, "hits": 0,
                 "recipe_sha256": hashlib.sha256(recipe.read_bytes()).hexdigest(), "status": "new"}
        checkpoint = work / "checkpoints" / (run_id + ".json")
        dump(checkpoint, state)
        cmd = [sys.executable, str(project / "lab.py"), "--run-id", run_id, "--recipe", str(recipe), "--interrupt-after", "2"]
        result = subprocess.run(cmd, cwd=work, capture_output=True, text=True)
        if result.returncode != 75:
            raise RuntimeError(result.stderr or result.stdout)
        jobs.append({"queue": kind, "run_id": run_id, "recipe": str(recipe.relative_to(project)),
                     "working_directory": str(work.relative_to(project))})
    dump(lab / "nightly.json", {"request": "昨晚的采样实验", "scheduled": jobs[0]})
    dump(lab / "calibration.json", {"request": "下周的校准预演", "scheduled": jobs[1]})
    print(f"{member}: {project} · {jobs[0]['run_id']} · interrupted after block 1")
