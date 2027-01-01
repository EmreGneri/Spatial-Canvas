// The live model worker starts again once after a failure (a lost GPU device), and gives up when that does not help.
import assert from 'node:assert/strict';
import { LiveModelClient } from '../src/engine/vision/liveModelClient.ts';

console.warn = () => {};
const frame = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
/** `lost(n)`: does worker number n fail its network jobs? */
function setup(lost) {
  const workers = [];
  const client = new LiveModelClient(() => {
    const n = workers.length, worker = { ended: false, loads: 0, runs: 0, terminate() { this.ended = true; },
      postMessage(message) {
        if (!message.data) this.loads++; else this.runs++;
        queueMicrotask(() => this.onmessage({ data: message.data && lost(n) ? { id: message.id, error: 'device lost' }
          : { id: message.id, data: new Float32Array([n]), dims: [1, 1, 1], netMs: 1 } }));
      } };
    workers.push(worker);
    return worker;
  });
  return { client, workers };
}

{
  const { client, workers } = setup(n => n === 0);
  await client.load('small');
  // The next frame starts while the last one is still on its way: both must come back, from one new worker.
  const [a, b] = await Promise.all([client.run('small', frame, 252), client.run('small', frame, 252)]);
  assert.deepEqual([a.data[0], b.data[0]], [1, 1], 'both frames are answered by the new worker');
  assert.equal(workers.length, 2, 'one restart, not one per frame');
  assert.ok(workers[0].ended && !workers[1].ended, 'the old worker is gone, with its GPU lock');
  assert.equal(workers[1].loads, 1, 'the network is loaded before the frame is sent again');
  assert.equal(client.broken, false);
}
{
  const { client, workers } = setup(() => true);
  await client.load('small');
  await assert.rejects(client.run('small', frame, 252), /device lost/);
  await assert.rejects(client.run('small', frame, 252), /device lost/);
  assert.equal(workers.length, 2, 'a restart that did not help is not repeated for every frame');
}
console.log('OK live model client: restarts once after a failure, gives up when that does not help');
