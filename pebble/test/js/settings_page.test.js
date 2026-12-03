const test = require('node:test');
const assert = require('node:assert/strict');
const { settingsHtml, parseSettings, scrubConfig } = require('../../src/pkjs/settings_page');

test('parseSettings trims and defaults the port', () => {
  assert.deepEqual(
    parseSettings('{"host":" mac.local ","port":"","password":"p"}'),
    { host: 'mac.local', port: '8476', password: 'p' });
});

test('parseSettings throws on bad JSON', () => {
  assert.throws(() => parseSettings('{nope'));
});

test('settingsHtml escapes values', () => {
  const html = settingsHtml({ host: 'a<b' }, true);
  assert.ok(html.includes('a&lt;b'));
  assert.ok(!html.includes('a<b'));
});

test('password placeholder says the token is kept when logged in', () => {
  assert.match(settingsHtml({}, true), /placeholder="[^"]*leave empty to keep[^"]*"/i);
  assert.doesNotMatch(settingsHtml({}, false), /leave empty to keep/i);
});

test('Save returns through pebblejs://close#', () => {
  assert.ok(settingsHtml({}, false).includes('pebblejs://close#'));
});

test('scrubConfig drops the spike-era password, ip and clearPort and keeps host and port', () => {
  assert.deepEqual(
    scrubConfig({ host: 'mac.local', port: '8476', password: 'secret', ip: '10.0.0.2', clearPort: '8475' }),
    { host: 'mac.local', port: '8476' });
  assert.deepEqual(scrubConfig({ password: '' }), {});
});

test('scrubConfig returns null when there is nothing to scrub', () => {
  assert.equal(scrubConfig({ host: 'mac.local', port: '8476' }), null);
  assert.equal(scrubConfig({}), null);
  assert.equal(scrubConfig(null), null);
});
