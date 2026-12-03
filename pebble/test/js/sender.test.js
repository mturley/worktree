const test = require('node:test');
const assert = require('node:assert/strict');
const { createSender } = require('../../src/pkjs/sender');

test('sends one at a time, in order', async () => {
  const calls = [];
  const sender = createSender((dict, ok, fail) => calls.push({ dict, ok, fail }));
  const p1 = sender.send({ n: 1 });
  const p2 = sender.send({ n: 2 });
  const p3 = sender.send({ n: 3 });
  assert.equal(calls.length, 1);
  calls[0].ok();
  await p1;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].dict, { n: 2 });
  calls[1].ok();
  await p2;
  assert.equal(calls.length, 3);
  calls[2].ok();
  await p3;
});

test('a failure rejects that send and the next still goes out', async () => {
  const calls = [];
  const sender = createSender((dict, ok, fail) => calls.push({ dict, ok, fail }));
  const p1 = sender.send({ n: 1 });
  const p2 = sender.send({ n: 2 });
  calls[0].fail({ error: 'nope' });
  await assert.rejects(p1);
  assert.equal(calls.length, 2);
  calls[1].ok();
  await p2;
});

test('a sendFn that throws rejects and does not stall the queue', async () => {
  let n = 0;
  const calls = [];
  const sender = createSender((dict, ok, fail) => {
    if (n++ === 0) throw new Error('boom');
    calls.push({ ok });
  });
  const p1 = sender.send({});
  const p2 = sender.send({});
  await assert.rejects(p1);
  calls[0].ok();
  await p2;
});
