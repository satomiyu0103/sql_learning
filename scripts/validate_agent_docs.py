"""エージェント文書の必須ファイルが存在するか検証するスクリプト（Web 静的テンプレ版）。"""

from __future__ import annotations

import sys
from pathlib import Path

REQUIRED_FILES = [
    "AGENTS.md",
    "CHANGELOG.md",
    ".cursor/rules/web_core.mdc",
    ".cursor/rules/web_implement_entry.mdc",
    ".cursor/rules/dev_auto_ops.mdc",
    ".cursor/rules/memory_logger.mdc",
    ".cursor/rules/git_workflow.mdc",
    ".cursor/rules/template_sync.mdc",
    ".cursor/rules/web_Development\RPA_scripts\notionToGcalender\ai-agent-devenv-template\.cursor\skills\audit-security\references\チェックリスト セキュリティ.mdc",
    ".cursor/rules/workspace_boundary.mdc",
    ".cursor/rules/code_comments.mdc",
    ".cursor/rules/readable_japanese_prose.mdc",
    ".cursor/rules/naming_conventions.mdc",
    ".cursor/rules/junior_friendly_explanations.mdc",
    ".cursor/skills/known-error-entry/SKILL.md",
    ".cursor/skills/web-local-preview/SKILL.md",
    ".cursor/skills/web-implementation/SKILL.md",
    ".cursor/skills/web-doc-updates/SKILL.md",
    ".cursor/skills/agent-session-record/SKILL.md",
    ".cursor/skills/design-decision-record/SKILL.md",
    ".cursor/skills/task-value-first/SKILL.md",
    ".cursor/skills/changelog-entry/SKILL.md",
    ".cursor/skills/readable-japanese-prose/SKILL.md",
    ".cursor/doc/memory_stream.md",
    "doc/agent/Development/dev_templates/web-static-template/doc/agent/プロジェクト概要.md",
    "doc/agent/Development/dev_templates/web-static-template/doc/agent/セキュリティ・プライバシー.md",
    "doc/agent/Development/dev_templates/web-static-template/doc/agent/エージェント行動指針.md",
    "doc/agent/Development\dev_templates\web-static-template\doc\agent\公開 GitHub とローカル開発の境界.md",
    "doc/ai/README.md",
    "doc/ai/decisions/README.md",
    "doc/ai/guidelines/Development/dev_templates/ai-agent-devenv-template/doc/ai/guidelines/プロジェクトマップ.md",
    "doc/ai/guidelines/試験実装のエラー.md",
    "doc/ai/guidelines/checklists/Development\dev_templates\web-static-template\doc\ai\guidelines\checklists\Web デプロイ前チェックリスト.md",
    "doc/reference/cheatsheets/Git コマンド早見表.md",
    "scripts/check_public_git_boundary.py",
    "scripts/pre_deploy_check.py",
    "Development\dev_templates\web-static-template\Cloudflare Pages デプロイ手順.md",
]


def main() -> None:
    repo_root = Path(".")
    missing = [fp for fp in REQUIRED_FILES if not (repo_root / fp).exists()]

    if missing:
        print("ERROR: The following required agent documentation files are missing:")
        for item in missing:
            print(f"  - {item}")
        sys.exit(1)

    print(f"OK: All {len(REQUIRED_FILES)} required agent documentation files exist.")


if __name__ == "__main__":
    main()
