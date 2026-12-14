import { createHash } from 'node:crypto';
export function leadKey(company, role, link) {
    const url = link ? new URL(link) : null;
    if (url) {
        url.hash = '';
        for (const key of [...url.searchParams.keys()])
            if (/^utm_|^(fbclid|gclid)$/i.test(key))
                url.searchParams.delete(key);
        url.searchParams.sort();
    }
    return createHash('sha256').update(JSON.stringify([company, role].map(v => v.trim().toLowerCase().replace(/\s+/g, ' ')).concat(url?.href || ''))).digest('hex');
}
