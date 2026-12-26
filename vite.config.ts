import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

function serviceWorker(): Plugin {
  return {
    name: 'froogal-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const publicFiles = readdirSync('public');
      // The PDF and photo readers are big and only needed when importing receipts, so phones do not keep
      // them up front. The barcode reader is kept: it is for the store, where there may be no signal.
      const shell = Object.keys(bundle).filter((f) => !/pdf|tesseract|traineddata|worker\.min/i.test(f));
      const files = [...new Set(['/index.html', ...shell.map((f) => `/${f}`), ...publicFiles.map((f) => `/${f}`)])];
      const template = readFileSync('src/client/sw.js', 'utf8');
      const hash = createHash('sha256').update(template + files.join());
      for (const chunk of Object.values(bundle)) hash.update(chunk.type === 'chunk' ? chunk.code : String(chunk.source));
      for (const f of publicFiles) hash.update(readFileSync(`public/${f}`));
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template.replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace('__FILES__', JSON.stringify(files)),
      });
    },
  };
}

/** The photo reader asks for its English data by this exact name, so it cannot be given a hashed one. */
function ocrData(): Plugin {
  const path = `assets/tesseract-eng-1/eng.traineddata.gz`;
  const read = () => readFileSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz');
  return {
    name: 'froogal-ocr-data',
    configureServer: (server) => void server.middlewares.use(`/${path}`, (_, res) => void res.end(read())),
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: path, source: read() });
    },
  };
}

export default defineConfig({
  plugins: [ocrData(), serviceWorker()],
  server: { proxy: { '/api': { target: 'http://localhost:8080', headers: { origin: 'http://localhost:8080' } } } },
});
