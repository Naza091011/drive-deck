import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * キーを扱うアプリなので、通信先を地図・Spotify・Claude だけに絞る。
 * Google の項目は、Maps JavaScript API が必要とする許可リストに合わせている。
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.googleusercontent.com blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' https: data: blob:",
  "connect-src 'self' https://*.googleapis.com https://*.google.com https://*.gstatic.com https://api.spotify.com https://accounts.spotify.com https://api.anthropic.com data: blob:",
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

/** ドット文字フォントの古い形式（.woff）は、いまの iPhone には不要なので配らない。 */
const woff2Only = (): Plugin => ({
  name: 'woff2-only',
  enforce: 'pre',
  transform(code, id) {
    if (!id.includes('@fontsource/') || !id.includes('.css')) return null;
    return { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\('woff'\)/g, ''), map: null };
  },
});

export default defineConfig({
  base: './',
  plugins: [react(), woff2Only(), csp()],
  build: { target: 'safari16.4', assetsInlineLimit: 0 },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
