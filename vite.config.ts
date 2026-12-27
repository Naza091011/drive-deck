import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import places from './src/lib/osm/shops.json' with { type: 'json' };

/**
 * キーを扱うアプリなので、通信先を地図・経路と場所の検索・Spotify・Claude だけに絞る。
 * Google の項目は、Maps JavaScript API が必要とする許可リストに合わせている。
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.googleusercontent.com blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' https: data: blob:",
  "connect-src 'self' https://*.googleapis.com https://*.google.com https://*.gstatic.com https://api.spotify.com https://accounts.spotify.com https://api.anthropic.com https://tiles.openfreemap.org https://valhalla1.openstreetmap.de https://nominatim.openstreetmap.org https://msearch.gsi.go.jp data: blob:",
  'frame-src https://*.google.com',
  "worker-src 'self' blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const csp = (): Plugin => ({
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
});

/** 圏外でも起動できるように、このビルドで使うファイルの一覧を sw.js に書き込む。 */
const offline = (): Plugin => ({
  name: 'offline',
  apply: 'build',
  generateBundle(_options, bundle) {
    const files = JSON.stringify(Object.keys(bundle).filter((name) => name.startsWith('assets/')).sort());
    const version = createHash('sha256').update(files).digest('hex').slice(0, 12);
    const source = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8')
      .replace('__FILES__;', `${files};`)
      .replace("-__VERSION__'", `-${version}'`)
      .replace("-__PLACES__'", `-${places.version}'`);
    this.emitFile({ type: 'asset', fileName: 'sw.js', source });
  },
});

export default defineConfig({
  base: './',
  plugins: [react(), csp(), offline()],
  build: { target: 'safari16.4', assetsInlineLimit: 0 },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
