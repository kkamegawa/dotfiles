# Machine-local SSH hosts

[日本語版](ssh-config_ja.md)

The managed template `home/private_dot_ssh/config.tmpl` starts with:

```text
Include config.d/*.conf
```

Each machine keeps its internal host definitions in `~/.ssh/config.d/*.conf`. chezmoi does not manage those files.

## Why

- Internal host definitions stay out of the repository.
- Editing the local files never triggers the chezmoi overwrite prompt.
- Editing `~/.ssh/config` directly, by hand or with a tool such as an editor's "add SSH host" command, does trigger the prompt on the next `chezmoi apply`, and answering `overwrite` discards those edits. Point such tools at a file under `~/.ssh/config.d/`. If a tool passes that file to `ssh` as the only configuration file, the shared defaults do not apply to that tool's connections.

## Local file example

For example, `~/.ssh/config.d/internal.conf`:

```text
Host <internal-host>
  HostName <ip-address>
  User <user>
```

## How the settings are resolved

- OpenSSH uses the first value it obtains for each option. `Include` comes first, so local values win over the shared defaults, including the 1Password `Host *` block on macOS, Linux, and WSL.
- Precedence applies per option. Options that a local block leaves unset still come from the shared `Host *` blocks. Some options, such as `IdentityFile`, accumulate instead of being replaced.
- Included files are read in lexical order, so an earlier file name wins.
- Merge duplicate `Host` blocks into one. Otherwise, repeated options in the later block have no effect.
- Start each file with a `Host` line. Options written before it apply to every host.
- The `.conf` suffix is required. Files without it are not read.
- An `Include` pattern that matches no files is silently ignored, so machines without local files need no extra setup.
- WSL and Windows have separate `~/.ssh` directories. Set up each one.

## Set up a machine

Follow this order on every machine. `chezmoi apply` replaces `~/.ssh/config`, so move local settings out of it **before** the first apply. A plain `chezmoi update` also applies; to fetch the latest source without applying it, run:

macOS, Linux, and WSL (sh):

```sh
chezmoi update --apply=false
```

Windows (PowerShell 7):

```powershell
chezmoi update --apply=false
```

### 1. Create the directory and a local file

These commands keep the content of an existing file.

macOS, Linux, and WSL (sh):

```sh
mkdir -p ~/.ssh/config.d &&
  touch ~/.ssh/config.d/internal.conf &&
  chmod 700 ~/.ssh ~/.ssh/config.d &&
  chmod 600 ~/.ssh/config.d/internal.conf
```

Windows (PowerShell 7):

```powershell
$configDir = Join-Path $HOME '.ssh\config.d'
$localConfig = Join-Path $configDir 'internal.conf'
New-Item -ItemType Directory -Path $configDir -Force -ErrorAction Stop | Out-Null
if (-not (Test-Path -LiteralPath $localConfig)) {
    New-Item -ItemType File -Path $localConfig -ErrorAction Stop | Out-Null
}
```

### 2. Back up the current configuration

Keep the backup outside `config.d`. An existing backup is not overwritten; if the command reports one, check it or choose another name before you continue.

macOS, Linux, and WSL (sh):

```sh
if [ -e ~/.ssh/config.pre-include ]; then
  echo "Backup already exists: ~/.ssh/config.pre-include" >&2
elif [ -f ~/.ssh/config ]; then
  cp -p ~/.ssh/config ~/.ssh/config.pre-include
fi
```

Windows (PowerShell 7):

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

### 3. Move the local settings

In a text editor, move every machine-local setting from `~/.ssh/config` to `~/.ssh/config.d/internal.conf`: `Host` and `Match` blocks, global options, and `Include` lines. The apply discards anything left behind. Keep the original order. An `Include` line inside a `Host` or `Match` block stays in that block, because moving it changes which connections it applies to. Only global options and global `Include` lines (those before the first `Host` or `Match` line) go under a `Host *` line. Save the file as UTF-8 without BOM.

### 4. Review and apply

Review the difference first. Every local setting that the apply removes from `~/.ssh/config` must already be in `config.d`.

macOS, Linux, and WSL (sh):

```sh
chezmoi diff ~/.ssh/config
```

Windows (PowerShell 7):

```powershell
chezmoi diff "$HOME\.ssh\config"
```

Then apply only this file.

macOS, Linux, and WSL (sh):

```sh
chezmoi apply ~/.ssh/config
```

Windows (PowerShell 7):

```powershell
chezmoi apply "$HOME\.ssh\config"
```

The first apply may prompt once because the target differs from what chezmoi last wrote. Answer `overwrite` only after the local settings have been moved.

### 5. Verify

`ssh -G` prints the resolved configuration without connecting. Check `hostname`, `user`, and `identityfile` for each local host. The final `chezmoi diff` must print nothing.

macOS, Linux, and WSL (sh):

```sh
ssh -G "<internal-host>"
chezmoi diff ~/.ssh/config
```

Windows (PowerShell 7):

```powershell
ssh -G "<internal-host>"
chezmoi diff "$HOME\.ssh\config"
```

## Permissions

### macOS, Linux, and WSL

The directory needs mode `700` and the files need mode `600`.

```sh
chmod 700 ~/.ssh/config.d
chmod 600 ~/.ssh/config.d/*.conf
```

### Windows

Windows OpenSSH checks the file owner and ACL. New files under `~/.ssh` should inherit their permissions from it. Check the ACLs; inherited entries are marked `(I)`, and no other regular user should have access.

```powershell
icacls "$HOME\.ssh"
icacls "$HOME\.ssh\config.d"
icacls "$HOME\.ssh\config.d\internal.conf"
```

To check the owner:

```powershell
(Get-Acl -LiteralPath "$HOME\.ssh\config.d\internal.conf").Owner
```

Only if a file has unwanted explicit entries, you can replace its ACL with the inherited one:

```powershell
icacls "$HOME\.ssh\config.d\internal.conf" /reset
```
