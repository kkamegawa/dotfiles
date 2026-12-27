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

### AI エージェントのプラグイン（ネイティブマーケットプレース）

- 利用するマーケットプレースと有効にするプラグインは `home/.chezmoidata/agent-plugins.yaml` に一元宣言する。対象は tfsugjp/skills、microsoft/azure-skills、microsoft/win-dev-skills、dotnet/skills、microsoft/azure-sql-database-container、Azure/azure-functions-skills、nanaism/yomiyasu の7つを共通で使用する。GitHub Copilot CLI also installs eval from github/evals and pstack-ghcp from TsuyoshiUshio/pstack-ghcp. microsoft/skills は microsoft/azure-skills とプラグインが重複するため登録しない
- 各エントリはマーケットプレース名（各リポジトリの `marketplace.json` の `name`）、GitHub リポジトリ、有効にするプラグイン、対象ツール（`claude` / `copilot` / `codex`、省略時はすべて）、Codex 用の sparse checkout パス（`codexSparse`、任意）を持つ。Codex はマーケットプレースの clone を 30 秒で打ち切るため、dotnet/skills のような大きなリポジトリはマーケットプレース定義と使うプラグインのフォルダーだけを sparse checkout する。3つのツールはいずれも `.claude-plugin/marketplace.json` 形式のマーケットプレースを読める
- Claude Code: `modify_settings.json` が宣言を `extraKnownMarketplaces`（GitHub ソース）へ展開し、宣言したプラグインの `enabledPlugins` を未設定の場合だけ `true` にする（旧 APM の `apm-p-*` で `false` にしていた同名プラグインは `false` にする）。明示的な `true` / `false` は保持する。取得と更新は Claude Code 自身が行う。サードパーティのマーケットプレースは自動更新が既定で無効なため、宣言したものには `autoUpdate: true` を付け、セッション開始後のバックグラウンド更新の対象にする。`openai-codex` は sandbox の例外がインストール済みバージョンのパスに依存するため対象外とする。`claude plugin marketplace add` は設定の宣言と衝突するため使わない
- GitHub Copilot CLI と Codex: `run_after_60-sync-agent-plugins.{sh,ps1}` が `chezmoi apply` / `chezmoi update` のたびに各ツールの `plugin` CLI で登録・更新・インストールする
  - Copilot: 未登録のマーケットプレースは `copilot plugin marketplace add`、登録済みは `copilot plugin marketplace update` で更新する。プラグインは `copilot plugin list` でインストール済みなら `copilot plugin update <plugin>@<marketplace>`、未インストールなら `copilot plugin install <plugin>@<marketplace>` を実行する。Windows ではツールが同じ `chezmoi apply` の前段でインストールされた場合に備え、CLI を探す前に永続化された PATH を読み直す
  - Codex: `codex plugin marketplace add`（登録済みでも成功する。設定に記録のない古いスナップショットが残っていて「別のソースから追加済み」で失敗した場合は、宣言を正として `codex plugin marketplace remove` してから追加し直す）の後に `codex plugin marketplace upgrade` で更新し（Windowsでは起動中のCodexがディレクトリを掴んでいると `os error 5` で失敗するため、Windows版スクリプトは3回までリトライし、それでも失敗した場合はCodexを終了して再実行するよう警告する）、未インストールのプラグインだけ `codex plugin add <plugin>@<marketplace>` を実行する。インストール済みかは `~/.codex/plugins/cache/<marketplace>/<plugin>` の有無で判定する
  - CLI が PATH にないツールは警告してスキップする。個々の登録・インストールの失敗は警告して残りを続行し、最後に失敗件数を表示して終了コード 0 で終わる。1件の失敗で `chezmoi apply` 全体を止めない
- 宣言から外したマーケットプレースやプラグインは自動で削除しない。不要になったものは各ツールの `plugin` コマンドで削除する
- Copilot 向けの script-author 委任指示は `home/dot_copilot/instructions/script-author.instructions.md` で管理し、別リポジトリには依存しない
- 旧 APM 構成の後片付けとして、`run_once_after_65-remove-apm-profile.{sh,ps1}` が1回だけ、`~/.config/apm-profile/ownership.json` に記録されたファイルのうちハッシュが一致するものを削除し、`~/.config/apm-profile/` を削除する。ホーム配下でパスの途中にシンボリックリンクやジャンクションを含むファイルは削除しない。読み取りや削除に失敗したファイルがあれば台帳を残し、手動での再実行を促す。`apm-p-*` マーケットプレースとプラグインの設定は、Claude Code では `home/dot_claude/modify_settings.json`、Copilot CLI では `home/dot_copilot/modify_settings.json` が毎回取り除き（Copilot の設定ファイルで宣言されたマーケットプレースは `copilot plugin marketplace remove` では削除できないため）、`~/apm.yml` は `home/.chezmoiremove` で削除する

### GitHub Actions（仕様変更ウォッチ）

- `lint.yml` とは別に、上流ツールの仕様変更候補を検知する定期ワークフローを分離
- 毎月 1 日・15 日に `chezmoi`、`mise`、`uv`、Microsoft DSC / WinGet Configuration を監視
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
| Copilot CLI 設定 | 同リポジトリ管理 | 同リポジトリ管理（プラグインは各ツールのネイティブマーケットプレース） |
| GitHub Codespaces | 対応 | 対応しない |
| 秘匿スキャン | gitleaks のみ | gitleaks + GHAS Push Protection |
| 依存関係自動更新 | 記載なし | Renovate Bot |
| エディタ設定 | 記載なし | VS Code / Rider / Visual Studio |
| Python ツール実行 | 記載なし | uv で管理 |

## .NET の判断変更履歴

| 日付 | 従来の方針 | 新方針 | 理由 | 承認 |
|---|---|---|---|---|
| 2026-10-26 | システム SDK・継承 PATH、複数 OS でのツールフック実行 | 固定 mise ルート、OS 別の更新担当、明示的なエージェント環境、SDK 10 専用ラッパー | 手動移行の設計レビュー。macos-dotnet-management_ja.md を参照 | ユーザーが設計を承認。実機移行は明示的なユーザー操作として実施 |
