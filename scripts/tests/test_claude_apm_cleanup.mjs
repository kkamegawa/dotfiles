import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  isLegacyApmMarketplace,
  retireApmMarketplaces,
} from '../../home/dot_local/share/dotfiles/claude-plugins/retire-apm.mjs';

function withFixture(callback) {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'claude-apm-cleanup-'));
  const home = path.join(parent, 'home');
  const configDir = path.join(home, '.claude');
  const pluginsDir = path.join(configDir, 'plugins');
  mkdirSync(pluginsDir, { recursive: true });
  try {
    callback({ home, configDir, pluginsDir });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

function writeRegistry(pluginsDir, marketplaces, installedPlugins = {}) {
  writeFileSync(
    path.join(pluginsDir, 'known_marketplaces.json'),
    JSON.stringify(marketplaces),
    'utf8',
  );
  writeFileSync(
    path.join(pluginsDir, 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: installedPlugins }),
    'utf8',
  );
}

function directorySource(sourcePath) {
  return { source: { source: 'directory', path: sourcePath } };
}

test('identifies only known local APM source paths', () => {
  const home = path.join(os.tmpdir(), 'apm-home');
  assert.equal(
    isLegacyApmMarketplace('apm-p-0ce338d3', directorySource(path.join(home, '.agents', 'plugins')), home),
    true,
  );
  assert.equal(
    isLegacyApmMarketplace('apm', directorySource(path.join(home, '.config', 'apm-profile', 'copilot-marketplace')), home),
    true,
  );
  assert.equal(
    isLegacyApmMarketplace('apm-p-0ce338d3', { source: { source: 'github', repo: 'owner/repo' } }, home),
    false,
  );
  assert.equal(
    isLegacyApmMarketplace('apm', directorySource(path.join(home, 'marketplaces', 'apm')), home),
    false,
  );
  assert.equal(
    isLegacyApmMarketplace('community-marketplace', directorySource(path.join(home, '.agents', 'plugins')), home),
    false,
  );
  assert.equal(
    isLegacyApmMarketplace('APM', directorySource(path.join(home, '.config', 'apm-profile')), home),
    false,
  );
});

test('uninstalls user APM plugins and removes only matching local marketplaces', () => {
  withFixture(({ home, configDir, pluginsDir }) => {
    const profileMarketplace = path.join(home, '.config', 'apm-profile', 'copilot-marketplace');
    const legacyMarketplace = path.join(home, '.agents', 'plugins');
    const otherMarketplace = path.join(home, 'other', 'plugins');
    writeRegistry(pluginsDir, {
      apm: directorySource(profileMarketplace),
      'apm-p-old1': directorySource(legacyMarketplace),
      'apm-p-remote': { source: { source: 'github', repo: 'owner/repo' } },
      'apm-p-other': directorySource(otherMarketplace),
      'community-marketplace': directorySource(legacyMarketplace),
      'native-skills': { source: { source: 'github', repo: 'owner/skills' } },
    }, {
      'azure@apm': [{ scope: 'user', installPath: path.join(pluginsDir, 'cache', 'old-apm-azure') }],
      'legacy@apm-p-old1': [{ scope: 'user', installPath: path.join(pluginsDir, 'cache', 'missing-apm-plugin') }, { scope: 'project' }],
      'project-only@apm-p-old1': [{ scope: 'project' }],
      'azure@native-skills': [{ scope: 'user' }],
    });

    const calls = [];
    const options = [];
    const warnings = [];
    const result = retireApmMarketplaces({
      cli: 'claude.exe',
      home,
      configDir,
      run: (_command, args, commandOptions) => {
        calls.push(args);
        options.push(commandOptions);
        return { status: 0, stdout: '', stderr: '' };
      },
      warn: (message) => warnings.push(message),
      output: () => {},
    });

    assert.deepEqual(result.removed, ['apm', 'apm-p-old1']);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(warnings, []);
    assert.deepEqual(calls, [
      ['plugin', 'uninstall', 'azure@apm', '--scope', 'user', '--keep-data'],
      ['plugin', 'marketplace', 'remove', 'apm', '--scope', 'user'],
      ['plugin', 'uninstall', 'legacy@apm-p-old1', '--scope', 'user', '--keep-data'],
      ['plugin', 'marketplace', 'remove', 'apm-p-old1', '--scope', 'user'],
    ]);
    assert.equal(options.every((value) => value.cwd === home), true);
    assert.equal(options.every((value) => value.env.CLAUDE_CONFIG_DIR === configDir), true);
  });
});

test('keeps the old marketplace registered if a user plugin uninstall fails', () => {
  withFixture(({ home, configDir, pluginsDir }) => {
    writeRegistry(pluginsDir, {
      'apm-p-old1': directorySource(path.join(home, '.agents', 'plugins')),
    }, {
      'legacy@apm-p-old1': [{ scope: 'user' }],
    });
    const calls = [];
    const result = retireApmMarketplaces({
      cli: 'claude.exe',
      home,
      configDir,
      run: (_command, args) => {
        calls.push(args);
        return { status: 1, stdout: '', stderr: 'plugin uninstall failed' };
      },
      warn: () => {},
      output: () => {},
    });

    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.failed, ['legacy@apm-p-old1']);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], [
      'plugin', 'uninstall', 'legacy@apm-p-old1', '--scope', 'user', '--keep-data',
    ]);
  });
});

