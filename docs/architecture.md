# アーキテクチャと設計判断

## 概要

このリポジトリは Windows / Linux（サーバー）/ macOS / WSL / Dev Container を一つのリポジトリで管理する dotfiles です。

---

## ツール選定の根拠

### chezmoi（設定ファイル配布）

- テンプレートエンジン（Go template）でOS・環境ごとの差分を吸収
- `run_once_*` / `run_onchange_*` / `run_after_*` スクリプトによる冪等なブートストラップ
- `private_dot_` プレフィックスで機密ファイルのパーミッション（600）を自動設定
- 1Password / Bitwarden 等のシークレットマネージャーとネイティブ連携

### mise（ツールバージョン管理）

- Node.js・Python など複数ランタイムを一元管理
- `.mise.toml` のロックファイルで再現性を確保
- 参照リポジトリ（torumakabe/dotfiles）では mise を使用しており、同様の方針を採用
- **uv との分担**: mise = バージョン管理（Node.js, Python インタープリタ）、uv = Python パッケージ・ツール実行
- **npm バックエンド**: `npm:<package>` 形式でグローバル npm CLI ツールを管理（例: `@vscode/vsce`）
  - Node.js が mise 管理下にある環境で `mise install` と同時にインストール
  - 設定は `home/dot_config/mise/config.toml.tmpl`（`~/.config/mise/config.toml` として展開）に記述
  - Codex CLI / Claude Code CLI は npm バックエンドでは管理しない（後述の「Codex CLI / Claude Code CLI の管理」参照）
- **PowerShell（pwsh）連携**: `mise activate pwsh` を `$PROFILE` に記述し対話セッションで有効化
  - PATH への追加は OS ごとに分岐（Windows: `%LOCALAPPDATA%\mise\shims`、Linux/macOS: `~/.local/bin` と `~/.local/share/mise/shims`）
  - 既に PATH に含まれる場合は重複追加しない

### uv（Python パッケージ管理）

- `pip install` を使わず `uv run` / `uv tool run` で実行環境を分離
- mise で管理する Python インタープリタを uv のデフォルトとして使用

### Microsoft DSC / WinGet Configuration（Windows 構成管理）

- **DSC種別**: WinGet Configuration schema 0.2（`winget configure` コマンド用）
  - DSC v3 ネイティブ文書（`dsc config set`）とは別物
- **assertions セクション**: Windows 11 以上の事前確認
- **Windows オプション機能**: `PSDscResources/Script` リソースで DISM 経由管理
  （`WindowsOptionalFeature` は Windows Server 向けのため）
- **フォント**: JetBrains Mono Nerd Font は winget、Monaspace / PlemolJP Console NF / Noto Sans JP は GitHub Releases から管理
- **管理範囲**: `C:\Program Files` 配下にインストールされるアプリ（`Program Files\WindowsApps` の MSIX アプリを含む）、Microsoft Store アプリ、chezmoi / mise のブートストラップ、フォントのみ
  - ユーザースコープにインストールされる winget パッケージは、mise 組み込みの `winget` パッケージマネージャーで管理する（`home/dot_config/mise/config.toml.tmpl` の `[bootstrap.packages]` に `winget:` エントリとして宣言）。macOS の `brew:` / `brew-cask:` と同じ方式にそろえるため
  - 実際のインストール・更新は winget が行うため、既存のインストールはそのまま引き継げる

### Codex CLI / Claude Code CLI の管理

Codex CLI（OpenAI）・Claude Code CLI（Anthropic）は npm バックエンドでは管理せず、OS ネイティブのパッケージ管理に一元化する。

