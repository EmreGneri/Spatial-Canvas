/** Track local motion in full-frame RGB. A fast hand may cover only one tile.
 * Media time, not inference frequency, controls the return to detailed depth. */
export class VideoMotion {
  private previous?: Uint8Array;
  private last = -Infinity;
  private until = -Infinity;
  private width = 0;
  private height = 0;

  reset() {
    this.previous = undefined;
    this.last = this.until = -Infinity;
  }

  update(frame: ImageData, time: number) {
    const {width, height, data} = frame;
    const dt = time - this.last;
    if (dt <= 0 || dt > 1.5 || width !== this.width || height !== this.height) this.reset();
    const prev = this.previous;
    const samples = prev ?? new Uint8Array(48*32);
    const tiles = new Uint8Array(24);
    let changed = 0;
    for (let y=0; y<32; y++) {
      const row = Math.floor((y+.5)*height/32)*width;
      for (let x=0; x<48; x++) {
        const i = 4*(row+Math.floor((x+.5)*width/48));
        const luma = (data[i]*3+data[i+1]*6+data[i+2])/10;
        const k = y*48+x;
        if (prev && Math.abs(luma-prev[k])>26) {
          tiles[(y>>3)*6+(x>>3)]++;
          changed++;
        }
        samples[k] = luma;
      }
    }
    this.previous = samples;
    this.width = width;
    this.height = height;
    this.last = time;
    // A cut or a flash needs a new full-quality anchor.
    if (changed > samples.length*.48) this.until = -Infinity;
    else if (changed >= 24 && Math.max(...tiles) >= 12) this.until = time+.38;
    return time < this.until;
  }
}

/** A small quantile table describes the distribution, not the old positions.
 * Tiny and Small differ nonlinearly, especially in the middle distance. */
export function depthProfile(data: Float32Array) {
  const size = Math.min(1024,data.length);
  const samples = new Float32Array(size);
  for(let i=0;i<size;i++) samples[i] = data[Math.floor((i+.5)*data.length/size)];
  samples.sort();
  return Float32Array.from([.01,.1,.25,.5,.75,.9,.99], q=>samples[Math.floor(q*size)]);
}

export function matchDepthRange(data: Float32Array, to: Float32Array) {
  const from = depthProfile(data);
  const last = from.length-1;
  const span = from[last]-from[0], target = to[last]-to[0];
  if (!(span>0 && target>0)) return false;
  const slopes = new Float32Array(last);
  for(let i=0;i<last;i++){
    // Bound contrast amplification when many background pixels share a value.
    slopes[i] = (to[i+1]-to[i])/Math.max(span*.003,from[i+1]-from[i]);
  }
  for(let i=0;i<data.length;i++){
    const z = data[i];
    if (!Number.isFinite(z)) return false;
    let j=0;
    while(j<last-1 && z>from[j+1]) j++;
    const linear = to[0]+(z-from[0])*target/span;
    const local = to[j]+(z-from[j])*slopes[j];
    data[i] = .15*linear+.85*local;
    if (!Number.isFinite(data[i])) return false;
  }
  return true;
}
