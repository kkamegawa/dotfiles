# AI コーディングエージェント設定の所有権

`~/.codex/config.toml` と `~/.claude/settings.json` は、このリポジトリとアプリ自身の両方が書き込みます。そのためリポジトリはどちらもファイル全体を所有しません。リポジトリが持つのは**管理キー**の集合だけで、`chezmoi apply` のたびに実ファイルへマージします。それ以外のキーは、ローカルのアプリが書いたままです。Codex、Claude Code、GitHub Copilot CLI のエージェント定義は、各ツール固有の形式で別ファイルとして配布します。

## 所有権モデル

Codex と Copilot CLI の共通フックも管理します。Codex は既存 config.toml の
inline hooks、Copilot は `~/.copilot/hooks/dotfiles.json` に追加し、外部ハンドラーや
別イベントを保持します。[共通フックの対応範囲と制限](ai-client-hooks_ja.md) を参照してください。

| 層 | 内容 | 所有者 |
| --- | --- | --- |
| common | OS 非依存の共通設定（サブエージェント、モデル、承認方針、許可ドメイン） | リポジトリ |
| os overlay | Windows / macOS / Linux 固有（パス、sandbox、notify、権限リスト） | リポジトリ |
| local | アプリが書き換える値: プラグイン、プロジェクト trust、アプリのバージョン値、注入されたフック | ローカルマシン |

local 層にリポジトリは書き込みません。キーがリポジトリのものになるのは、管理断片に書かれたときだけです。


## macOS の .NET 実行環境

Darwin overlay は shell_environment_policy.set に、絶対パスの管理対象 PATH と DOTNET_ROOT・アーキテクチャ別ルートを追加します。allow_login_shell=false、既存の DOTNET_CLI_HOME・NuGet キャッシュ、モデル・認証、機密変数の除外は維持します。値は chezmoi で展開し、set 表の $PATH のような文字列をシェル展開の仕組みとしては使いません。

macOS のリポジトリ所有 C# フックは .NET 10 ラッパーの絶対パスを呼びます。専用 global.json・cwd によってプロジェクトの SDK 固定の影響を避け、フックの入出力を保持します。SDK 導入はユーザーが sandbox 外で実行する移行・chezmoi の担当です。エージェントが SDK や公式ドキュメントを参照できるよう、.NET SDK・GitHub リリースアセット・Microsoft の配布元とドキュメントのホストを `sandbox.network.allowedDomains` に追加しています（後述の「ダウンロードと sandbox のフォールバック」を参照）。[macOS .NET 管理](macos-dotnet-management_ja.md) を参照してください。

## 方式

各ファイルは chezmoi の `modify_` テンプレート（本文に `chezmoi:modify-template` マーカーを含み、`.tmpl` 拡張子を付けないファイル）で生成します。chezmoi は現在のターゲットを `.chezmoi.stdin` としてテンプレートに渡します。テンプレートはそれを解析し、管理断片をマージして結果を出力します。

- インタープリタ、Python、uv は不要です。同じソースが Windows、macOS、Linux/WSL、Dev Container で動きます。
- `modify_` のターゲットには「前回書き込んだ後に変更された」という確認が出ないため、アプリがファイルを書き換えても `chezmoi apply` は壊れません。
- `chezmoi diff` と `chezmoi apply --dry-run` でマージ結果を確認できます。

| ソース | ターゲット |
| --- | --- |
| `home/dot_codex/modify_private_config.toml` | `~/.codex/config.toml` |
| `home/dot_claude/modify_settings.json` | `~/.claude/settings.json` |
| `home/.chezmoitemplates/codex/{common,darwin,linux,windows}.toml` | Codex の管理断片 |
| `home/.chezmoitemplates/claude/{common,unix,windows}.json` | Claude の管理断片 |
| `home/.chezmoitemplates/merge/deep` | 配列の和集合パスを持つ共通のディープマージテンプレート |
| `home/.chezmoitemplates/{codex,claude}/paths` | 共通のパス補助（ホーム、キャッシュルート、Claude ホーム） |
| `home/.chezmoitemplates/script-author/instructions` | 各ツールのエージェント形式へ展開する共通指示 |
| `home/dot_codex/agents/script-author.toml.tmpl` | `~/.codex/agents/script-author.toml` |
| `home/dot_claude/agents/script-author.md.tmpl` | `~/.claude/agents/script-author.md` |
| `home/dot_copilot/agents/script-author.agent.md.tmpl` | `~/.copilot/agents/script-author.agent.md` |

