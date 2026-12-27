import { gpuSirasinaGir } from '../../depth.ts';
import type { RawTensor } from '../sidecarClient.ts';

const url = '/models/Petrouil/Depth-Anything-V2-Tiny-hf-quant/dav2s_8layer_int4_matmul_dynamic.onnx';

export async function loadTinyVideoDepth() {
  const ort = await import('onnxruntime-web/webgpu');
  // Fetch outside the inference queue so FP16 continues during download.
  const response = await fetch(url);
  if (!response.ok) throw Error('Tiny HTTP '+response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== 18153454) throw Error('Incomplete Tiny model');
  const session = await gpuSirasinaGir(() => ort.InferenceSession.create(bytes, {executionProviders:['webgpu']}));
  return async (pixels: RawTensor) => {
    const input = new ort.Tensor('float32', pixels.data, pixels.dims);
    const output = await gpuSirasinaGir(() => session.run({pixel_values:input}));
    const depth = output.depth;
    if (!(depth?.data instanceof Float32Array) || depth.dims.length !== 3 ||
        depth.dims[0] !== 1 || depth.dims[1] !== pixels.dims[2] || depth.dims[2] !== pixels.dims[3])
      throw Error('Unexpected Tiny depth output');
    return {data:depth.data, dims:depth.dims};
  };
}
