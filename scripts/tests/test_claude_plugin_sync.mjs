import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { syncClaudePlugins } from '../../home/dot_local/share/dotfiles/claude-plugins/sync.mjs';


function fixture({ declarations, settings, known, installed = [] }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-plugin-sync-'));
  const configDir = path.join(root, 'claude');
  const pluginsDir = path.join(configDir, 'plugins');
  mkdirSync(pluginsDir, { recursive: true });
  writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify(settings));
  writeFileSync(path.join(pluginsDir, 'known_marketplaces.json'), JSON.stringify(known));
  return {
    root,
    configDir,
    declarations,
    installed,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const source = (repo) => ({ source: { source: 'github', repo } });
const successful = (stdout = '') => ({ status: 0, stdout, stderr: '' });

test('updates only installed enabled user plugins from declared Claude marketplaces and continues after failures', () => {
  const declarations = { marketplaces: [
    { name: 'skills', repo: 'owner/skills', plugins: ['alpha', 'disabled', 'cli-disabled', 'project-only', 'managed-only'] },
    { name: 'broken-market', repo: 'owner/broken', plugins: ['broken-plugin'] },
    { name: 'more-skills', repo: 'owner/more-skills', plugins: ['bad-plugin', 'delta'] },
  ] };
  const state = fixture({
    declarations,
    settings: {
      enabledPlugins: {
        'alpha@skills': true,
        'disabled@skills': false,
        'cli-disabled@skills': true,
        'project-only@skills': true,
        'managed-only@skills': true,
        'broken-plugin@broken-market': true,
        'bad-plugin@more-skills': true,
        'delta@more-skills': true,
      },
      extraKnownMarketplaces: {
        skills: source('owner/skills'),
        'broken-market': source('owner/broken'),
        'more-skills': source('owner/more-skills'),
      },
    },
    known: {
      skills: source('owner/skills'),
      'broken-market': source('owner/broken'),
      'more-skills': source('owner/more-skills'),
    },
    installed: [
      { id: 'alpha@skills', scope: 'user', enabled: true },
      { id: 'disabled@skills', scope: 'user', enabled: true },
      { id: 'cli-disabled@skills', scope: 'user', enabled: false },
      { id: 'project-only@skills', scope: 'project', enabled: true },
      { id: 'managed-only@skills', scope: 'managed', enabled: true },
      { id: 'broken-plugin@broken-market', scope: 'user', enabled: true },
      { id: 'bad-plugin@more-skills', scope: 'user', enabled: true },
      { id: 'delta@more-skills', scope: 'user', enabled: true },
      { id: 'unmanaged@other-market', scope: 'user', enabled: true },
    ],
  });
  const calls = [];
  const warnings = [];
  try {
    const result = syncClaudePlugins({
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: 'claude-test-double',
      home: state.root,
      warn: (message) => warnings.push(message),
      output: () => {},
      runCli: (_command, args) => {
        calls.push(args);
        if (args[0] === 'plugin' && args[1] === 'list') return successful(JSON.stringify(state.installed));
        if (args[2] === 'update' && args[3] === 'broken-market') {
          return { status: 1, stdout: '', stderr: 'marketplace unavailable' };
        }
        if (args[1] === 'update' && args.at(-1) === 'bad-plugin@more-skills') {
          return { status: 1, stdout: '', stderr: 'plugin update failed' };
        }
        return successful();
      },
    });

    const marketplaceUpdates = calls.filter((args) => args.slice(0, 3).join(' ') === 'plugin marketplace update');
    assert.deepEqual(marketplaceUpdates, [
      ['plugin', 'marketplace', 'update', 'skills'],
      ['plugin', 'marketplace', 'update', 'broken-market'],
      ['plugin', 'marketplace', 'update', 'more-skills'],
    ]);
    const pluginUpdates = calls.filter((args) => args[1] === 'update' && args[0] === 'plugin');
    assert.deepEqual(pluginUpdates, [
      ['plugin', 'update', '--scope', 'user', 'alpha@skills'],
      ['plugin', 'update', '--scope', 'user', 'bad-plugin@more-skills'],
      ['plugin', 'update', '--scope', 'user', 'delta@more-skills'],
    ]);
    assert.equal(result.failures.length, 2);
    assert.ok(result.failures.includes('broken-market'));
    assert.ok(result.failures.includes('bad-plugin@more-skills'));
    assert.deepEqual(result.updatedPlugins, ['alpha@skills', 'delta@more-skills']);
    assert.equal(warnings.length, 2);
  } finally {
    state.cleanup();
  }
});

test('registers a missing declared marketplace, verifies its registry entry, then updates installed user plugins', () => {
  const declaration = { name: 'new-skills', repo: 'owner/new-skills', plugins: ['new-plugin'] };
  const state = fixture({
    declarations: { marketplaces: [declaration] },
    settings: {
      enabledPlugins: { 'new-plugin@new-skills': true },
      extraKnownMarketplaces: { 'new-skills': source(declaration.repo) },
    },
    known: {},
    installed: [{ id: 'new-plugin@new-skills', scope: 'user', enabled: true }],
  });
  const calls = [];
  const settingsPath = path.join(state.configDir, 'settings.json');
  const originalSettings = [
    '{',
    '  "$schema": "https://example.invalid/schema.json",',
    '  "model": "sonnet",',
    '  "statusLine": {',
    '    "type": "command",',
    '    "command": "statusline",',
    '    "args": ["--compact"],',
    '    "timeout": 3000',
    '  },',
    '  "attribution": false,',
    '  "enabledPlugins": { "new-plugin@new-skills": true },',
    '  "extraKnownMarketplaces": {',
    '    "new-skills": {',
    '      "source": { "source": "github", "repo": "owner/new-skills" }',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
  writeFileSync(settingsPath, originalSettings, 'utf8');
  try {
    const result = syncClaudePlugins({
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: 'claude-test-double',
      home: state.root,
      warn: (message) => assert.fail(message),
      output: () => {},
      runCli: (_command, args) => {
        calls.push(args);
        if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
          const knownPath = path.join(state.configDir, 'plugins', 'known_marketplaces.json');
          writeFileSync(knownPath, JSON.stringify({ 'new-skills': source(declaration.repo) }));
          const normalized = JSON.parse(readFileSync(settingsPath, 'utf8'));
          delete normalized.statusLine.args;
          delete normalized.statusLine.timeout;
          normalized.attribution = { commit: '', pr: '', sessionUrl: false };
          writeFileSync(settingsPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
          return successful();
        }
        if (args[0] === 'plugin' && args[1] === 'list') return successful(JSON.stringify(state.installed));
        return successful();
      },
    });
    assert.deepEqual(calls, [
      ['plugin', 'marketplace', 'add', 'owner/new-skills', '--scope', 'user'],
      ['plugin', 'list', '--json'],
      ['plugin', 'update', '--scope', 'user', 'new-plugin@new-skills'],
    ]);
    assert.deepEqual(result.updatedMarketplaces, ['new-skills']);
    assert.deepEqual(result.updatedPlugins, ['new-plugin@new-skills']);
    assert.deepEqual(result.failures, []);
    assert.equal(readFileSync(settingsPath, 'utf8'), originalSettings);
  } finally {
    state.cleanup();
  }
});

test('skips marketplace registration when every declared plugin is explicitly disabled', () => {
  const state = fixture({
    declarations: { marketplaces: [{ name: 'disabled-market', repo: 'owner/disabled', plugins: ['disabled'] }] },
    settings: {
      enabledPlugins: { 'disabled@disabled-market': false },
      extraKnownMarketplaces: { 'disabled-market': source('owner/disabled') },
    },
    known: {},
  });
  const calls = [];
  try {
    const result = syncClaudePlugins({
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: 'claude-test-double',
      home: state.root,
      runCli: (_command, args) => { calls.push(args); return successful(); },
      warn: (message) => assert.fail(message),
      output: () => {},
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(result.skipped, ['disabled-market']);
    assert.deepEqual(result.failures, []);
  } finally {
    state.cleanup();
  }
});

test('does not overwrite unrelated settings changes made during marketplace registration', () => {
  const declaration = { name: 'new-skills', repo: 'owner/new-skills', plugins: ['new-plugin'] };
  const state = fixture({
    declarations: { marketplaces: [declaration] },
    settings: {
      enabledPlugins: { 'new-plugin@new-skills': true },
      extraKnownMarketplaces: { 'new-skills': source(declaration.repo) },
    },
    known: {},
  });
  const settingsPath = path.join(state.configDir, 'settings.json');
  const originalSettings = [
    '{',
    '  "model": "sonnet",',
    '  "statusLine": { "type": "command", "command": "statusline", "args": ["--compact"], "timeout": 3000 },',
    '  "attribution": false,',
    '  "enabledPlugins": { "new-plugin@new-skills": true },',
    '  "extraKnownMarketplaces": { "new-skills": { "source": { "source": "github", "repo": "owner/new-skills" } } }',
    '}',
    '',
  ].join('\n');
  writeFileSync(settingsPath, originalSettings, 'utf8');
  const calls = [];
  let concurrentSettings;
  try {
    const result = syncClaudePlugins({
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: 'claude-test-double',
      home: state.root,
      warn: () => {},
      output: () => {},
      runCli: (_command, args) => {
        calls.push(args);
        if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
          writeFileSync(
            path.join(state.configDir, 'plugins', 'known_marketplaces.json'),
            JSON.stringify({ 'new-skills': source(declaration.repo) }),
          );
          const changed = JSON.parse(readFileSync(settingsPath, 'utf8'));
          delete changed.statusLine.args;
          delete changed.statusLine.timeout;
          changed.attribution = { commit: '', pr: '', sessionUrl: false };
          changed.model = 'opus';
          concurrentSettings = JSON.stringify(changed, null, 2) + '\n';
          writeFileSync(settingsPath, concurrentSettings, 'utf8');
        }
        return successful();
      },
    });
    assert.ok(result.failures.includes('new-skills'));
    assert.equal(readFileSync(settingsPath, 'utf8'), concurrentSettings);
    assert.deepEqual(calls, [
      ['plugin', 'marketplace', 'add', 'owner/new-skills', '--scope', 'user'],
    ]);
  } finally {
    state.cleanup();
  }
});

test('refuses a declared marketplace whose configured source differs', () => {
  const state = fixture({
    declarations: { marketplaces: [{ name: 'skills', repo: 'owner/expected', plugins: ['alpha'] }] },
    settings: {
      enabledPlugins: { 'alpha@skills': true },
      extraKnownMarketplaces: { skills: source('owner/other') },
    },
    known: { skills: source('owner/other') },
    installed: [{ id: 'alpha@skills', scope: 'user', enabled: true }],
  });
  const calls = [];
  try {
    const result = syncClaudePlugins({
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: 'claude-test-double',
      home: state.root,
      runCli: (_command, args) => { calls.push(args); return successful(JSON.stringify(state.installed)); },
      warn: () => {},
      output: () => {},
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(result.failures, ['skills']);
  } finally {
    state.cleanup();
  }
});

test('handles a missing CLI and invalid declarations without invoking a command', () => {
  const state = fixture({
    declarations: { marketplaces: [{ name: 'bad/name', repo: 'owner/repo', plugins: ['plugin'] }] },
    settings: { enabledPlugins: {}, extraKnownMarketplaces: {} },
    known: {},
  });
  let calls = 0;
  try {
    const noCli = syncClaudePlugins({
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: null,
      home: state.root,
      runCli: () => { calls++; return successful(); },
      warn: () => {},
      output: () => {},
    });
    assert.deepEqual(noCli.failures, []);
    const invalid = syncClaudePlugins({
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: 'claude-test-double',
      home: state.root,
      runCli: () => { calls++; return successful(); },
      warn: () => {},
      output: () => {},
    });
    assert.deepEqual(invalid.failures, ['declarations']);
    assert.equal(calls, 0);
  } finally {
    state.cleanup();
  }
});

test('repeating the sync produces the same scoped marketplace and plugin calls', () => {
  const state = fixture({
    declarations: { marketplaces: [{ name: 'skills', repo: 'owner/skills', plugins: ['alpha'] }] },
    settings: {
      enabledPlugins: { 'alpha@skills': true },
      extraKnownMarketplaces: { skills: source('owner/skills') },
    },
    known: { skills: source('owner/skills') },
    installed: [{ id: 'alpha@skills', scope: 'user', enabled: true }],
  });
  const calls = [];
  try {
    const options = {
      declarations: state.declarations,
      configDir: state.configDir,
      claudeCommand: 'claude-test-double',
      home: state.root,
      runCli: (_command, args) => { calls.push([...args]); return args[1] === 'list' ? successful(JSON.stringify(state.installed)) : successful(); },
      warn: (message) => assert.fail(message),
      output: () => {},
    };
    const first = syncClaudePlugins(options);
    const firstCalls = calls.splice(0);
    const second = syncClaudePlugins(options);
    assert.deepEqual(calls, firstCalls);
    assert.deepEqual(second, first);
  } finally {
    state.cleanup();
  }
});
