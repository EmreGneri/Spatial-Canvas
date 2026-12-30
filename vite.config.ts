import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, cpSync, mkdirSync, readFileSync, renameSync } from 'fs';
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
 * YAYINDAKİ ADRESLER: `/` tanıtım sayfası, `/app` uygulama. Geliştirme sunucusunda
 * kök uygulama olarak kalır (tanıtım: /landing/).
 *
 * Tanıtım sayfası uygulamadan bağımsız, düz bir klasördür: kendi betiği, fontu ve
 * klipleri var. Klip yollarını sayfa çalışırken kurduğu için Vite onları göremez;
 * bu yüzden paketlenmez, olduğu gibi kopyalanır. Kökteki kopyası dosyalarını
 * kendi <base> etiketi sayesinde /landing/ altından okur.
 */
const yayinAdresleri = () => {
  let cikti = '';
  return {
    name: 'yayin-adresleri',
    apply: 'build' as const,
    configResolved(c: { root: string; build: { outDir: string } }) { cikti = resolve(c.root, c.build.outDir); },
    writeBundle(_: unknown, bundle: Record<string, unknown>) {
      const kaynak = resolve(__dirname, 'landing');
      cpSync(kaynak, resolve(cikti, 'landing'), { recursive: true });
      if (!bundle['index.html']) return; // uygulama sayfası olmayan derleme (testler)
      mkdirSync(resolve(cikti, 'app'), { recursive: true });
      renameSync(resolve(cikti, 'index.html'), resolve(cikti, 'app/index.html'));
      copyFileSync(resolve(kaynak, 'index.html'), resolve(cikti, 'index.html'));
    },
  };
};

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [react(), yardimciEklentisi(), allowlistedPublicAssetsPlugin(), yayinAdresleri()],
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
