import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { yardimciEklentisi } from './sidecar/vite-eklentisi.ts';
import { allowlistedPublicAssetsPlugin } from './scripts/public-assets-plugin.mjs';

/**
 * SÜRÜM TEK KAYNAKTAN. Arayüz kendi sürümünü göstermiyordu; başlıkta aylar
 * önceki bir günün etiketi ("Gün A — ACES + bloom…") elle yazılı duruyordu ve
 * kimse güncellemediği için ekrandaki bilgi yanlıştı.
 *
 * Sürüm `package.json`'dan build zamanında enjekte edilir: elle yazılan ikinci
 * bir kopya olmadığı için tekrar eskiyemez. Dev sunucusunda da aynı değer gelir.
 */
const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string };

/**
 * Tanıtım sayfası (/landing/) uygulamadan bağımsız, düz bir klasördür: kendi betiği,
 * fontu ve klipleri var. Klip yollarını sayfa çalışırken kurduğu için Vite onları
 * göremez; bu yüzden paketlenmez, olduğu gibi kopyalanır.
 */
const landingKopyasi = () => {
  let cikti = '';
  return {
    name: 'landing-kopyasi',
    apply: 'build' as const,
    configResolved(c: { root: string; build: { outDir: string } }) { cikti = resolve(c.root, c.build.outDir, 'landing'); },
    writeBundle() { cpSync(resolve(__dirname, 'landing'), cikti, { recursive: true }); },
  };
};

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [react(), yardimciEklentisi(), allowlistedPublicAssetsPlugin(), landingKopyasi()],
  // Ajan çalışma kopyaları (.claude/worktrees) ve ölçüm çıktıları izlenmez: içlerindeki
  // dev model dosyaları/dist klasörleri izleyiciyi EBUSY ile çökertiyordu; .bench-tmp'deki
  // Python dışa aktarım ortamı da her dosya değişiminde sayfayı yeniden yüklüyordu.
  // sidecar/.venv (~9 bin dosya), output/ ve .superpowers/ taraması yeni sunucunun ilk
  // sayfasını ~12 sn bekletiyor, tarayıcı smoke testini 30 sn sınırında düşürüyordu.
  server: { watch: { ignored: ['**/.claude/**', '**/olcum-out/**', '**/dist/**', '**/.bench-tmp/**', '**/public/models/**',
    '**/sidecar/.venv/**', '**/output/**', '**/.superpowers/**'] } },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        embed: resolve(__dirname, 'src/embed.ts'),
        points: resolve(__dirname, 'bench/points.html'),
      },
    },
  },
  optimizeDeps: {
    exclude: [
      // Node-side backends of @huggingface/transformers; the browser never needs them.
      'onnxruntime-node',
      'sharp',
      // Prebundling rewrites ORT's runtime `import(wasmPaths + ...)` into a Vite
      // module request, which then 500s because the file lives in /public.
      // Excluding these leaves the dynamic import as a plain fetch.
      '@huggingface/transformers',
      'onnxruntime-web',
      // Wasm yükleyicisi kendi dizininden göreli çeker; prebundle yolu bozar.
      '@mediapipe/tasks-vision',
    ],
  },
});
