import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { retireApmMarketplaces } from './retire-apm.mjs';

function readObject(filePath, description, warn, { optional = false } = {}) {
  if (!existsSync(filePath)) {
    if (!optional) warn(`Cannot read ${description}; skipped Claude Code plugin sync because the file is missing.`);
    return optional ? {} : null;
  }
  try {
    const value = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('expected a JSON object');
    }
    return value;
  } catch (error) {
    warn(`Cannot read ${description}; skipped Claude Code plugin sync (${error.message}).`);
    return null;
  }
}

function readRegularSettings(filePath) {
  const before = lstatSync(filePath);
  if (before.isSymbolicLink()) throw new Error('settings.json is a symlink');
  if (!before.isFile()) throw new Error('settings.json is not a regular file');

  const noFollow = constants.O_NOFOLLOW || 0;
  const descriptor = openSync(filePath, constants.O_RDONLY | noFollow);
  try {
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error('settings.json changed while it was being opened');
    }
    const bytes = readFileSync(descriptor);
    const after = lstatSync(filePath);
    if (after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || bytes.length !== opened.size) {
      throw new Error('settings.json changed while it was being read');
    }
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('settings.json must contain a JSON object');
    }
    return {
      bytes,
      value,
      mode: before.mode & 0o7777,
      dev: opened.dev,
      ino: opened.ino,
      mtimeMs: opened.mtimeMs,
    };
  } finally {
    closeSync(descriptor);
  }
}

function isAllowedMarketplaceAddSettings(original, updated) {
  const expected = JSON.parse(JSON.stringify(original));
  const originalStatus = original.statusLine;
  const updatedStatus = updated.statusLine;
  if (originalStatus && typeof originalStatus === 'object' && !Array.isArray(originalStatus)) {
    for (const key of ['args', 'timeout']) {
      const hadOriginal = Object.hasOwn(originalStatus, key);
      const hasUpdated = updatedStatus && typeof updatedStatus === 'object'
        && !Array.isArray(updatedStatus) && Object.hasOwn(updatedStatus, key);
      if (hadOriginal && !hasUpdated) delete expected.statusLine[key];
    }
  }
  if (original.attribution === false
    && isDeepStrictEqual(updated.attribution, { commit: '', pr: '', sessionUrl: false })) {
    expected.attribution = { commit: '', pr: '', sessionUrl: false };
  }
  return isDeepStrictEqual(expected, updated);
}

