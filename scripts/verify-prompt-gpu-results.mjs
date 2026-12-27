// Firefox reports finished GPU work on a slow timer unless something is submitted; other browsers stay untouched.
import assert from 'node:assert/strict';
import { promptGpuResults } from '../src/engine/promptGpuResults.ts';
const wait = ms => new Promise(r => setTimeout(r, ms));
const make = userAgent => {
  class GPUBuffer { mapAsync() { return new Promise((ok, no) => { this.ok = ok; this.no = no; }); } }
  class GPUDevice { count = 0; queue = { submit: list => { assert.equal(list.length, 0); if (this.lost) throw Error('lost'); this.count++; } }; createBuffer() { return new GPUBuffer(); } }
  const scope = { navigator: { userAgent }, GPUDevice, GPUBuffer }; promptGpuResults(scope); return new GPUDevice();
};
{
  const device = make('Mozilla/5.0 Gecko/20100101 Firefox/162.0'), a = device.createBuffer({ usage: 9 }), b = device.createBuffer({ usage: 9 });
  const first = a.mapAsync(1), second = b.mapAsync(1);
  await wait(40); assert.ok(device.count > 2, 'looks again while a read is pending');
  a.ok(); await first; const between = device.count; await wait(30); assert.ok(device.count > between, 'the other read still waits');
  b.no(Error('unmapped')); await assert.rejects(second, /unmapped/, 'the failure reaches the caller'); await wait(20);
  const after = device.count; await wait(40); assert.equal(device.count, after, 'silent once nothing is pending');
  const again = a.mapAsync(1); await wait(20); assert.ok(device.count > after, 'starts again'); a.ok(); await again; await wait(10);
  const quiet = device.count, upload = device.createBuffer({ usage: 2 }); void upload.mapAsync(2); await wait(20); assert.equal(device.count, quiet, 'only reads');
  device.lost = true; const dead = a.mapAsync(1); await wait(20); a.ok(); await dead; // a lost device does not throw here
}
{ const device = make('Mozilla/5.0 Chrome/145.0 Safari/537.36'), a = device.createBuffer({ usage: 9 }), read = a.mapAsync(1); await wait(20); assert.equal(device.count, 0, 'Chrome: untouched'); a.ok(); await read; }
promptGpuResults({}); // no WebGPU
console.log('OK prompt GPU results: Firefox polled while a read is pending, others untouched');
