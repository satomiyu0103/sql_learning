# scripts/ — 検証スクリプト

| スクリプト | 用途 |
|---|---|
| `pre_deploy_check.py` | デプロイ前統合検証（下記 3 つを順に実行） |
| `set_site_icon.py` | サイトアイコンの絵柄切替（`public/icons/` → favicon / apple-touch） |
| `validate_agent_docs.py` | 必須 agent 文書・skill の存在確認 |
| `check_no_sensitive_patterns.py` | 秘密情報パターンのスキャン |
| `check_public_git_boundary.py` | 公開 Git に載せてはいけないパスの追跡検知 |

## 実行例

```powershell
python scripts/pre_deploy_check.py
python scripts/set_site_icon.py list
python scripts/set_site_icon.py db-puzzle-outline
```

正本: [TEMPLATE_SETUP.md](../TEMPLATE_SETUP.md) · [Development\dev_templates\web-static-template\doc\ai\guidelines\checklists\Web デプロイ前チェックリスト.md](../doc/ai/guidelines/checklists/Development\dev_templates\web-static-template\doc\ai\guidelines\checklists\Web デプロイ前チェックリスト.md)
