const test = require('node:test');
const assert = require('node:assert/strict');
const { settingsHtml, parseSettings } = require('../../src/pkjs/settings_page');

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
