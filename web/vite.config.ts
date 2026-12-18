import { readFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type HtmlTagDescriptor, type Plugin } from 'vite';

function extensionDownload(): Plugin {
  const fileName = 'refill-extension.zip';
  function archive() {
    const files = ['manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js'];
    return zipSync(Object.fromEntries(files.map(name => [
      name, readFileSync(new URL('../extension/' + name, import.meta.url)),
    ])), { mtime: new Date(2020, 0, 1) });
  }
  return {
    name: 'refill-extension',
    configureServer(server) {
      server.middlewares.use('/' + fileName, (_req, res) => {
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Cache-Control', 'no-store');
        res.end(archive());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source: archive() });
    },
  };
}

function seoPlugin(): Plugin {
  let siteUrl: string;
  let gaId: string;
  let gscVerification: string;

  return {
    name: 'refill-seo',
    configResolved(config) {
      const { env } = config;
      siteUrl = new URL(env.VITE_SITE_URL?.trim() || 'https://refill.quizzcraft.app').origin;
      gaId = env.VITE_GA_MEASUREMENT_ID?.trim() || '';
      gscVerification = env.VITE_GOOGLE_SITE_VERIFICATION?.trim() || '';
    },
    transformIndexHtml(html) {
      const tags: HtmlTagDescriptor[] = [];
      if (gscVerification) {
        tags.push({ tag: 'meta', attrs: { name: 'google-site-verification', content: gscVerification }, injectTo: 'head' });
      }
      if (gaId) {
        tags.push(
          { tag: 'script', attrs: { async: true, src: `https://www.googletagmanager.com/gtag/js?id=${gaId}` }, injectTo: 'head' },
          {
            tag: 'script',
            children: `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${gaId}');`,
            injectTo: 'head',
          },
        );
      }
      tags.push(
        { tag: 'link', attrs: { rel: 'canonical', href: `${siteUrl}/` }, injectTo: 'head' },
        { tag: 'meta', attrs: { property: 'og:url', content: `${siteUrl}/` }, injectTo: 'head' },
      );
      return {
        html: html.replaceAll('content="/og-card.svg"', `content="${siteUrl}/og-card.svg"`),
        tags,
      };
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'robots.txt',
        source: `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${siteUrl}/sitemap.xml\n`,
      });
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${siteUrl}/</loc>\n    <changefreq>daily</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), seoPlugin(), extensionDownload()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
});
