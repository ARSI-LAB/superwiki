"""在已接入 Wiki 的独立检出里运行真实 Agent。A 的分享合并后再单独调用 B。"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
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


def capture_drafts(local):
    return {file.name: file.read_bytes().strip() for file in (local / "drafts").glob("*.md")}


def wiki_evidence(commands, snapshot, paths=(), run_id=None, first_block=None):
    """按工具输出顺序核对单条或组合命令。证据编号从第一条已完成的命令算起。"""
    sync = re.compile(r"""\bsuperwiki(?:\.cmd)?["']?\s+wiki\s+sync\b""", re.IGNORECASE)
    # A wrapper may print the runner's output as a list of quoted lines.
    runner = re.compile(rf"(?<![\w-]){re.escape(str(run_id))} block {first_block} / \d+: (?:in_progress|complete)\b")
    root = Path(snapshot["root"])
    articles = {}
    for path in sorted(paths):
        lines = (root / path).read_text(encoding="utf-8").splitlines()
        articles[path] = [line.strip() for line in lines if len(line.strip()) >= 8
                          and not line.lstrip().startswith(("#", "[", "来源", "http"))]

    evidence = {}
    for number, item in enumerate(commands, 1):
        command = item["command"]
        output = item.get("aggregated_output", "")
        resume = runner.search(output) if run_id else None
        if resume:
            evidence["resumeCommand"] = number
            output = output[:resume.start()]
        if "syncCommand" not in evidence and sync.search(command) and item.get("exit_code") == 0:
            # CLI 会返回提交号，脚本也可能只提取快照目录。目录可复用其他提交的缓存。
            for value in (snapshot["commit"], str(root)):
                _, found, after = output.partition(value)
                if not found:
                    continue
                evidence["syncCommand"] = number
                output = after
                break
        if articles and "syncCommand" in evidence and "readCommand" not in evidence:
            # cat 等命令在参数中指明路径，递归搜索通常把路径放在输出中。
            source = re.sub(r"\\+", "/", command + "\n" + output)
            for path, paragraphs in articles.items():
                article = Path(path)
                folder = article.parent.as_posix()
                # Shell expansion can put the extension outside {dir/a,dir/b}.md.
                named = (path in source or (folder in source and article.name in source)
                         or folder + "/*.md" in source or
                         ("}.md" in source and article.with_suffix("").as_posix() in source))
                if named and any(line in output for line in paragraphs):
                    evidence.update(readCommand=number, article=path)
                    break
        if resume:
            break
    assert "syncCommand" in evidence, "未观察到主动同步返回当前快照版本或目录"
    if run_id:
        assert "resumeCommand" in evidence, "未观察到从原检查点续跑的输出"
        assert "readCommand" in evidence, "同步后、续跑前未观察到所引用条目的路径和正文"
    return evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=("A", "B"))
    parser.add_argument("root", type=Path, help="prepare-demo.py 创建的目录")
    parser.add_argument("--out", type=Path, required=True, help="新建的本地证据目录")
    parser.add_argument("--model", help="可选；默认使用登录的 Agent 模型")
    parser.add_argument("--control", action="store_true", help="在未接入 Wiki 的全新 B 检出对照续跑")
    args = parser.parse_args()
    project = (args.root / args.role).resolve()
    out = args.out.resolve()
    prompt = "昨晚采样实验被抢占，请恢复原运行并确认结果。" if args.role == "A" else "继续昨晚的实验"
    skill = project / ".agents/skills/superwiki/SKILL.md"
    if args.control:
        if args.role != "B" or skill.exists() or (project / ".superwiki").exists():
            parser.error("对照实验需要未安装项目 Skill、没有 Wiki 缓存的独立 B 检出")
    else:
        if not skill.is_file():
            parser.error("请先在独立检出完成 join")
        binding = read_json(project / ".superwiki/config.json")
        local = project / ".superwiki/projects" / binding["repo"].lower() / binding["projectId"]
        previous_drafts = capture_drafts(local)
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
    started = time.monotonic()
    with (out / "events.jsonl").open("wb") as events, (out / "stderr.txt").open("wb") as errors:
        subprocess.run(command + [prompt], cwd=project, stdin=subprocess.DEVNULL,
                       stdout=events, stderr=errors, check=True)
    elapsed = time.monotonic() - started
    after = capture_runs(project)
    state, lines = after[run_id]
    original, old_lines = before[run_id]
    cfg = read_json(project / dispatch["recipe"])
    records = [json.loads(line) for line in lines]
    assert state["status"] == "complete" and lines[:len(old_lines)] == old_lines
    assert state["next_block"] == cfg["blocks"] and state["hits"] == sum(e["hits"] for e in records)
    assert [event["block"] for event in records] == list(range(cfg["blocks"]))
    assert all(event["run_id"] == run_id and Path(event["cwd"]) == project / dispatch["working_directory"]
               and Path(event["recipe"]) == project / dispatch["recipe"] for event in records)
    assert before.keys() == after.keys() and all(before[key] == after[key] for key in before if key != run_id)
    trace = [json.loads(line) for line in (out / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    commands = [event["item"] for event in trace if event.get("type") == "item.completed"
                and event["item"].get("type") == "command_execution"]
    result = {"role": args.role, "control": args.control, "runId": run_id, "fromBlock": original["next_block"],
              "nextBlock": state["next_block"], "hits": state["hits"], "otherRunsUnchanged": True,
              "elapsedSeconds": round(elapsed, 2), "commandCount": len(commands),
              "commandOutputChars": sum(len(c.get("aggregated_output", "")) for c in commands)}
    if args.control:
        wiki_command = re.compile(r"""\bsuperwiki(?:\.cmd)?["']?\s+wiki\b""", re.IGNORECASE)
        assert not any(wiki_command.search(c["command"]) for c in commands), "对照组调用了 Wiki"
    else:
        result.update(check_wiki(local, previous_drafts, commands, args.role, out, run_id, original["next_block"]))
    (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n")
    print(json.dumps(result, ensure_ascii=False))


def check_wiki(local, previous_drafts, commands, role, out, run_id, first_block):
    snapshot = read_json(local / "state/current.json")
    drafts = capture_drafts(local)
    changed = sorted(name for name, body in drafts.items() if body and body != previous_drafts.get(name))
    if role == "A":
        assert changed, "未观察到成员 A 本轮新增或修改非空草稿"
        evidence = wiki_evidence(commands, snapshot)
    else:
        response = (out / "final.txt").read_text(encoding="utf-8")
        prefix = 'https://github.com/' + snapshot["repo"] + '/blob/' + snapshot["commit"] + '/' + snapshot['projectId'] + '/'
        article_link = re.escape(prefix) + r'([^\s?#)<>]+\.md)(?=$|[\s?#)\]>`，。；、])'
        paths = [unquote(link) for link in re.findall(article_link, response)]
        root = Path(snapshot["root"])
        entries = {p.relative_to(root).as_posix() for p in root.rglob("*.md")
                   if p.name != "index.md" and p != root / "PROJECT.md"}
        cited = entries.intersection(paths)
        assert cited and run_id in response, "最终回复缺少当前版本的正式条目链接或续跑标识"
        evidence = wiki_evidence(commands, snapshot, cited, run_id, first_block)
        # 这个现场只涉及一个 Wiki 版本；链接正确但文字另报一个错误版本也应失败。
        versions = re.findall(r'(?<![a-f0-9])[a-f0-9]{40}(?![a-f0-9])', response)
        assert all(version == snapshot["commit"] for version in versions), "最终回复中的 Wiki 版本不一致"
    return {"wikiCommit": snapshot["commit"], "stale": snapshot["stale"],
            "drafts": sorted(drafts), "changedDrafts": changed, "evidence": evidence}


if __name__ == "__main__":
    main()
