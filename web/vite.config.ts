import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type HtmlTagDescriptor, type Plugin } from 'vite';

function seoPlugin(): Plugin {
  const siteUrl = (process.env.VITE_SITE_URL ?? '').trim().replace(/\/+$/, '');
  const gaId = (process.env.VITE_GA_MEASUREMENT_ID ?? '').trim();
  const gscVerification = (process.env.VITE_GOOGLE_SITE_VERIFICATION ?? '').trim();

  return {
    name: 'refill-seo',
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
      if (siteUrl) {
        tags.push(
          { tag: 'link', attrs: { rel: 'canonical', href: `${siteUrl}/` }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:url', content: `${siteUrl}/` }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:image', content: `${siteUrl}/og-card.svg` }, injectTo: 'head' },
          { tag: 'meta', attrs: { name: 'twitter:image', content: `${siteUrl}/og-card.svg` }, injectTo: 'head' },
        );
      }
      if (!tags.length) return html;
      return {
        html: siteUrl
          ? html
              .replace(/<meta\s+property="og:image"\s+content="\/og-card\.svg"\s*\/?>/i, '')
              .replace(/<meta\s+name="twitter:image"\s+content="\/og-card\.svg"\s*\/?>/i, '')
          : html,
        tags,
      };
    },
    generateBundle() {
      if (!siteUrl) return;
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
  plugins: [react(), tailwindcss(), seoPlugin()],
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
