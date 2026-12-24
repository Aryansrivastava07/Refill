import { parseDuckDuckGoResults } from '../lib/publicPost.js';

export type RssItem = {
  title: string;
  link: string;
  pubDate: string;
  source: string;
  description: string;
};

export function decodeBoardText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&(?:nbsp|#160);/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractDivBlockByClassIfAny(html: string, classRegex: RegExp): string {
  const openTagMatch = classRegex.exec(html);
  if (!openTagMatch) return '';
  const startContent = openTagMatch.index + openTagMatch[0].length;
  const tagScanner = /<\/?div\b[^>]*>/gi;
  tagScanner.lastIndex = startContent;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagScanner.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth--;
      if (depth === 0) return html.slice(startContent, match.index);
    } else {
      depth++;
    }
  }
  return html.slice(startContent, startContent + 2000);
}

export function parseRssItems(xml: string): RssItem[] {
  const items: RssItem[] = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = m[1];
    const tag = (name: string) => {
      const inner = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1] || '';
      return decodeBoardText(inner);
    };
    const title = tag('title');
    const link = tag('link');
    if (title && link) {
      items.push({
        title,
        link,
        pubDate: tag('pubDate'),
        source: tag('source'),
        description: tag('description'),
      });
    }
  }
  return items;
}

export async function parseIndexedSearchResults(
  query: string,
  fetcher: (url: string) => Promise<string | null>,
): Promise<Array<{ url: string; title: string; snippet: string }>> {
  const ddgUrl = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query);
  const ddgHtml = await fetcher(ddgUrl);
  if (ddgHtml) {
    const parsed = parseDuckDuckGoResults(ddgHtml, ddgUrl);
    if (parsed.length > 0) return parsed;
  }

  const bingUrl = 'https://www.bing.com/search?q=' + encodeURIComponent(query) + '&format=rss';
  const bingXml = await fetcher(bingUrl);
  if (!bingXml) return [];
  return parseRssItems(bingXml).map(item => ({
    url: item.link,
    title: item.title,
    snippet: item.description,
  }));
}
