import type { depthResultFromTensor } from './liveDepth.ts';

export type FilterRequest = {
  generation: number;
  args: Parameters<typeof depthResultFromTensor>;
};
export type FilterResponse = {
  result: ReturnType<typeof depthResultFromTensor>;
  reset: boolean;
};

// The depth driver serializes inference. Never build up a second frame queue.
// Inputs remain owned by the caller for flow, face relief and failover.
export function createDepthFilter() {
  let worker: Worker | undefined;
  let finish: ((result: FilterResponse | null) => void) | undefined;
  let disabled = false;

  function stop() {
    disabled = true;
    worker?.terminate();
    worker = undefined;
    finish?.(null);
  }

  function run(request: FilterRequest): Promise<FilterResponse | null> {
    if (finish) stop();
    if (disabled) return Promise.resolve(null);
    return new Promise(resolve => {
      const timer = setTimeout(stop, 4000);
      finish = result => {
        clearTimeout(timer);
        finish = undefined;
        resolve(result);
      };
      try {
        worker!.postMessage(request);
      } catch {
        stop();
      }
    });
  }
  // Started now, while the depth model loads: its modules take 0.3-0.8 s, more on a busy machine, and
  // the first depth frame would wait for them (or time out and filter on the page from then on).
  try {
    worker = new Worker(new URL('./depthFilterWorker.ts', import.meta.url), {type:'module'});
    worker.onmessage = (message: MessageEvent<FilterResponse>) => finish?.(message.data);
    worker.onerror = worker.onmessageerror = stop;
  } catch {
    stop();
  }
  return { run, stop };
}