test('falls back to all-scope removal only from an isolated directory when user settings are clean', () => {
  withFixture(({ home, configDir, pluginsDir }) => {
    const userHome = os.homedir();
    writeRegistry(pluginsDir, {
      'apm-p-old1': directorySource(path.join(userHome, '.agents', 'plugins')),
    });
    const calls = [];
    const result = retireApmMarketplaces({
      cli: 'claude.exe',
      home: userHome,
      configDir,
      tempRoot: path.dirname(home),
      run: (_command, args, commandOptions) => {
        calls.push({ args, commandOptions });
        if (args.includes('--scope')) {
          return {
            status: 1,
            stdout: '',
            stderr: "Marketplace 'apm-p-old1' is not declared in user settings.",
          };
        }
        assert.equal(
          existsSync(path.join(commandOptions.cwd, '.claude', 'settings.json')),
          false,
        );
        return { status: 0, stdout: '', stderr: '' };
      },
      warn: () => {},
      output: () => {},
    });

    assert.deepEqual(result.removed, ['apm-p-old1']);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(calls.map(({ args }) => args), [
      ['plugin', 'marketplace', 'remove', 'apm-p-old1', '--scope', 'user'],
      ['plugin', 'marketplace', 'remove', 'apm-p-old1'],
    ]);
    assert.notEqual(calls[0].commandOptions.cwd, calls[1].commandOptions.cwd);
    assert.equal(calls[1].commandOptions.env.CLAUDE_CONFIG_DIR, configDir);
    assert.equal(existsSync(calls[1].commandOptions.cwd), false);
  });
});

test('does not use all-scope removal when the isolated ancestry has project settings', () => {
  withFixture(({ home, configDir, pluginsDir }) => {
    const userHome = os.homedir();
    writeRegistry(pluginsDir, {
      'apm-p-old1': directorySource(path.join(userHome, '.agents', 'plugins')),
    });
    const tempBase = path.join(path.dirname(home), 'isolated-temp');
    const parentSettingsDir = path.join(tempBase, '.claude');
    mkdirSync(parentSettingsDir, { recursive: true });
    const projectSettings = path.join(parentSettingsDir, 'settings.json');
    writeFileSync(projectSettings, '{}', 'utf8');
    try {
      const calls = [];
      const result = retireApmMarketplaces({
        cli: 'claude.exe',
        home: userHome,
        configDir,
        tempRoot: tempBase,
        run: (_command, args) => {
          calls.push(args);
          if (args.includes('--scope')) {
            return {
              status: 1,
              stdout: '',
              stderr: "Marketplace 'apm-p-old1' is not declared in user settings.",
            };
          }
          return { status: 0, stdout: '', stderr: '' };
        },
        warn: () => {},
        output: () => {},
      });

      assert.deepEqual(result.removed, []);
      assert.deepEqual(result.failed, ['apm-p-old1']);
      assert.deepEqual(calls, [
        ['plugin', 'marketplace', 'remove', 'apm-p-old1', '--scope', 'user'],
      ]);
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});

test('does not use all-scope removal when non-user plugin records remain', () => {
  withFixture(({ home, configDir, pluginsDir }) => {
    writeRegistry(pluginsDir, {
      'apm-p-old1': directorySource(path.join(os.homedir(), '.agents', 'plugins')),
    }, {
      'legacy@apm-p-old1': [{ scope: 'project', installPath: 'missing-project-install' }],
    });
    const calls = [];
    const result = retireApmMarketplaces({
      cli: 'claude.exe',
      home: os.homedir(),
      configDir,
      tempRoot: path.dirname(home),
      run: (_command, args) => {
        calls.push(args);
        return {
          status: 1,
          stdout: '',
          stderr: "Marketplace 'apm-p-old1' is not declared in user settings.",
        };
      },
      warn: () => {},
      output: () => {},
    });

    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.failed, ['apm-p-old1']);
    assert.deepEqual(calls, [
      ['plugin', 'marketplace', 'remove', 'apm-p-old1', '--scope', 'user'],
    ]);
  });
});

test('skips cleanup when the marketplace registry is malformed', () => {
  withFixture(({ configDir, pluginsDir }) => {
    writeFileSync(path.join(pluginsDir, 'known_marketplaces.json'), '{', 'utf8');
    const calls = [];
    const warnings = [];
    const result = retireApmMarketplaces({
      cli: 'claude.exe',
      configDir,
      run: (_command, args) => {
        calls.push(args);
        return { status: 0, stdout: '', stderr: '' };
      },
      warn: (message) => warnings.push(message),
      output: () => {},
    });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.failed, ['marketplace-registry']);
    assert.equal(calls.length, 0);
    assert.equal(warnings.length, 1);
  });
});
