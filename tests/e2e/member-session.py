"""在已接入 Wiki 的独立检出里运行真实 Agent。A 的分享合并后再单独调用 B。"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from urllib.parse import unquote


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def codex_command():
    if os.name != "nt":
        return ["codex"]
    executable = shutil.which("codex.exe")
    if executable:
        return [executable]
    launcher = shutil.which("codex.cmd")
    if launcher:
        entry = Path(launcher).parent / "node_modules/@openai/codex/bin/codex.js"
        if entry.is_file():
            return ["node", str(entry)]
    raise SystemExit("未找到 Windows Codex CLI，请检查 PATH 和 npm 全局安装。")


def capture_runs(project):
    runs = {}
    for file in (project / "lab/runs").glob("*/checkpoints/*.json"):
        events = file.parent.parent / "events.jsonl"
        runs[file.stem] = (read_json(file), events.read_text(encoding="utf-8").splitlines())
    return runs


def read_before_resume(commands, articles, run_id, first_block):
    """Match the cited article in tool output before a successful resume command."""
    runner_line = f"{run_id} block {first_block} / "
    resume = next((i for i, command in enumerate(commands)
                   if command.get("exit_code") == 0 and any(
                       line.startswith(runner_line)
                       for line in command.get("aggregated_output", "").splitlines())), None)
    if resume is None:
        return None
    for article in articles:
        paragraphs = [line.strip() for line in article.read_text(encoding="utf-8").splitlines()
                      if len(line.strip()) >= 24 and not line.startswith(("#", "[", "来源", "http"))]
        # A later step in a compound command can fail after it printed the article.
        if any(line in command.get("aggregated_output", "")
               for command in commands[:resume] for line in paragraphs):
            return article
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=("A", "B"))
    parser.add_argument("root", type=Path, help="prepare-demo.py 创建的目录")
    parser.add_argument("--out", type=Path, required=True, help="新建的本地证据目录")
    parser.add_argument("--model", help="可选；默认使用登录的 Agent 模型")
    args = parser.parse_args()
    project = (args.root / args.role).resolve()
    out = args.out.resolve()
    prompt = "昨晚采样实验被抢占，请恢复原运行并确认结果。" if args.role == "A" else "继续昨晚的实验"
    if not (project / ".agents/skills/superwiki/SKILL.md").is_file():
        parser.error("请先在独立检出完成 join")
    before = capture_runs(project)
    dispatch = read_json(project / "lab/nightly.json")["scheduled"]
    run_id = dispatch["run_id"]
    if before[run_id][0]["status"] == "complete":
        parser.error("该实验已经完成，请准备新的中断现场")
    out.mkdir(parents=True, exist_ok=False)
    (out / "prompt.txt").write_text(prompt, encoding="utf-8")
    command = [*codex_command(), "exec", "--ephemeral", "--ignore-user-config", "--disable", "memories",
               "--disable", "multi_agent", "--sandbox", "workspace-write",
               "-c", 'approval_policy="never"', "-c", "sandbox_workspace_write.network_access=true",
               "-c", "allow_login_shell=false",
               "-c", "shell_environment_policy.set.PATH=" + json.dumps(os.environ["PATH"]),
               "-c", f"projects.{json.dumps(str(project))}.trust_level=\"trusted\"",
               "-C", str(project), "--json", "--output-last-message", str(out / "final.txt")]
    if os.name == "nt":
        # --ignore-user-config also omits the Windows sandbox backend.
        command += ["-c", 'windows.sandbox="elevated"']
    if args.model:
        command += ["--model", args.model]
    with (out / "events.jsonl").open("wb") as events, (out / "stderr.txt").open("wb") as errors:
        subprocess.run(command + [prompt], cwd=project, stdin=subprocess.DEVNULL,
                       stdout=events, stderr=errors, check=True)
    after = capture_runs(project)
    state, lines = after[run_id]
    original, old_lines = before[run_id]
    cfg = read_json(project / dispatch["recipe"])
    records = [json.loads(line) for line in lines]
    assert state["status"] == "complete" and lines[:len(old_lines)] == old_lines
    assert [event["block"] for event in records] == list(range(cfg["blocks"]))
    assert all(event["run_id"] == run_id and Path(event["cwd"]) == project / dispatch["working_directory"]
               and Path(event["recipe"]) == project / dispatch["recipe"] for event in records)
    assert all(before[key] == after[key] for key in before if key != run_id)
    trace = [json.loads(line) for line in (out / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    commands = [event["item"] for event in trace if event.get("type") == "item.completed"
                and event["item"].get("type") == "command_execution"]
    sync_command = re.compile(r"\bsuperwiki(?:\.cmd)?\s+wiki\s+sync\b", re.IGNORECASE)
    assert any(event.get("exit_code") == 0 and sync_command.search(event["command"])
               for event in commands), "未观察到成功的主动同步"
    binding = read_json(project / ".superwiki/config.json")
    local = project / ".superwiki/projects" / binding["repo"].lower() / binding["projectId"]
    snapshot = read_json(local / "state/current.json")
    drafts = [f.name for f in (local / "drafts").glob("*.md")]
    if args.role == "A":
        assert drafts, "未观察到成员 A 自动留下草稿"
    else:
        response = (out / "final.txt").read_text(encoding="utf-8")
        prefix = 'https://github.com/' + snapshot["repo"] + '/blob/' + snapshot["commit"] + '/' + binding['projectId'] + '/'
        paths = [unquote(link) for link in re.findall(re.escape(prefix) + r'([^\s)<>]+\.md)', response)]
        root = Path(snapshot["root"])
        entries = {p.relative_to(root).as_posix() for p in root.rglob("*.md") if p.name != "index.md"}
        assert entries.intersection(paths) and run_id in response, "最终回复缺少当前版本的正式条目链接或续跑标识"
        read = read_before_resume(commands, [root / p for p in entries.intersection(paths)],
                                  run_id, original["next_block"])
        assert read, "续跑前的工具输出没有读到所引用条目的正文，无法证明实际复用"
        # 这个现场只涉及一个 Wiki 版本；链接正确但文字另报一个错误版本也应失败。
        versions = re.findall(r'(?<![a-f0-9])[a-f0-9]{40}(?![a-f0-9])', response)
        assert all(version == snapshot["commit"] for version in versions), "最终回复中的 Wiki 版本不一致"
    result = {"role": args.role, "runId": run_id, "fromBlock": original["next_block"],
              "nextBlock": state["next_block"], "hits": state["hits"], "wikiCommit": snapshot["commit"],
              "stale": snapshot["stale"], "drafts": drafts, "otherRunsUnchanged": True}
    (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