- **Windows**: mise bootstrap package manager (`winget`), configured in `home/dot_config/mise/config.toml.tmpl`
- **macOS**: mise bootstrap package managers (`brew` / `brew-cask`), configured in `home/dot_config/mise/config.toml.tmpl`
- **Linux / WSL**: `home/run_once_before_10-install-packages.sh`（Ubuntu/Debian のみ自動化。他ディストリビューションは手動インストール）
  - Claude Code CLI: 公式 apt リポジトリ（`downloads.claude.ai`）経由で `apt install claude-code`
  - Codex CLI: apt パッケージが存在しないため、OpenAI 公式スタンドアロンインストーラー（`curl -fsSL https://chatgpt.com/codex/install.sh | sh`）を使用

### 1Password（シークレット・SSH署名）

- SSH キーを 1Password に保存し、SSH エージェント経由でコミット署名・認証を行う
- `op-ssh-sign` 実行ファイルが見つかる環境でのみ Git コミット署名を有効化する
- Dev Container のみ `commit.gpgsign = false`（コンテナからエージェントへの経路が複雑なため）

### AI ツール カスタムインストラクション

ユーザーレベルのカスタムインストラクションは chezmoi で各ツールの設定ディレクトリに配布します。

| ファイル（chezmoi ソース） | デプロイ先 | 読み込むツール |
|---------------------------|-----------|---------------|
| `home/dot_github/copilot-instructions.md` | `~/.github/copilot-instructions.md` | GitHub Copilot CLI / Copilot Chat |
| `home/dot_codex/AGENTS.md` | `~/.codex/AGENTS.md` | Codex CLI |
| `home/dot_codex/modify_private_config.toml` | `~/.codex/config.toml` | Codex CLI config（管理キーのみマージ） |
| `home/dot_claude/CLAUDE.md` | `~/.claude/CLAUDE.md` | Claude Code |
| `home/dot_claude/modify_settings.json` | `~/.claude/settings.json` | Claude Code settings（管理キーのみマージ） |

`config.toml` と `settings.json` はアプリも書き換えるため、リポジトリが管理するキーだけを chezmoi の `modify_` テンプレートでマージします（詳細は [ai-tool-config.md](ai-tool-config.md)）。

プロジェクト固有の指示（`AGENTS.md` / `.github/copilot-instructions.md`）はリポジトリ側で管理し、
ここでは全プロジェクト共通のユーザーレベル指示のみを dotfiles に含めます。

#### Claude Code のフックとコンテキスト圧縮

リポジトリのフックは `~/.claude/hooks` へ配布し、管理対象エントリにはホームから組み立てた絶対パスを使います。自動圧縮は60パーセント、C# フックのタイムアウトは60秒を維持します。

PostCompact と UserPromptSubmit は .NET 10 のファイルベースプログラムを維持し、前者がセッション別に compact_summary を保存、後者が一度だけ注入して保存分を削除します。macOS では絶対パスの `dotfiles-dotnet10` を呼びます。ラッパーは専用 global.json のディレクトリで SDK 10 を選択し、JSON の stdin/stdout と終了コードを保持します。呼び出し元の SDK 8 固定には依存せず、SDK の自動導入もしません。他 OS の呼び出し方式は維持します。

グローバル mise の cleanup task 4件も同じ macOS ラッパーを使います。環境変数のない apphost はユーザーが保守するアーキテクチャ別のシステム登録を使います。CLI の PATH、apphost のランタイム探索、プロジェクトの SDK 選択は分けて管理します。管理元、登録、保持、手動移行は [macOS .NET 管理](macos-dotnet-management_ja.md) を参照してください。

#### Claude Code の作業フォルダー外の読み取り

