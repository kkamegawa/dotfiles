import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LEGACY_MARKETPLACE = /^apm(?:-p-[a-z0-9]+)?$/;

function isWithinOrEqual(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function normalizePath(candidate, home) {
  if (typeof candidate !== 'string' || candidate.trim() === '') return null;
  const expanded = candidate.startsWith('~')
    ? path.join(home, candidate.slice(1).replace(/^[\\/]+/, ''))
    : candidate;
  const absolute = path.resolve(home, expanded);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

export function isLegacyApmMarketplace(name, marketplace, home) {
  if (typeof name !== 'string' || !LEGACY_MARKETPLACE.test(name)) return false;
  const source = marketplace?.source;
  if (source?.source !== 'directory') return false;

  const sourcePath = normalizePath(source.path, home);
  if (!sourcePath) return false;

  const agentsPlugins = normalizePath(path.join(home, '.agents', 'plugins'), home);
  const apmProfile = normalizePath(path.join(home, '.config', 'apm-profile'), home);
  const isProfilePath = isWithinOrEqual(sourcePath, apmProfile);
  if (name === 'apm') return isProfilePath;
  return sourcePath === agentsPlugins || isProfilePath;
}

function readJson(filePath, description, warn) {
  if (!existsSync(filePath)) return {};
  try {
    const value = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('expected a JSON object');
    }
    return value;
  } catch (error) {
    warn(`Cannot read ${description}; skipped APM marketplace cleanup (${error.message}).`);
    return null;
  }
}

function runCli(cli, args, run, { configDir, cwd }) {
  let result;
  try {
    result = run(cli, args, {
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
      shell: false,
      cwd,
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    return { ok: false, detail: error.message };
  }
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || `exit code ${result.status}`;
    return { ok: false, detail };
  }
  return { ok: true, detail: '' };
}

function isInstalledByUser(records) {
  const values = Array.isArray(records) ? records : [records];
  return values.some((record) => record?.scope === 'user');
}

function hasNonUserPluginRecords(installedPlugins, marketplace) {
  return Object.entries(installedPlugins).some(([reference, records]) => {
    if (!reference.endsWith(`@${marketplace}`)) return false;
    const values = Array.isArray(records) ? records : [records];
    return values.some((record) => record?.scope !== 'user');
  });
}

function hasNonUserSettings(cwd, configDir, home) {
  const userSettings = new Set([
    path.resolve(configDir, 'settings.json'),
    path.resolve(home, '.claude', 'settings.json'),
  ]);
  let directory;
  try {
    directory = realpathSync.native(cwd);
  } catch {
    directory = path.resolve(cwd);
  }
  while (true) {
    for (const filename of ['settings.json', 'settings.local.json']) {
      const candidate = path.resolve(directory, '.claude', filename);
      if (!userSettings.has(candidate) && existsSync(candidate)) return true;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

function removeLegacyMarketplace(cli, marketplace, run, configDir, home, tempRoot, hasNonUserPlugins, warn) {
  const userResult = runCli(
    cli,
    ['plugin', 'marketplace', 'remove', marketplace, '--scope', 'user'],
    run,
    { configDir, cwd: home },
  );
  if (userResult.ok) return true;
  if (!/not declared in user settings/i.test(userResult.detail)) {
    warn(`Claude Code command failed (plugin marketplace remove ${marketplace} --scope user): ${userResult.detail}`);
    return false;
  }
  if (hasNonUserPlugins) {
    warn(`Skipped all-scope removal of ${marketplace} because non-user plugin installs remain.`);
    return false;
  }

  let safeCwd;
  try {
    safeCwd = mkdtempSync(path.join(tempRoot, 'dotfiles-claude-apm-'));
    if (hasNonUserSettings(safeCwd, configDir, home)) {
      warn('Skipped all-scope marketplace removal because non-user Claude Code settings exist in the isolated working-directory ancestry.');
      return false;
    }
    const fallback = runCli(
      cli,
      ['plugin', 'marketplace', 'remove', marketplace],
      run,
      { configDir, cwd: safeCwd },
    );
    if (fallback.ok) return true;
    warn(`Claude Code command failed (plugin marketplace remove ${marketplace}): ${fallback.detail}`);
    return false;
  } catch (error) {
    warn(`Cannot create an isolated working directory for Claude Code marketplace removal: ${error.message}`);
    return false;
  } finally {
    if (safeCwd) {
      try {
        rmSync(safeCwd, { recursive: true, force: true });
      } catch (error) {
        warn(`Cannot remove the isolated Claude Code working directory: ${error.message}`);
      }
    }
  }
}

export function retireApmMarketplaces({
  cli,
  home = os.homedir(),
  configDir = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
  tempRoot = os.tmpdir(),
  run = spawnSync,
  warn = (message) => console.error(`Warning: ${message}`),
  output = (message) => console.log(message),
} = {}) {
  if (!cli) {
    warn('Claude Code CLI was not found; skipped APM marketplace cleanup.');
    return { removed: [], failed: [] };
  }

  const pluginsDir = path.join(configDir, 'plugins');
  const knownPath = path.join(pluginsDir, 'known_marketplaces.json');
  const installedPath = path.join(pluginsDir, 'installed_plugins.json');
  const known = readJson(knownPath, 'Claude Code marketplace registry', warn);
  if (known === null) return { removed: [], failed: ['marketplace-registry'] };
  const installed = readJson(installedPath, 'Claude Code installed plugin registry', warn);
  if (installed === null) return { removed: [], failed: ['installed-plugin-registry'] };

  const oldMarketplaces = Object.entries(known)
    .filter(([name, marketplace]) => isLegacyApmMarketplace(name, marketplace, home))
    .map(([name]) => name);
  const installedPlugins = installed.plugins && typeof installed.plugins === 'object'
    ? installed.plugins
    : {};
  const removed = [];
  const failed = [];

  for (const marketplace of oldMarketplaces) {
    const refs = Object.entries(installedPlugins)
      .filter(([reference, records]) => reference.endsWith(`@${marketplace}`)
        && isInstalledByUser(records))
      .map(([reference]) => reference);

    let canRemoveMarketplace = true;
    for (const reference of refs) {
      const result = runCli(
        cli,
        ['plugin', 'uninstall', reference, '--scope', 'user', '--keep-data'],
        run,
        { configDir, cwd: home },
      );
      if (!result.ok) {
        warn(`Claude Code command failed (plugin uninstall ${reference} --scope user): ${result.detail}`);
        canRemoveMarketplace = false;
        failed.push(reference);
      } else {
        output(`Removed legacy Claude Code plugin ${reference}.`);
      }
    }
    if (!canRemoveMarketplace) continue;

    if (removeLegacyMarketplace(
      cli,
      marketplace,
      run,
      configDir,
      home,
      tempRoot,
      hasNonUserPluginRecords(installedPlugins, marketplace),
      warn,
    )) {
      output(`Removed legacy Claude Code marketplace ${marketplace}.`);
      removed.push(marketplace);
    } else {
      failed.push(marketplace);
    }
  }
  return { removed, failed };
}

function main() {
  const cli = process.argv[2];
  const result = retireApmMarketplaces({ cli });
  if (result.failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