function replaceSettingsIfUnchanged(filePath, currentSnapshot, originalSnapshot) {
  const directory = path.dirname(filePath);
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`,
  );
  let descriptor;
  let created = false;
  try {
    descriptor = openSync(temporaryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, originalSnapshot.mode);
    created = true;
    writeFileSync(descriptor, originalSnapshot.bytes);
    fchmodSync(descriptor, originalSnapshot.mode);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;

    const latest = readRegularSettings(filePath);
    if (!latest.bytes.equals(currentSnapshot.bytes)
      || latest.mode !== currentSnapshot.mode
      || latest.dev !== currentSnapshot.dev
      || latest.ino !== currentSnapshot.ino
      || latest.mtimeMs !== currentSnapshot.mtimeMs) {
      throw new Error('settings.json changed before the guarded restore');
    }
    renameSync(temporaryPath, filePath);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    if (created && existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }
}

function restoreMarketplaceAddSettings(filePath, before) {
  const after = readRegularSettings(filePath);
  if (after.bytes.equals(before.bytes)) return true;
  if (!isAllowedMarketplaceAddSettings(before.value, after.value)) {
    throw new Error('settings.json changed beyond Claude Code marketplace-add normalizations');
  }
  replaceSettingsIfUnchanged(filePath, after, before);
  return true;
}

function parseMarketplaceDeclarations(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.marketplaces)) {
    throw new Error('declarations must contain a marketplaces array');
  }
  const names = new Set();
  return value.marketplaces.map((marketplace, index) => {
    if (!marketplace || typeof marketplace !== 'object' || Array.isArray(marketplace)) {
      throw new Error(`marketplaces[${index}] must be an object`);
    }
    const { name, repo, plugins } = marketplace;
    if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(name)) {
      throw new Error(`marketplaces[${index}].name is invalid`);
    }
    if (names.has(name)) throw new Error(`marketplace ${name} is declared more than once`);
    names.add(name);
    if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new Error(`marketplaces[${index}].repo is invalid`);
    }
    if (!Array.isArray(plugins) || plugins.some((plugin) => typeof plugin !== 'string' || !/^[A-Za-z0-9._-]+$/.test(plugin))) {
      throw new Error(`marketplaces[${index}].plugins must contain valid plugin names`);
    }
    if (new Set(plugins).size !== plugins.length) {
      throw new Error(`marketplaces[${index}].plugins contains duplicate names`);
    }
    return { name, repo, plugins };
  });
}

function resultError(result) {
  if (result?.error) return result.error.message;
  if (result?.status !== 0) return result?.stderr?.trim() || `exit code ${result?.status}`;
  return null;
}

function sameRepo(source, repo) {
  return source?.source === 'github'
    && typeof source.repo === 'string'
    && source.repo.toLowerCase() === repo.toLowerCase();
}

function parseInstalledPlugins(stdout) {
  let value;
  try {
    value = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`claude plugin list --json returned invalid JSON (${error.message})`);
  }

  const records = Array.isArray(value) ? value : value?.plugins;
  if (!Array.isArray(records)) throw new Error('claude plugin list --json did not contain a plugins array');
  if (records.some((record) => !record || typeof record !== 'object'
    || typeof record.id !== 'string' || typeof record.scope !== 'string')) {
    throw new Error('claude plugin list --json contained an invalid plugin record');
  }
  return records;
}

export function syncClaudePlugins({
  declarations,
  configDir = path.join(os.homedir(), '.claude'),
  claudeCommand = 'claude',
  home = os.homedir(),
  runCli = spawnSync,
  warn = (message) => console.error(`Warning: ${message}`),
  output = (message) => console.log(message),
} = {}) {
  const failures = [];
  const updatedMarketplaces = [];
  const updatedPlugins = [];
  const skipped = [];
  if (!claudeCommand) {
    warn('Claude Code CLI was not found; skipped declared marketplace updates.');
    return { failures, updatedMarketplaces, updatedPlugins, skipped };
  }

  const runUserCli = (cli, args, options = {}) => {
    try {
      return runCli(cli, args, {
        ...options,
        cwd: options.cwd || home,
        env: { ...process.env, ...options.env, CLAUDE_CONFIG_DIR: configDir },
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      return { error, status: null, stdout: '', stderr: '' };
    }
  };

  let declaredMarketplaces;
  try {
    const value = typeof declarations === 'string'
      ? JSON.parse(readFileSync(declarations, 'utf8'))
      : declarations;
    declaredMarketplaces = parseMarketplaceDeclarations(value);
  } catch (error) {
    warn(`Cannot read Claude Code marketplace declarations; skipped plugin sync (${error.message}).`);
    failures.push('declarations');
    return { failures, updatedMarketplaces, updatedPlugins, skipped };
  }

  const retired = retireApmMarketplaces({
    cli: claudeCommand,
    home,
    configDir,
    run: runUserCli,
    warn,
    output,
  });
  if (retired.failed.length > 0) failures.push(...retired.failed.map((name) => `legacy:${name}`));

  const settingsPath = path.join(configDir, 'settings.json');
  const knownPath = path.join(configDir, 'plugins', 'known_marketplaces.json');
  const settings = readObject(settingsPath, 'Claude Code user settings', warn);
  if (!settings) {
    failures.push('settings');
    return { failures, updatedMarketplaces, updatedPlugins, skipped };
  }
  const known = readObject(knownPath, 'Claude Code user marketplace registry', warn, { optional: true });
  if (!known) {
    failures.push('marketplace registry');
    return { failures, updatedMarketplaces, updatedPlugins, skipped };
  }

  const userEnabled = settings.enabledPlugins && typeof settings.enabledPlugins === 'object'
    ? settings.enabledPlugins
    : {};
  const installedAtUserScope = new Set();
  for (const marketplace of declaredMarketplaces) {
    const setting = settings.extraKnownMarketplaces?.[marketplace.name];
    if (!sameRepo(setting?.source, marketplace.repo)) {
      const message = `Declared Claude Code marketplace ${marketplace.name} does not match the user settings source ${marketplace.repo}; left it unchanged.`;
      warn(message);
      failures.push(marketplace.name);
      continue;
    }

    const enabledPlugins = marketplace.plugins.filter((plugin) => userEnabled[`${plugin}@${marketplace.name}`] !== false);
    if (enabledPlugins.length === 0) {
      output(`Skipping disabled Claude Code marketplace: ${marketplace.name}`);
      skipped.push(marketplace.name);
      continue;
    }

    let registryEntry = known[marketplace.name];
    if (!registryEntry) {
      let beforeAdd;
      try {
        beforeAdd = readRegularSettings(settingsPath);
        if (!isDeepStrictEqual(beforeAdd.value, settings)) {
          throw new Error('settings.json changed after the user marketplace declarations were read');
        }
      } catch (error) {
        warn(`Cannot safely add Claude Code marketplace ${marketplace.name}: ${error.message}`);
        failures.push(marketplace.name);
        continue;
      }

      output(`==> Adding Claude Code marketplace: ${marketplace.name} (${marketplace.repo})`);
      const added = runUserCli(claudeCommand, [
        'plugin', 'marketplace', 'add', marketplace.repo, '--scope', 'user',
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
      const addError = resultError(added);
      try {
        restoreMarketplaceAddSettings(settingsPath, beforeAdd);
      } catch (error) {
        warn(`Could not safely restore Claude Code settings after adding ${marketplace.name}: ${error.message}`);
        failures.push(marketplace.name);
        continue;
      }
      if (addError) {
        warn(`Failed to register Claude Code marketplace ${marketplace.name}: ${addError}`);
        failures.push(marketplace.name);
        continue;
      }
      if (added.stdout) output(added.stdout.trimEnd());
      const refreshedKnown = readObject(knownPath, 'Claude Code user marketplace registry', warn);
      if (!refreshedKnown) {
        failures.push(marketplace.name);
        continue;
      }
      registryEntry = refreshedKnown[marketplace.name];
      if (!registryEntry) {
        warn(`Claude Code marketplace ${marketplace.name} was added but did not appear in the user registry; left it unchanged.`);
        failures.push(marketplace.name);
        continue;
      }
    }
    if (!sameRepo(registryEntry.source, marketplace.repo)) {
      const message = `Claude Code marketplace ${marketplace.name} is registered from another source; left it unchanged.`;
      warn(message);
      failures.push(marketplace.name);
      continue;
    }

    const newlyAdded = !known[marketplace.name];
    if (!newlyAdded) {
      output(`==> Updating Claude Code marketplace: ${marketplace.name}`);
      const updated = runUserCli(claudeCommand, ['plugin', 'marketplace', 'update', marketplace.name], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000,
      });
      const updateError = resultError(updated);
      if (updateError) {
        warn(`Failed to update Claude Code marketplace ${marketplace.name}: ${updateError}`);
        failures.push(marketplace.name);
        continue;
      }
      if (updated.stdout) output(updated.stdout.trimEnd());
    } else {
      output(`Registered Claude Code marketplace ${marketplace.name} from its declared source.`);
    }
    updatedMarketplaces.push(marketplace.name);
    for (const plugin of enabledPlugins) {
      const reference = `${plugin}@${marketplace.name}`;
      installedAtUserScope.add(reference);
    }
  }

  if (installedAtUserScope.size === 0) {
    return { failures, updatedMarketplaces, updatedPlugins, skipped };
  }

  const listing = runUserCli(claudeCommand, ['plugin', 'list', '--json'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000,
  });
  const listingError = resultError(listing);
  if (listingError) {
    warn(`Failed to list installed Claude Code plugins: ${listingError}`);
    failures.push('plugin list');
    return { failures, updatedMarketplaces, updatedPlugins, skipped };
  }

  let installedPlugins;
  try {
    installedPlugins = parseInstalledPlugins(listing.stdout);
  } catch (error) {
    warn(error.message);
    failures.push('plugin list');
    return { failures, updatedMarketplaces, updatedPlugins, skipped };
  }
  const userInstalled = new Set(installedPlugins
    .filter((plugin) => plugin.scope === 'user' && plugin.enabled !== false)
    .map((plugin) => plugin.id));

  for (const reference of installedAtUserScope) {
    if (!userInstalled.has(reference)) {
      output(`Skipping Claude Code plugin ${reference}; no enabled user-scope installation was found.`);
      skipped.push(reference);
      continue;
    }
    output(`==> Updating Claude Code plugin: ${reference}`);
    const updated = runUserCli(claudeCommand, ['plugin', 'update', '--scope', 'user', reference], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000,
    });
    const updateError = resultError(updated);
    if (updateError) {
      warn(`Failed to update Claude Code plugin ${reference}: ${updateError}`);
      failures.push(reference);
      continue;
    }
    if (updated.stdout) output(updated.stdout.trimEnd());
    updatedPlugins.push(reference);
  }
  return { failures, updatedMarketplaces, updatedPlugins, skipped };
}

function main() {
  const [declarations, claudeCommand] = process.argv.slice(2);
  if (!declarations || !claudeCommand) {
    console.error('Usage: node sync.mjs <declarations.json> <claude-command>');
    process.exitCode = 2;
    return;
  }
  const result = syncClaudePlugins({ declarations, claudeCommand });
  outputSummary(result);
  if (result.failures.length > 0) process.exitCode = 1;
}

function outputSummary(result) {
  console.log(`==> Claude Code plugin sync finished with ${result.failures.length} failure(s)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