断片は common を先に適用し、続けて `.chezmoi.os` に対応する overlay を適用します。衝突したときは overlay が優先されます。

## マージ規則

- テーブルとスカラー: 管理値がローカル値を上書きします。管理外のキーは保持されます。
- 配列: 管理値で置換します。ただし下記の和集合パスでは、管理側の要素は必ず存在し、ローカルの追加要素は残ります。
- リポジトリ所有の Claude フック: コマンドが Claude ホーム配下のリポジトリ用フックディレクトリを参照するエントリは、リポジトリ所有です。削除して断片から再追加するので、編集しても重複が残りません。それ以外のフックエントリ（他のツールが注入したものなど）は保持されます。
- ターゲットが空または存在しない場合は、空のドキュメントとして扱います。
- ターゲットを解析できない場合はテンプレートが失敗し、`chezmoi apply` はエラーで止まります。ファイルは上書きされません。

結果は再シリアライズされるため、ターゲット内のコメントは消え、テーブルはインデントし直され、キーは並べ替えられます。これはテンプレート方式の既知のコストです。

和集合の配列からリポジトリ側で項目を削除しても、すでにその項目を持つマシンからは削除されません。手動で削除するか、一時的に置換パスの管理キーへ移してください。

## キー分類

### Codex（`config.toml`）

| 管理（リポジトリ） | ローカル（アプリ所有） |
| --- | --- |
| `approval_policy`、`approvals_reviewer`、`default_permissions`、`allow_login_shell`、`model`、`model_reasoning_effort`、`web_search` | `mcp_servers.node_repl` とその `env`（`BROWSER_USE_*`、`NODE_REPL_*`、`CODEX_*`、`SKY_*`） |
| `notify`（macOS のみ） | `marketplaces.*` |
| `permissions.*`、`features.*`、`shell_environment_policy.*`、`windows.sandbox`（Windows のみ） | `plugins.*` |
| `agents.*`、`desktop.*`、`mcp_servers.learn_mcp`、`mcp_servers.claude_review` (`review_diff` only) | `projects.*` |

Codex に和集合パスはなく、配列はすべて置換です。

The repository manages the `mcp_servers.claude_review` command, arguments, environment, and enabled tool as one unit. `mcp_servers.node_repl` and its `env` (`BROWSER_USE_*`, `NODE_REPL_*`, `CODEX_*`, `SKY_*`) remain app-owned.

### Claude Code（`settings.json`）

| 管理（リポジトリ） | ローカル |
| --- | --- |
| `model`、`advisorModel`、`effortLevel`、`env`、`language`、`cleanupPeriodDays`、`subagentPromptCacheTtl`、`attribution`、通知フラグ、`enableWorkflows` | `enabledPlugins` |
| `permissions`、`sandbox`、`autoMode`、`statusLine`、`extraKnownMarketplaces` | リポジトリ所有でないフックエントリ |
| リポジトリのフックスクリプトに対する `hooks` エントリ | アプリが追加するその他のキー |

和集合パス: `permissions.allow`、`permissions.ask`、`permissions.deny`、`permissions.additionalDirectories`、`sandbox.network.allowedDomains`、`sandbox.filesystem.allowWrite`、`sandbox.excludedCommands`、および各 `hooks.<event>` 配列。

`autoMode` は auto モードの分類器が読む自然言語のルールです（`environment`、`allow`）。各配列は先頭に `"$defaults"` を置いて組み込みルールを残し、リポジトリ側のエントリを後ろに追加します。配列は和集合ではなく置換で、`~/.claude/settings.json` の `autoMode` はリポジトリが所有します。プロジェクトの `.claude/settings*.json` の `autoMode` は Claude Code が読み込みません。`environment` には信頼する GitHub owner（`kkamegawa`、`tfsugjp`）、信頼するパッケージレジストリ、ローカル開発サーバーを書きます。`allow` にはプロジェクトのビルド・テスト・整形・復元・実行、作業フォルダー外の読み取り（秘密情報を除く）、現在のリポジトリの feature branch への通常の push を書きます。`permissions.allow` の許可ルールは自然言語ではなく権限ルール構文で書き、この 2 つを混同しません。

