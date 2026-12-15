"""离线核对双成员实验的工具轨迹，无需登录 Codex 或 GitHub。"""
from pathlib import Path
import runpy
import tempfile
import unittest


session = runpy.run_path(str(Path(__file__).resolve().parents[1] / "e2e/member-session.py"))


def command(text, output):
    return {"command": text, "aggregated_output": output, "exit_code": 0}


class MemberSessionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.snapshot = {"root": str(self.root), "commit": "a" * 40, "repo": "demo/wiki", "projectId": "lab"}
        self.article = "members/a/resume.md"
        self.body = "先核对检查点和工作目录。"
        file = self.root / self.article
        file.parent.mkdir(parents=True)
        file.write_text("# 恢复\n" + self.body, encoding="utf-8")
        self.sync = command("superwiki wiki sync --json --from-agent", self.snapshot["commit"])
        self.read = command("cat cache/*/lab/{members/a/resume,rule/report}.md", self.body)
        self.resume = command("python3 run.py", "['job-1 block 2 / 5: in_progress']")

    def evidence(self, *items):
        return session["wiki_evidence"](items, self.snapshot, [self.article], "job-1", 2)

    def test_read_before_resume(self):
        self.assertEqual(self.evidence(self.sync, self.read, self.resume), {
            "syncCommand": 1, "readCommand": 2, "article": self.article, "resumeCommand": 3,
        })
        self.assertEqual(self.evidence(self.sync, command("cat members/a/*.md", self.body),
                                       self.resume)["article"], self.article)

    def test_combined_command_preserves_output_order(self):
        items = [self.sync, self.read, self.resume]
        text = " && ".join(item["command"] for item in items)
        output = "\n".join(item["aggregated_output"] for item in items)
        self.assertEqual(self.evidence(command(text, output))["readCommand"], 1)
        with self.assertRaises(AssertionError):
            self.evidence(command(text, "\n".join(reversed(output.splitlines()))))

    def test_unrelated_text_or_late_read_is_not_evidence(self):
        for items in [
            [command("echo superwiki wiki sync", "superwiki wiki sync"), self.read, self.resume],
            [self.sync, command("cat README.md", self.body), self.resume],
            [self.sync, command("superwiki wiki search 恢复", self.article), self.resume],
            [self.sync, self.resume, self.read],
            [self.read, self.resume, self.sync],
        ]:
            with self.subTest(items=items), self.assertRaises(AssertionError):
                self.evidence(*items)

    def test_a_requires_a_new_or_changed_draft(self):
        (self.root / "state").mkdir()
        (self.root / "state/current.json").write_text("{}", encoding="utf-8")
        (self.root / "drafts").mkdir()
        (self.root / "drafts/note.md").write_bytes(b"unchanged")
        before = session["capture_drafts"](self.root)
        with self.assertRaisesRegex(AssertionError, "非空草稿"):
            session["check_wiki"](self.root, before, [self.sync], "A", self.root, "job-1", 2)


if __name__ == "__main__":
    unittest.main()
