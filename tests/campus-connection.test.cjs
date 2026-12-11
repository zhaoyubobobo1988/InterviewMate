const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadCampusConnection, createCampusConnection } = require('../src/campus-connection.cjs');

test('the packaged profile uses the public HTTPS origin and default trusted roots', async () => {
  const profile = await loadCampusConnection(path.join(__dirname, '..', 'campus-connection.json'));
  assert.equal(profile.baseUrl, 'https://localhost/v1');
  assert.equal(profile.ca, undefined);
});

test('an invalid explicit CA or HTTP origin is rejected', () => {
  assert.throws(() => createCampusConnection({ baseUrl: 'https://localhost/v1', caCertificate: 'invalid' }));
  assert.throws(() => createCampusConnection({ baseUrl: 'http://localhost/v1' }), /HTTPS/);
});
