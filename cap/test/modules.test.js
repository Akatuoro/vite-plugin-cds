import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { discoverModules } from '../modules.js';

test('discovery follows active kinds and skips unavailable or disabled adapters', () => {
  const env = {
    requires: {
      db: { kind: 'storage' },
      books: { impl: './srv/books.js' },
      kinds: {
        storage: { kind: 'sqlite' },
        sqlite: { impl: '@cap-js/sqlite' },
        unused: { impl: 'unused-provider' },
        'app-service': { impl: 'app-service.js' },
      },
    },
    protocols: {
      rest: '/rest',
      custom: { impl: 'custom-adapter' },
      missing: { path: '/missing' },
      disabled: null,
    },
  };
  const registry = discoverModules(env);
  assert.equal(registry['app-service.js'], 'app-service.js');
  assert.equal(registry['/home/srv/books.js'], path.resolve('./srv/books.js'));
  assert.ok(Object.hasOwn(registry, '@cap-js/sqlite'));
  assert.ok(Object.hasOwn(registry, '@sap/cds/lib/srv/protocols/rest'));
  assert.ok(Object.hasOwn(registry, 'custom-adapter'));
  assert.ok(!Object.hasOwn(registry, '@sap/cds/lib/srv/protocols/missing'));
  assert.ok(!Object.hasOwn(registry, 'unused-provider'));
  assert.ok(!Object.hasOwn(registry, '@sap/cds/lib/srv/protocols/disabled'));
});

test('plugin modules extend discovery or override a runtime ID', () => {
  const env = { requires: { backend: { impl: 'backend' } } };
  const extra = discoverModules(env, ['extra', 'extra']);
  assert.equal(extra['extra'], 'extra');
  assert.equal(extra['backend'], 'backend');
  const overrides = discoverModules(env, { backend: './browser.cjs' });
  assert.equal(overrides.backend, path.resolve('./browser.cjs'));
  assert.ok(!Object.hasOwn(overrides, 'better-sqlite3'));
  assert.throws(() => discoverModules(env, 'extra'), TypeError);
});