OS の差分は overlay にあります。Windows overlay は `permissions.allow` に PowerShell ツール向けの `PowerShell(...)` ルールを置きます。許可するのは、読み取り専用のコマンドと、ローカルの通常の git 操作（`add`、`commit`、`push`、`fetch`、`pull`、読み取りのみの `branch` と `stash`）、ビルドとテストだけです。`gh` の変更系、`git switch`、フラグで挙動が変わる `branch` や `stash` は、PowerShell の権限マッチが大文字小文字を区別せず（`-d` と `-D`、`-c` と `-C` を区別できない）、フラグの位置も固定できないため、許可せず auto モードの分類器に任せます。`permissions.deny` は強制 push（フラグをリモートや refspec の前後どちらに書いても、`+refspec` も）、`reset --hard`、`clean -f`、`rebase`、`filter-branch`、再帰削除（`Remove-Item` の `-r*` を位置を問わず）、環境変数の読み取り（`Env:`）、資格情報ファイルの読み取りを拒否します。`autoMode.classifyAllShell` は有効にしません。有効にすると auto モード中の Bash / PowerShell の許可ルールがすべて止まり、許可リストの効果がなくなるためです。ネイティブ Windows では Claude Code の sandbox が使えない（`/sandbox` は macOS、Linux、WSL2 のみ対応）ため、Windows では `sandbox.allowUnsandboxedCommands: true` により通常の許可フローで実行され、許可リストと `autoMode` が承認頻度を決めます。`Bash(...)` ルールは PowerShell ツールには適用されません。Unix overlay は POSIX の同等コマンドを使います。フックのパスは `.chezmoi.homeDir` から組み立て、バックスラッシュをスラッシュに置換します。

