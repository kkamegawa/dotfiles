# マシン固有の SSH ホスト

[English](ssh-config.md)

管理対象テンプレート `home/private_dot_ssh/config.tmpl` は次の行で始まります。

```text
Include config.d/*.conf
```

各マシンの内部ホスト定義は `~/.ssh/config.d/*.conf` に置きます。これらのファイルは chezmoi の管理対象外です。

## 理由

- 内部ホストの定義をリポジトリに含めずに済みます。
- ローカルファイルを編集しても、chezmoi の上書き確認は表示されません。
- `~/.ssh/config` を直接編集すると、手作業でもツール（エディターの「SSH ホストを追加」コマンドなど）でも、次の `chezmoi apply` で上書き確認が表示されます。`overwrite` と回答すると、その編集内容は失われます。このようなツールの保存先には `~/.ssh/config.d/` 内のファイルを指定してください。ツールがそのファイルを唯一の設定ファイルとして `ssh` に渡す場合、そのツールの接続には共有の既定値が適用されません。

## ローカルファイルの例

`~/.ssh/config.d/internal.conf` の例:

```text
Host <internal-host>
  HostName <ip-address>
  User <user>
```

## 設定の解決方法

- OpenSSH は、各オプションについて最初に得た値を使います。`Include` が先頭にあるため、ローカルの値は共有の既定値より優先されます。macOS、Linux、WSL の 1Password 用 `Host *` ブロックに対しても同様です。
- 優先順位はオプション単位です。ローカルのブロックで指定していないオプションには、共有の `Host *` ブロックの値が使われます。`IdentityFile` のように、置き換えではなく追加されるオプションもあります。
- 読み込まれるファイルは辞書順に処理されるため、ファイル名が先のものが優先されます。
- 重複する `Host` ブロックは 1 つに統合してください。統合しないと、後のブロックで繰り返したオプションは効きません。
- 各ファイルは `Host` 行から始めてください。その前に書いたオプションはすべてのホストに適用されます。
- `.conf` 拡張子は必須です。拡張子のないファイルは読み込まれません。
- 一致するファイルがない `Include` は何も表示せずに無視されるため、ローカルファイルがないマシンでは追加の設定は不要です。
- WSL と Windows の `~/.ssh` は別のディレクトリです。それぞれで設定してください。

## マシンのセットアップ

すべてのマシンで次の順序に従ってください。`chezmoi apply` は `~/.ssh/config` を置き換えるため、最初の適用の**前に**ローカルの設定を移動します。オプションなしの `chezmoi update` も適用まで行います。適用せずに最新のソースを取得するには、次を実行します。

macOS、Linux、WSL（sh）:

```sh
chezmoi update --apply=false
```

Windows（PowerShell 7）:

```powershell
chezmoi update --apply=false
```

### 1. ディレクトリとローカルファイルを作成する

次のコマンドは、既存ファイルの内容を変更しません。

macOS、Linux、WSL（sh）:

```sh
mkdir -p ~/.ssh/config.d &&
  touch ~/.ssh/config.d/internal.conf &&
  chmod 700 ~/.ssh ~/.ssh/config.d &&
  chmod 600 ~/.ssh/config.d/internal.conf
```

Windows（PowerShell 7）:

```powershell
$configDir = Join-Path $HOME '.ssh\config.d'
$localConfig = Join-Path $configDir 'internal.conf'
New-Item -ItemType Directory -Path $configDir -Force -ErrorAction Stop | Out-Null
if (-not (Test-Path -LiteralPath $localConfig)) {
    New-Item -ItemType File -Path $localConfig -ErrorAction Stop | Out-Null
}
```

### 2. 現在の設定をバックアップする

バックアップは `config.d` の外に置きます。既存のバックアップは上書きしません。既存のバックアップが報告された場合は、内容を確認するか別の名前を選んでから先に進んでください。

macOS、Linux、WSL（sh）:

```sh
if [ -e ~/.ssh/config.pre-include ]; then
  echo "Backup already exists: ~/.ssh/config.pre-include" >&2
elif [ -f ~/.ssh/config ]; then
  cp -p ~/.ssh/config ~/.ssh/config.pre-include
fi
```

Windows（PowerShell 7）:

```powershell
$config = Join-Path $HOME '.ssh\config'
$backup = Join-Path $HOME '.ssh\config.pre-include'
if (Test-Path -LiteralPath $backup) {
    Write-Warning "Backup already exists: $backup"
}
elseif (Test-Path -LiteralPath $config -PathType Leaf) {
    Copy-Item -LiteralPath $config -Destination $backup -ErrorAction Stop
}
```

### 3. ローカルの設定を移動する

テキストエディターで、マシン固有の設定をすべて `~/.ssh/config` から `~/.ssh/config.d/internal.conf` に移動します。対象は `Host` ブロック、`Match` ブロック、グローバルオプション、`Include` 行です。残した内容は適用で破棄されます。元の順序を保ってください。`Host` または `Match` ブロック内の `Include` 行は、移動すると適用される接続が変わるため、そのブロック内に残します。`Host *` 行の下に置くのは、グローバルオプションとグローバルな `Include` 行（最初の `Host` または `Match` 行より前にあるもの）だけです。ファイルは BOM なしの UTF-8 で保存してください。

### 4. 差分を確認して適用する

先に差分を確認します。適用によって `~/.ssh/config` から削除されるローカルの設定は、すべて `config.d` に移動済みである必要があります。

macOS、Linux、WSL（sh）:

```sh
chezmoi diff ~/.ssh/config
```

Windows（PowerShell 7）:

```powershell
chezmoi diff "$HOME\.ssh\config"
```

次に、このファイルだけを適用します。

macOS、Linux、WSL（sh）:

```sh
chezmoi apply ~/.ssh/config
```

Windows（PowerShell 7）:

```powershell
chezmoi apply "$HOME\.ssh\config"
```

適用先の内容が chezmoi が最後に書き込んだ内容と異なるため、最初の適用では確認が 1 回表示されることがあります。ローカルの設定を移動した後にだけ `overwrite` と回答してください。

### 5. 確認する

`ssh -G` は接続せずに、解決後の設定を出力します。各ローカルホストの `hostname`、`user`、`identityfile` を確認してください。最後の `chezmoi diff` は何も出力しない状態になる必要があります。

macOS、Linux、WSL（sh）:

```sh
ssh -G "<internal-host>"
chezmoi diff ~/.ssh/config
```

Windows（PowerShell 7）:

```powershell
ssh -G "<internal-host>"
chezmoi diff "$HOME\.ssh\config"
```

## アクセス権

### macOS、Linux、WSL

ディレクトリはモード `700`、ファイルはモード `600` にする必要があります。

```sh
chmod 700 ~/.ssh/config.d
chmod 600 ~/.ssh/config.d/*.conf
```

### Windows

Windows の OpenSSH はファイルの所有者と ACL を検査します。`~/.ssh` に作成する新しいファイルは、親からアクセス権を継承する状態にしてください。ACL を確認します。継承されたエントリには `(I)` が付きます。ほかの一般ユーザーにアクセス権がない状態にしてください。

```powershell
icacls "$HOME\.ssh"
icacls "$HOME\.ssh\config.d"
icacls "$HOME\.ssh\config.d\internal.conf"
```

所有者を確認するには、次を実行します。

```powershell
(Get-Acl -LiteralPath "$HOME\.ssh\config.d\internal.conf").Owner
```

不要な明示的エントリがあるファイルに限り、ACL を継承されたものに置き換えることができます。

```powershell
icacls "$HOME\.ssh\config.d\internal.conf" /reset
```
