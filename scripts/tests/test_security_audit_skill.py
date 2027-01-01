"""Contract tests for the pinned Cloudflare security-audit skill externals."""

import os
import shutil
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path


REPO = Path(__file__).resolve().parents[2]
CHEZMOI = shutil.which("chezmoi")


@unittest.skipUnless(CHEZMOI, "chezmoi is not installed")
class SecurityAuditSkillExternalTest(unittest.TestCase):
    def test_skill_and_license_are_pinned_for_all_three_agents(self):
        with tempfile.TemporaryDirectory(prefix="security-audit-skill-") as temp:
            root = Path(temp)
            home = root / "home"
            home.mkdir()
            config = root / "chezmoi.toml"
            config.write_text("[data]\n", encoding="utf-8")

            result = subprocess.run(
                [
                    CHEZMOI,
                    "--source",
                    str(REPO),
                    "--destination",
                    str(home),
                    "--config",
                    str(config),
                    "--no-tty",
                    "execute-template",
                    "--file",
                    str(REPO / "home/.chezmoiexternal.toml.tmpl"),
                ],
                cwd=REPO,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "HOME": str(home), "USERPROFILE": str(home)},
                timeout=60,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            externals = tomllib.loads(result.stdout)

            archives = set()
            for tool in ("copilot", "claude", "codex"):
                with self.subTest(tool=tool):
                    skill = externals[f".{tool}/skills/security-audit"]
                    self.assertEqual(skill["type"], "archive")
                    self.assertEqual(skill["include"], ["*/skills/security-audit/**"])
                    self.assertEqual(skill["stripComponents"], 3)

                    license_file = externals[f".{tool}/skills/security-audit/LICENSE"]
                    self.assertEqual(license_file["type"], "archive-file")
                    self.assertEqual(license_file["url"], skill["url"])
                    self.assertEqual(license_file["checksum"]["sha256"], skill["checksum"]["sha256"])
                    self.assertEqual(license_file["path"], "LICENSE")
                    self.assertEqual(license_file["stripComponents"], 1)
                    archives.add((skill["url"], skill["checksum"]["sha256"]))

            self.assertEqual(len(archives), 1)
            url, checksum = archives.pop()
            self.assertRegex(
                url,
                r"^https://github\.com/cloudflare/security-audit-skill/archive/[0-9a-f]{40}\.tar\.gz$",
            )
            self.assertRegex(checksum, r"^[0-9a-f]{64}$")


if __name__ == "__main__":
    unittest.main()
