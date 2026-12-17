const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadCampusConnection, createCampusConnection } = require('../src/campus-connection.cjs');

test('release builds only ship the local example connection', () => {
  const { build } = require('../package.json');
  assert.deepEqual(build.extraResources, [
    { from: 'campus-connection.example.json', to: 'campus-connection.json' }
  ]);
  assert.deepEqual(require('../campus-connection.example.json'), { baseUrl: 'https://localhost/v1' });
});

test('the example profile uses local HTTPS and default trusted roots', async () => {
  const profile = await loadCampusConnection(path.join(__dirname, '..', 'campus-connection.example.json'));
  assert.equal(profile.baseUrl, 'https://localhost/v1');
  assert.equal(profile.ca, undefined);
});

test('an invalid explicit CA or HTTP origin is rejected', () => {
  assert.throws(() => createCampusConnection({ baseUrl: 'https://localhost/v1', caCertificate: 'invalid' }));
  assert.throws(() => createCampusConnection({ baseUrl: 'http://localhost/v1' }), /HTTPS/);
});