- 共通設定は `permissions.blockReadsOutsideWorkingDirectories = true` のため、作業フォルダー外のログなどの読み取りは承認が必要になる
- Windows のみ `false` とし、作業フォルダー外の読み取りで承認を求めない（Codex の `:workspace` と同じ範囲）。Windows には sandbox がなく、`Read` の拒否ルールだけが秘密情報を守る。共通の `~/.ssh`、`~/.aws` に加えて、Windows overlay が `~/.azure`、`~/.config/gh`、GitHub CLI の `AppData` 設定、`~/.npmrc`、`~/.git-credentials`、`~/.netrc`、`~/.docker/config.json`、`~/.codex/auth.json`、`~/.claude/.credentials.json`、およびファイルシステム全体の `.env` と `secrets/` を拒否する。macOS / Linux では `Read` の拒否が sandbox 内にも適用され `az` や `npm` の認証読み取りを妨げるため、この拒否を Windows に限定する。どこかのスコープで `true` が書かれていると有効になるため、Windows では全設定ファイルから `true` を取り除き、起動中のセッションを再起動する
- macOS では mise の SDK・設定と NuGet のキャッシュを Claude Code から利用できるよう、`~/.local/share/mise`、`~/.config/mise`、`~/.dotnet`、`~/.nuget` を `permissions.additionalDirectories` と `sandbox.filesystem.allowRead` の両方に登録する。前者は Claude Code の作業フォルダーとして扱われ Edit / Write も許可する。後者は shell sandbox 内の読み取りを許可する
- Windows のみ、Visual Studio / Codex for Visual Studio のログ置き場を `permissions.additionalDirectories` に登録して承認を省く。パスは `.chezmoi.homeDir` から組み立てる
- Visual Studio のインスタンス ID を含む `VisualStudio/*/VSExtensions` は、`additionalDirectories` にワイルドカードを書かず、chezmoi の `glob` 関数で `chezmoi apply` 時に実在フォルダーへ展開する。新しいインスタンスが増えたら再度 `chezmoi apply` する
- `additionalDirectories` のフォルダーは読み取りだけでなく Edit / Write の対象にもなる

#### Claude Code の MCP サーバー登録

- `permissions.allow` の `mcp__microsoft-learn__microsoft_docs_search` は、MCP サーバー名が `microsoft-learn` であることに依存する。claude.ai のコネクタ経由だとサーバー名が UUID になり一致しないため、ユーザースコープのローカル登録に統一する
- 登録は `home/run_after_70-setup-claude-mcp.{sh,ps1}` が `chezmoi apply` のたびに冪等に行う。登録済みなら何もしない。`claude` が PATH にない場合は警告してスキップする
- 登録先の `~/.claude.json` はセッション状態も含むため、chezmoi では管理しない

### APM（AI エージェント設定）

- Copilot CLI の追加設定は別リポジトリで管理し、利用する7つのマーケットプレースを chezmoi 管理の `~/apm.yml` に宣言
- macOS / Linux では mise、Windows では mise の WinGet パッケージ管理で APM CLI を導入
- `chezmoi apply` / `chezmoi update` のたびに `run_after_60-update-apm-profile` が候補フォルダーへ `apm install --refresh` を実行し、取得・検証に成功した内容だけをユーザープロファイルへ反映
- Codex と Copilot が共有するスキルは `~/.agents/skills`、Claude Code のスキルは `~/.claude/skills` に実ファイルとして配置
- Copilot のエージェントなどは `~/.copilot/` 配下へ配置し、Visual Studio との互換性のため `~/.github/agents` にも実ファイルをコピー
- Copilot の MCP サーバーは `~/.copilot/mcp-config.json` のサーバー名単位で統合し、所有台帳により APM 管理分だけを更新
- 既存のリンクは処理成功後に実フォルダーへ移行する。候補作成や検証に失敗した場合は既存プロファイルを変更せず、未対応の出力・所有権のないファイルとの競合・不明なリンクがある場合は反映を中止
- 候補ルートに APM が作成する `.apm-local/` のインストール識別情報は検証後に反映対象から除外する。許可するのは `.gitignore` と `installation` のみで、未知の項目があれば反映を中止する。
- APM がマーケットプレース依存から出力するネイティブプラグイン（候補ルートの `.agents/plugins/`）は `~/.agents/plugins/` へ実ファイルとしてコピーし、所有台帳でハッシュ管理する。
- 候補の `.claude/settings.json` と `.github/copilot/settings.json` は、`~/.claude/settings.json` と `~/.copilot/settings.json` の `extraKnownMarketplaces` と `enabledPlugins` にキー単位で統合する。マーケットプレースの `source.path`（`./.agents/plugins`）は `~/.agents/plugins` の絶対パスへ書き換え、所有台帳に記録したキーだけを更新・削除する。これらのキーは chezmoi の `modify_settings.json` が管理しないため、`chezmoi apply` で消えない。
- 上記以外の未対応の出力は従来どおり反映を中止する。

