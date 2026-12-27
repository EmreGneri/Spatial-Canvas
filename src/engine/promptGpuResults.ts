/**
 * Firefox (162) looks for finished WebGPU work on a 100 ms timer, so `mapAsync` answered 87 ms after a job
 * of 2 ms and every depth map waited for that timer. A submit makes it look at once: while a read-back is
 * pending, empty submits every few ms bring the result as soon as it is ready. They carry no work.
 * Other browsers are left alone.
 */
interface Queue { submit(commands: never[]): void }
interface Scope {
  navigator?: { userAgent?: string };
  GPUDevice?: { prototype: { createBuffer(options: { usage: number }): object; readonly queue: Queue } };
  GPUBuffer?: { prototype: { mapAsync(...args: unknown[]): Promise<undefined> } };
}
const MAP_READ = 1;

export function promptGpuResults(scope: Scope = globalThis as unknown as Scope) {
  const device = scope.GPUDevice?.prototype, buffer = scope.GPUBuffer?.prototype;
  if (!device || !buffer || !/\bFirefox\//.test(scope.navigator?.userAgent ?? '')) return;
  const queues = new WeakMap<object, Queue>(), pending = new Map<Queue, number>();
  const poll = (queue: Queue) => {
    if (!pending.get(queue)) { pending.delete(queue); return; }
    try { queue.submit([]); } catch { pending.delete(queue); return; } // a lost device: its reads fail by themselves
    setTimeout(poll, 2, queue);
  };
  const { createBuffer } = device, { mapAsync } = buffer;
  device.createBuffer = function (this: typeof device, options) {
    const made = createBuffer.call(this, options);
    if (options.usage & MAP_READ) queues.set(made, this.queue);
    return made;
  };
  buffer.mapAsync = function (this: typeof buffer, ...args) {
    const mapped = mapAsync.apply(this, args), queue = queues.get(this);
    if (!queue) return mapped;
    const running = pending.has(queue);
    pending.set(queue, (pending.get(queue) ?? 0) + 1);
    if (!running) poll(queue);
    const done = () => { if (pending.has(queue)) pending.set(queue, pending.get(queue)! - 1); };
    mapped.then(done, done);
    return mapped;
  };
}
