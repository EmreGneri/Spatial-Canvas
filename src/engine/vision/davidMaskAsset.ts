import asset from './david-mask-asset.json' with { type: 'json' };
import { ilerlemeliGetir, readModelCacheResponse, type ModelIntegrity } from '../../indirmeIlerleme.ts';
import { kucukAc } from '../../kucukModel.ts';

/** What the site serves: the same model with 8-bit weights on the wire (kucukModel.ts). */
export const DAVID_MASK_PATH = `/models/${asset.kucuk.dest}`;
/** The full file earlier versions of the site served; only looked up in the visitor's cache. */
const DAVID_MASK_ESKI = `/models/${asset.dest}`;
export const DAVID_MASK_REMOTE = `https://huggingface.co/${asset.repo}/resolve/${asset.rev}/${asset.file}`;
export const DAVID_MASK_INTEGRITY = { size: asset.size, sha256: asset.sha256 };

/** Served by the deployment CDN with HTTP compression; always resolves to the full-size model. */
export async function loadDavidMaskBytes(
  get: (url: string, label: string, integrity: ModelIntegrity) => Promise<ArrayBuffer> = (url, label, integrity) => ilerlemeliGetir(url, label, undefined, undefined, integrity),
  origin = typeof location === 'undefined' ? 'http://localhost' : location.origin ?? `https://${location.hostname}`,
): Promise<ArrayBuffer> {
  // Existing visitors already have the full weights, under the HF key or the earlier site address.
  for (const url of [DAVID_MASK_REMOTE, new URL(DAVID_MASK_ESKI, origin).href]) {
    try { if (await readModelCacheResponse(url)) return await get(url, 'DAViD maske', DAVID_MASK_INTEGRITY); }
    catch { /* Cache access/read failure falls through to the deployment asset. */ }
  }
  try { return await kucukAc(await get(new URL(DAVID_MASK_PATH, origin).href, 'DAViD maske', asset.kucuk)); }
  catch {
    // Older deployments or missing static assets retain the existing HF route.
    return get(DAVID_MASK_REMOTE, 'DAViD maske', DAVID_MASK_INTEGRITY);
  }
}
