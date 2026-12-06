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
      // The PDF reader is big and only needed on a computer importing receipts, so phones do not keep it.
      const shell = Object.keys(bundle).filter((f) => !/pdf/i.test(f));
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

export default defineConfig({
  plugins: [serviceWorker()],
  server: { proxy: { '/api': { target: 'http://localhost:8080', headers: { origin: 'http://localhost:8080' } } } },
});
