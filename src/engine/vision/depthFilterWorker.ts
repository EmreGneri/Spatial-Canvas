import { depthResultFromTensor, resetLiveDepthState, depthGeneration } from './liveDepth.ts';
import type { FilterRequest, FilterResponse } from './depthFilter.ts';

let generation = -1;
self.onmessage = ({data}: MessageEvent<FilterRequest>) => {
  if (generation !== data.generation) resetLiveDepthState();
  const before = depthGeneration();
  const result = depthResultFromTensor(...data.args);
  // Scene cuts detected inside the temporal filter must reset the main
  // camera crop and VDA history too, without dropping our new first frame.
  const reset = before !== depthGeneration();
  generation = data.generation + Number(reset);
  const response: FilterResponse = { result, reset };
  self.postMessage(response, {transfer:[result.data.buffer]});
};
