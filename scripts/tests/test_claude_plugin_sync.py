"""Run the cross-platform Claude plugin sync tests and render its chezmoi template."""

import json
import platform
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


REPO = Path(__file__).resolve().parents[2]
NODE = shutil.which("node")
CHEZMOI = shutil.which("chezmoi")


@unittest.skipUnless(NODE, "Node.js is required for Claude plugin sync tests")
class ClaudePluginSyncTest(unittest.TestCase):
    def test_node_suites(self):
        scripts = [
            REPO / "scripts" / "tests" / "test_claude_plugin_sync.mjs",
            REPO / "scripts" / "tests" / "test_claude_apm_cleanup.mjs",
        ]
        for script in scripts:
            self.assertTrue(script.is_file(), f"Missing Node test suite: {script}")
        result = subprocess.run(
            [NODE, "--test", *map(str, scripts)],
            cwd=REPO,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    @unittest.skipUnless(CHEZMOI, "chezmoi is required to render marketplace declarations")
    def test_marketplace_template_includes_claude_targets_and_excludes_copilot_only_targets(self):
        with tempfile.TemporaryDirectory(prefix="claude-marketplace-template-") as temp:
            root = Path(temp)
            destination = root / "home"
            destination.mkdir()
            config = root / "chezmoi.toml"
            config.write_text(
                "[data]\n"
                f"isLinux = {str(platform.system() == 'Linux').lower()}\n"
                f"isMac = {str(platform.system() == 'Darwin').lower()}\n"
                f"isWindows = {str(platform.system() == 'Windows').lower()}\n"
                "isWSL = false\nisDevContainer = false\n",
                encoding="utf-8",
            )
            rendered = destination / ".local" / "share" / "dotfiles" / "claude-plugins" / "marketplaces.json"
            rendered.parent.mkdir(parents=True, exist_ok=True)
            result = subprocess.run(
                [
                    CHEZMOI,
                    "--source",
                    str(REPO),
                    "--destination",
                    str(destination),
                    "--persistent-state",
                    str(root / "state.boltdb"),
                    "--config",
                    str(config),
                    "--no-tty",
                    "apply",
                    "--exclude",
                    "scripts",
                    str(rendered),
                ],
                cwd=REPO,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=60,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            data = json.loads(rendered.read_text(encoding="utf-8"))
            names = {marketplace["name"] for marketplace in data["marketplaces"]}
            self.assertIn("tfsugjp-agent-skills", names)
            self.assertIn("azure-skills", names)
            self.assertNotIn("github-copilot-evals", names)
            self.assertNotIn("pstack-ghcp", names)
            for marketplace in data["marketplaces"]:
                self.assertTrue(marketplace["plugins"], marketplace["name"])
                self.assertRegex(marketplace["repo"], r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
            powershell_wrapper = (REPO / "home" / "run_after_60-sync-agent-plugins.ps1.tmpl").read_text(
                encoding="utf-8"
            )
            shell_wrapper = (REPO / "home" / "run_after_60-sync-agent-plugins.sh.tmpl").read_text(
                encoding="utf-8"
            )
            self.assertIn(
                "Invoke-AgentCli -Command $node -Arguments @($helper, $declarations, $claude)",
                powershell_wrapper,
            )
            self.assertIn(
                '"$CLAUDE_SYNC_NODE" "$CLAUDE_SYNC_HELPER" "$CLAUDE_SYNC_DECLARATIONS" "$CLAUDE_SYNC_COMMAND"',
                shell_wrapper,
            )


if __name__ == "__main__":
    unittest.main()