Windows overlay は、ユーザープロファイル内の NuGet global packages（`~/.nuget/packages`）、.NET global tools（`~/.dotnet/tools`）、NuGet HTTP cache（`~/AppData/Local/NuGet/v3-cache`）を `permissions.additionalDirectories` に追加します。既存の Visual Studio / Codex for Visual Studio のログと `VSExtensions` に加え、Visual Studio インスタンスごとの `Settings` と `Extensions` を chezmoi の `glob` で apply 時に展開します。Visual Studio の新しいインスタンスをインストールした後は、もう一度 apply してください。`additionalDirectories` は書き込みも許可するため、これらの開発データへの書き込み権限が加わります。Microsoftの資料: [NuGet global packages と HTTP cache](https://learn.microsoft.com/nuget/consume-packages/managing-the-global-packages-and-cache-folders)、[.NET global tools の保存場所](https://learn.microsoft.com/dotnet/core/tools/dotnet-tool-install#installation-locations)、[Visual Studio ユーザー設定](https://learn.microsoft.com/visualstudio/ide/personalizing-the-visual-studio-ide?view=visualstudio)、[ユーザー単位の Visual Studio 拡張機能](https://learn.microsoft.com/visualstudio/ide/finding-and-using-visual-studio-extensions?view=visualstudio#manage-extensions)。確認日: 2026-11-02。

macOS overlay は `~/.local/share/mise`、`~/.config/mise`、`~/.dotnet`、`~/.nuget` を `permissions.additionalDirectories` と `sandbox.filesystem.allowRead` の両方に追加します。`additionalDirectories` は Claude Code の作業フォルダーとして扱われるため、Claude のファイルツールで読み書きできます。`allowRead` は shell sandbox 内のコマンドに読み取りを許可します。前者は書き込みも許可するため、必要な場所だけに限定します。

MCP サーバー名はツール名に含まれる（`permissions.allow` の `mcp__microsoft-learn__*`）ため、サーバーはその名前で登録する必要があります。`~/.claude.json` はセッション状態を含むため、このリポジトリでは管理しません。`home/run_after_70-setup-claude-mcp.{sh,ps1}` が、ユーザースコープの `microsoft-learn` サーバーが未登録なら `chezmoi apply` のたびに登録し、`claude` が PATH にない場合はスキップします。

プラグインのマーケットプレースは `home/.chezmoidata/agent-plugins.yaml` で宣言します。Claude Code では、宣言したマーケットプレースを `extraKnownMarketplaces` にリポジトリ所有として `autoUpdate: true` 付きで展開し、宣言したプラグインの `enabledPlugins` は未設定のときだけ `true` を入れます（`enabledPlugins` の値はローカル所有のまま）。旧 APM が登録した `apm-p-*` のマーケットプレースとプラグインのキーは取り除きます。Copilot CLI と Codex は `run_after_60-sync-agent-plugins.{sh,ps1}` が各ツールの `plugin` CLI で登録するため、Codex の `marketplaces.*` と `plugins.*` は引き続きアプリ所有です。

### sandbox 外で実行する git / gh

認証情報マネージャー（キーチェーン、GUI）と `gh` の TLS 信頼ストアは sandbox 内で遮断され、.NET は固定の作業ディレクトリ `/tmp/.dotnet/shm` を必要とします。Claude Code と Codex の両方で次のように緩めます。

| ツール | 通信する git と `gh` を sandbox 外で実行 | `/tmp/.dotnet` を書き込み可能に |
| --- | --- | --- |
| Claude Code | `sandbox.excludedCommands`: `gh *`、`git push/fetch/pull/clone/ls-remote *`（common フラグメント） | `sandbox.filesystem.allowWrite`（Unix オーバーレイ） |
| Codex | `home/dot_codex/rules/dotfiles.rules`（`decision = "allow"` の `prefix_rule`。`config.toml` に同等の項目はありません） | `permissions.dotnet-dev.filesystem`（darwin / linux フラグメント） |

除外されたコマンドは sandbox の制限なしで動きます。`git commit` や `git status` などローカルだけの操作は対象外です。force push は Codex では確認を求め、Claude Code では拒否されます。

### ダウンロードと sandbox のフォールバック

Claude Code の common フラグメントは次のように設定します。

- `sandbox.allowUnsandboxedCommands: true`: sandbox が使えない環境（ネイティブ Windows）でも、コマンドを通常の許可フローで実行します。`false` では PowerShell ツールがすべて拒否されます。`failIfUnavailable: false` だけでは回避できません。`permissions.deny` に残した破壊的操作は引き続き拒否されます。
- `sandbox.excludedCommands` の `az *`: macOS の sandbox 内では `az` が Keychain / MSAL のトークンキャッシュに届かないため、sandbox 外で実行します。
- `sandbox.network.allowedDomains`: `builds.dotnet.microsoft.com`、`ci.dot.net`、`release-assets.githubusercontent.com`、`github-releases.githubusercontent.com`、`download.visualstudio.microsoft.com`、`learn.microsoft.com`、`packages.microsoft.com` を追加しています。
- `permissions.ask`: `curl` / `wget`（Bash と PowerShell）、`Invoke-WebRequest`、`Invoke-RestMethod` は毎回確認します。deny では確認ダイアログが出ずに拒否されるため、ask にしています。

`permissions.deny` は和集合パスのため、以前の deny に入っていたこの 6 ルールは `modify_settings.json` が適用時に完全一致で取り除きます（残っていると deny が ask より優先されます）。`gh api repos/*` は `-X POST` / `-X DELETE` にも一致するため、`permissions.allow` には入れません。

## Reciprocal review

The `claude_review` Codex MCP server accepts a diff and optional relevant context. It does not read the worktree. The launcher runs Claude Code in a temporary working directory with `--safe-mode`, no session persistence, no tools, strict MCP configuration, Sonnet at medium effort, one turn, and JSON output. Combined input is limited to 128 KiB and the review to 240 seconds. Claude CLI errors and non-success JSON results are returned as tool errors.

In Codex, ask for a review with the `claude_review.review_diff` tool and provide the target diff plus only the source context needed for review. Executable paths are resolved when chezmoi renders the configuration. The server is disabled if absolute Node and Claude CLI paths cannot be resolved. The `DOTFILES_CODEX_FROM_CLAUDE` marker prevents a nested Claude review when Codex was started by the official plugin.

For initial setup, install the official user-scope `codex@openai-codex` plugin from Claude Code’s `/plugin` interface. Enable it there if you previously disabled it. Use chezmoi to apply `~/.codex/config.toml`, `~/.claude/settings.json`, and `~/.local/share/dotfiles/claude-review/server.mjs`, then restart both clients. When the `enabledPlugins` key is absent, apply defaults it to `true` whether or not the plugin is installed. An explicit `false` remains in effect. When the plugin is enabled and a valid user-scope installation is present, its versioned `scripts` directory is added to `permissions.additionalDirectories` so Claude can run the companion command from its working directory. An exact `Edit(<scripts-path>/**)` deny protects that directory. Unix adds the same directory to `sandbox.filesystem.denyWrite`.

Use `/codex:review --wait` for a blocking review and `/codex:review --background` for a background review. Use `/codex:status`, `/codex:result`, and `/codex:cancel` to manage a background job. After updating the official plugin, run chezmoi apply for the same three targets so stale repository-owned sandbox exceptions are replaced, then restart Claude Code. The versioned directory permissions and shell exceptions are removed and replaced on plugin update or opt-out, while unrelated entries are preserved. On Windows, macOS, and Linux, Bash permission rules allow the installed plugin version’s `codex-companion.mjs` review, adversarial-review, status, result, and cancel commands. The rules do not auto-approve task. Unix sandbox exceptions cover the same commands. Windows skips those shell exceptions while keeping the scripts directory in `permissions.additionalDirectories` and its exact `Edit` deny. On Windows, use native Windows Git Bash for the official plugin review and job lifecycle commands.

When no valid user-scope plugin installation exists, apply adds no versioned plugin directory permissions or shell exceptions. The enabled setting remains true by default, so installing the plugin later and applying the configuration adds exceptions for the verified installed copy. The repository does not install or update the plugin. Manage it through Claude Code’s plugin interface.

## 運用

- 共通設定を追加・変更する: 断片を編集し、`chezmoi diff` と `chezmoi apply` を実行します。
- キーをアプリ所有にする: 断片に書かないだけです。ほかの作業は要りません。
- キーを local から管理へ移す: 断片に追加します。次回の apply でローカル値が上書きされます。
- 移行後の最初の apply: ファイルが一度再シリアライズされます（コメントは消え、キーは並べ替えられます）。アプリ所有のキーは保持されます。

bash（macOS / Linux）:

```bash
chezmoi diff ~/.codex/config.toml
chezmoi apply ~/.codex/config.toml ~/.claude/settings.json
```

PowerShell 7:

```powershell
chezmoi diff ~/.codex/config.toml
chezmoi apply ~/.codex/config.toml ~/.claude/settings.json
```

## 検証

`scripts/tests` は、一時的な chezmoi のソース・宛先・状態にフィクスチャを置いてテンプレートを適用し、次を確認します: 管理キーの適用、アプリ所有キーの保持、和集合と置換の挙動、フックの所有権、2回目の apply での冪等性、不正な入力で失敗してもファイルが変わらないこと。`lint.yml` が Linux・Windows・macOS で実行し、隔離した移行・ラッパーのテストも含めます。

The cross-review tests cover an explicit plugin opt-out, missing-plugin configuration, stale sandbox exception removal, and MCP input/output restrictions and error handling with a mock Claude CLI.

## .NET の判断変更履歴

| 日付 | 従来の方針 | 新方針 | 理由 | 承認 |
|---|---|---|---|---|
| 2026-10-26 | システム SDK・継承 PATH、複数 OS でのツールフック実行 | 固定 mise ルート、OS 別の更新担当、明示的なエージェント環境、SDK 10 専用ラッパー | 手動移行の設計レビュー。macos-dotnet-management_ja.md を参照 | ユーザーが設計を承認。実機移行は明示的なユーザー操作として実施 |


## 共通スクリプト作成エージェント

スクリプト作成・変更の共通指示は `home/.chezmoitemplates/script-author/instructions` で管理し、Codex TOML、Claude Code Markdown、GitHub Copilot CLI Markdown の各形式へ展開します。ツール固有のメタデータは各定義ファイルに残します。共通の指示文からスクリプト作業をこのエージェントへ委任し、委任できない場合は親エージェントが同じ指示に従います。

ドキュメント内の実行例は、ユーザーまたは実行環境の指定がなければ Bash と PowerShell 7 の両方を用意します。Azure コマンド例は Azure CLI を使います。独立したスクリプトでは、実際の要件と既存プロジェクトの規約に合わせて shell と対象 OS を選び、本質的に OS 固有の処理に別実装を追加しません。複数の実装が同じ操作を行う場合、入力、出力、終了状態、エラー処理を揃えて同等性を検証します。選択した OS に合わせて引用符、パス、環境変数、ネイティブコマンドの失敗も確認します。実際に検証した OS とチェック、および未検証の環境を報告します。

エージェントは各ツールの個人用エージェントディレクトリへ配布します。Copilot CLI は `~/.copilot/agents/` を使い、chezmoi が実ファイルとして配置します。シンボリックリンクは使いません。

この配置は Codex（Subagents: `<CODEX_SUBAGENT_DOC_URL>`）、Claude Code（Sub-agents: `<CLAUDE_SUBAGENT_DOC_URL>`）、GitHub Copilot CLI（CLI configuration directory reference: `<COPILOT_CONFIG_DOC_URL>`）の製品別エージェント形式と配置先に従います（2026-11-01 確認）。

### 変更履歴

| 日付 | 従来の方針 | 新方針 | 理由 | 承認 |
|---|---|---|---|---|
| 2026-11-01 | Codex と Claude の設定所有権を記録し、エージェント指示では Bash と PowerShell 7 の両方を要求 | 共通の chezmoi 指示から Codex、Claude Code、Copilot CLI 向けの個人エージェントを生成し、Copilot の APM 管理リンク外に配置 | 各ツールのネイティブ形式と既存 APM 所有権を守りつつ、依頼されたツール間でクロスプラットフォームのスクリプト規則を共有する | 会話で実装計画と文書差分を承認 |
| 2026-11-03 | APM の skills と agents を `~/.config/apm/` からのリンクで共有 | APM の出力を候補フォルダーで検証してから `~/.agents/skills`、`~/.claude/`、Copilot のユーザーフォルダーへ実コピーし、`~/.github/agents` も実フォルダー化 | 各アプリのユーザープロファイルへ安全に配置し、chezmoi の更新時にマーケットプレースを更新する | 会話で計画・構成を承認 |
| 2026-11-24 | APM 0.38.0 がネイティブプラグインを `.agents/plugins` と相対パスのマーケットプレース登録で出力し、反映が中止された | プラグインを `~/.agents/plugins` へコピーし、`extraKnownMarketplaces` と `enabledPlugins` を絶対パスで Claude と Copilot のユーザー設定へ台帳付きマージ（Issue 140） | プロファイル全体で利用でき、chezmoi の管理キーと競合せず、未知の出力は引き続き安全側で中止する | 会話で設計を承認 |
| 2026-12-05 | APM で候補フォルダーへ取得し Python で反映していたが、1件の失敗で全体が中止され、多くのマーケットプレースが届いていなかった | APM を廃止し、`home/.chezmoidata/agent-plugins.yaml` の宣言を Claude Code は `settings.json` へ、Copilot CLI と Codex は各ツールの `plugin` CLI で登録（Issue 146） | 各ツールのネイティブなマーケットプレース機能に取得・更新を任せ、失敗をツール・プラグイン単位に閉じ込める | 会話で方針を承認 |
| 2026-11-16 | Codex and Claude Code could not safely pass review context across harnesses | Add a review-only Codex MCP server, default the official Codex plugin setting to enabled, and derive sandbox exceptions from its verified user-scope installation | Pass only explicit diff and context, constrain tool access, prevent nested reviews, and replace stale plugin-version sandbox exceptions | Implementation plan approved in chat |
| 2026-12-09 | `allowUnsandboxedCommands: false`, curl / wget / `Invoke-WebRequest` / `Invoke-RestMethod` denied, distribution hosts not allowed | Fall back to the normal permission flow when no sandbox is available, move the six download rules to ask and strip them from existing deny, run `az *` outside the sandbox, and allow the .NET and Microsoft distribution and docs hosts (Issue 151) | On native Windows the PowerShell tool was rejected entirely, and downloads were refused without a prompt | Plan approved in chat |
| 2026-12-27 | Claude Code のマーケットプレースは登録と有効化だけを宣言し、更新は既定値（サードパーティは自動更新なし）に任せていた | 宣言したマーケットプレースに `autoUpdate: true` を付ける。`openai-codex` は対象外（Issue 178） | Copilot CLI と Codex だけが更新され、Claude Code のプラグインが取得時のバージョンに留まっていた | 会話で方針を承認 |
