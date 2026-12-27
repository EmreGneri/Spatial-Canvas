/** One network answer: relative depth, its tensor dims, and the time spent in the network alone. */
export type LiveNetOutput = { data: Float32Array; dims: readonly number[]; netMs: number };
export type LiveNet = (frame: ImageData, girdi: number) => Promise<LiveNetOutput>;

/** A part of a decoded picture (source pixels) and the size to read it at. */
export type FrameCut = { x: number; y: number; w: number; h: number; width: number; height: number };

export type LiveModelRequest = { id: number } & (
  | { net: 'small' | 'tiny'; girdi: number; width: number; height: number; data?: ArrayBuffer }
  | { frame: VideoFrame; cuts: FrameCut[] });
export type LiveModelResponse = { id: number; data?: Float32Array; dims?: number[]; netMs?: number; pixels?: ArrayBuffer[]; error?: string };

/** The networks in a worker. `broken` means the worker itself is gone, not that one frame failed. */
export class LiveModelClient {
  broken = false;
  /** This browser cannot read a frame in a worker; the page does it from then on. */
  cannotRead = false;
  private sequence = 0;
  private readonly jobs = new Map<number, { resolve: (r: LiveModelResponse) => void; reject: (e: Error) => void }>();
  private readonly worker: Worker;

  constructor(worker = new Worker(new URL('./liveModelWorker.ts', import.meta.url), { type: 'module' })) {
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<LiveModelResponse>) => {
      const job = this.jobs.get(data.id);
      this.jobs.delete(data.id);
      if (data.error !== undefined) job?.reject(new Error(data.error)); else job?.resolve(data);
    };
    worker.onerror = event => this.fail(new Error(event.message || 'live model worker failed'));
    worker.onmessageerror = () => this.fail(new Error('live model worker message failed'));
  }

  private fail(error: Error) {
    this.broken = true;
    this.worker.terminate();
    for (const job of this.jobs.values()) job.reject(error);
    this.jobs.clear();
  }

  private request(message: LiveModelRequest extends infer R ? R extends unknown ? Omit<R, 'id'> : never : never,
    transfer: Transferable[]): Promise<LiveModelResponse> {
    if (this.broken) return Promise.reject(new Error('live model worker stopped'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      this.worker.postMessage({ ...message, id }, transfer);
    });
  }

  async load(net: 'small' | 'tiny') { await this.request({ net, girdi: 0, width: 0, height: 0 }, []); }

  async run(net: 'small' | 'tiny', frame: ImageData, girdi: number): Promise<LiveNetOutput> {
    const copy = frame.data.slice().buffer; // the page keeps drawing from this frame
    const { data, dims, netMs } = await this.request({ net, girdi, width: frame.width, height: frame.height, data: copy }, [copy]);
    return { data: data!, dims: dims!, netMs: netMs! };
  }

  /** Reads pixels without making the page wait for the GPU (28-48 ms a read on an integrated one). Takes the frame. */
  async grab(frame: VideoFrame, cuts: FrameCut[]): Promise<ImageData[]> {
    const { pixels } = await this.request({ frame, cuts }, [frame]).catch(error => { this.cannotRead = true; throw error; });
    return cuts.map((cut, i) => new ImageData(new Uint8ClampedArray(pixels![i]), cut.width, cut.height));
  }
}
