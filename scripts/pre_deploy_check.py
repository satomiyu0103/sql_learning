"""デプロイ前の統合検証（agent docs / 秘密情報 / 公開 Git 境界 / 問題データ）。"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

SCRIPTS = (
    "validate_agent_docs.py",
    "check_no_sensitive_patterns.py",
    "check_public_git_boundary.py",
)

VERIFY_PROBLEMS = "scripts/verify_problems.mjs"


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    scripts_dir = repo_root / "scripts"
    failed: list[str] = []

    for name in SCRIPTS:
        script = scripts_dir / name
        if not script.is_file():
            print(f"ERROR: missing script: {name}", file=sys.stderr)
            failed.append(name)
            continue
        print(f"== {name} ==")
        result = subprocess.run(
            [sys.executable, str(script)],
            cwd=repo_root,
            check=False,
        )
        if result.returncode != 0:
            failed.append(name)

    # 問題 JSON の id 重複と模範 SQL の判定を、公開前に止める
    print("== verify_problems.mjs ==")
    node_command = shutil.which("node")
    # node が無いと問題検証が走らないので、ここで失敗にする
    if node_command is None:
        print("ERROR: node が PATH にありません", file=sys.stderr)
        failed.append("verify_problems.mjs")
    else:
        result = subprocess.run(
            [node_command, str(repo_root / VERIFY_PROBLEMS)],
            cwd=repo_root,
            check=False,
        )
        if result.returncode != 0:
            failed.append("verify_problems.mjs")

    if failed:
        print(f"FAILED: {', '.join(failed)}", file=sys.stderr)
        sys.exit(1)

    print("OK: all pre-deploy checks passed")
    sys.exit(0)


if __name__ == "__main__":
    main()
