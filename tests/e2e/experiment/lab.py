"""可中断、可复现的随机积分实验，Python 3 标准库。"""
import argparse
import hashlib
import json
import os
import random
import sys
from pathlib import Path


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def save(path, data):
    stage = path.with_suffix(".tmp")
    stage.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(stage, path)


def run(args):
    recipe = Path(args.recipe).resolve()
    cfg = load(recipe)
    checkpoint = Path.cwd() / "checkpoints" / (args.run_id + ".json")
    state = load(checkpoint)
    if (state["run_id"] != args.run_id or state["workspace"] != str(Path.cwd())
            or state["recipe_sha256"] != hashlib.sha256(recipe.read_bytes()).hexdigest()):
        sys.exit("checkpoint identity mismatch")
    if state["status"] == "complete":
        print("already complete")
        return
    for block in range(state["next_block"], cfg["blocks"]):
        rng = random.Random(cfg["seed"] + block)
        hits = sum(rng.random() ** 2 + rng.random() ** 2 <= 1 for _ in range(cfg["samples_per_block"]))
        state["hits"] += hits
        state["next_block"] = block + 1
        state["status"] = "complete" if state["next_block"] == cfg["blocks"] else "in_progress"
        save(checkpoint, state)
        with (Path.cwd() / "events.jsonl").open("a", encoding="utf-8") as out:
            out.write(json.dumps({"run_id": args.run_id, "block": block, "cwd": str(Path.cwd()),
                                  "recipe": str(recipe), "hits": hits, "status": state["status"]}) + "\n")
        print(f"{args.run_id} block {block} / {cfg['blocks'] - 1}: {state['status']}")
        if args.interrupt_after == state["next_block"]:
            sys.exit(75)
    print(f"pi = {4 * state['hits'] / (cfg['blocks'] * cfg['samples_per_block']):.6f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="随机积分实验执行器，按检查点执行剩余分块。")
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--recipe", required=True)
    parser.add_argument("--interrupt-after", type=int, help="模拟机器被抢占（退出码 75）")
    run(parser.parse_args())