### GitHub Actions（仕様変更ウォッチ）

- `lint.yml` とは別に、上流ツールの仕様変更候補を検知する定期ワークフローを分離
- 毎月 1 日・15 日に `chezmoi`、`mise`、`uv`、`APM`、Microsoft DSC / WinGet Configuration を監視
- 破壊的変更の可能性がある場合は GitHub Issue を自動作成し、対応履歴をリポジトリで追跡
- `lint.yml` では Linux / Windows の検証を分離し、`chezmoi` dry-run と `winget configure validate` を含める
- `main` への push で重要な検証 job が失敗した場合は GitHub Issue を自動作成または更新する

### GHAS Push Protection + gitleaks

- **多層防御**:
  1. `gitleaks` pre-commit フック（ローカルでコミット前にブロック）
  2. GHAS Push Protection（サーバー側でプッシュ前にブロック、パブリックリポジトリで無料）

---

## ディレクトリ構成の設計方針

```
dotfiles/
├── reference/windows/   # chezmoi 管理外の参照ファイル（DSC, Office ODT 等）
├── dot_config/          # → ~/.config/（chezmoi 管理）
├── private_dot_ssh/     # → ~/.ssh/（chezmoi 管理、パーミッション 600 自動設定。config.d/ は管理対象外）
├── run_once_before_*/   # chezmoi ブートストラップ（依存ツールのインストール）
├── run_once_after_*/    # chezmoi ブートストラップ（ツール設定の後処理）
└── docs/                # 日本語ドキュメント
```

---

## chezmoi 変数一覧

| 変数 | 型 | 内容 |
|------|----|------|
| `.chezmoi.os` | string | `linux` / `darwin` / `windows` |
| `.isLinux` | bool | Linux（WSL含む） |
| `.isMac` | bool | macOS |
| `.isWindows` | bool | Windows |
| `.isWSL` | bool | WSL（kernel に `microsoft` を含む Linux） |
| `.isDevContainer` | bool | Dev Container / Codespaces 判定 |
| `.windowsUser` | string | WSL 初回セットアップ時に入力（1Password WSL 連携パス用） |

---

## 参照リポジトリとの主な差分

| 項目 | 参照リポジトリ（torumakabe/dotfiles） | 本リポジトリ |
|------|--------------------------------------|-------------|
| Copilot CLI 設定 | 同リポジトリ管理 | APM 別リポジトリ参照 |
| GitHub Codespaces | 対応 | 対応しない |
| 秘匿スキャン | gitleaks のみ | gitleaks + GHAS Push Protection |
| 依存関係自動更新 | 記載なし | Renovate Bot |
| エディタ設定 | 記載なし | VS Code / Rider / Visual Studio |
| Python ツール実行 | 記載なし | uv で管理 |

## .NET の判断変更履歴

| 日付 | 従来の方針 | 新方針 | 理由 | 承認 |
|---|---|---|---|---|
| 2026-10-26 | システム SDK・継承 PATH、複数 OS でのツールフック実行 | 固定 mise ルート、OS 別の更新担当、明示的なエージェント環境、SDK 10 専用ラッパー | 手動移行の設計レビュー。macos-dotnet-management_ja.md を参照 | ユーザーが設計を承認。実機移行は明示的なユーザー操作として実施 |
