import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { env } from '../config/env.js';
const execFileAsync = promisify(execFile);
const maxMediaBytes = 12 * 1024 * 1024;
let caInitialized = false;
export function ensureSystemTrustStore() {
    if (caInitialized)
        return;
    caInitialized = true;
    try {
        const mod = tls;
        if (typeof mod.getCACertificates === 'function' && typeof mod.setDefaultCACertificates === 'function') {
            const merged = [...new Set([...mod.getCACertificates('default'), ...mod.getCACertificates('system')])];
            if (merged.length)
                mod.setDefaultCACertificates(merged);
        }
    }
    catch {
        /* Fall back to default OpenSSL CA store */
    }
}
ensureSystemTrustStore();
const igTrackingParams = ['igsh', 'igshid', 'fbclid', 'ref', 'si', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
export function canonicalizePublicPostUrl(rawUrl) {
    if (!URL.canParse(rawUrl))
        return rawUrl;
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'instagr.am' || host === 'm.instagram.com' || host === 'instagram.com') {
        parsed.hostname = 'www.instagram.com';
    }
    if (/(^|\.)instagram\.com$/i.test(parsed.hostname)) {
        parsed.pathname = parsed.pathname.replace(/^\/reels\//i, '/reel/');
        if (/^\/(?:reel|p|tv)\/[A-Za-z0-9_-]+/i.test(parsed.pathname)) {
            // Share tokens like ?igsh=, ?lqvp=, ?cnvx= are tracking params; canonical reel/post URLs need none.
            parsed.search = '';
        }
        else {
            for (const key of igTrackingParams)
                parsed.searchParams.delete(key);
        }
    }
    return parsed.href;
}
function isPrivateIp(ip) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::' || normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
        return true;
    }
    if (normalized.startsWith('::ffff:')) {
        return isPrivateIp(normalized.slice(7));
    }
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
        return isIP(ip) === 0;
    }
    const [a, b] = parts;
    return (a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168));
}
export async function isSafePublicUrl(rawUrl) {
    if (!URL.canParse(rawUrl))
        return false;
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
        return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal'))
        return false;
    if (isIP(host))
        return !isPrivateIp(host);
    try {
        const records = await lookup(host, { all: true });
        return records.length > 0 && records.every(r => !isPrivateIp(r.address));
    }
    catch {
        return false;
    }
}
export function decodeHtml(text) {
    return text
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&#x27;|&apos;/gi, "'")
        .replace(/&(?:nbsp|#160);/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|h[1-6])>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
function metaContent(html, key) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const propDouble = html.match(new RegExp(`<meta\\b[^>]*?(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*?content\\s*=\\s*"([^"]*)"`, 'i'))?.[1];
    const propSingle = html.match(new RegExp(`<meta\\b[^>]*?(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*?content\\s*=\\s*'([^']*)'`, 'i'))?.[1];
    const revDouble = html.match(new RegExp(`<meta\\b[^>]*?content\\s*=\\s*"([^"]*)"[^>]*?(?:property|name)\\s*=\\s*["']${escaped}["']`, 'i'))?.[1];
    const revSingle = html.match(new RegExp(`<meta\\b[^>]*?content\\s*=\\s*'([^']*)'[^>]*?(?:property|name)\\s*=\\s*["']${escaped}["']`, 'i'))?.[1];
    return decodeHtml(propDouble || propSingle || revDouble || revSingle || '');
}
function extractDivBlockByClass(html, classRegex) {
    const openTagMatch = classRegex.exec(html);
    if (!openTagMatch)
        return '';
    const startContent = openTagMatch.index + openTagMatch[0].length;
    const tagScanner = /<\/?div\b[^>]*>/gi;
    tagScanner.lastIndex = startContent;
    let depth = 1;
    let match;
    while ((match = tagScanner.exec(html)) !== null) {
        if (match[0].startsWith('</')) {
            depth--;
            if (depth === 0)
                return html.slice(startContent, match.index);
        }
        else {
            depth++;
        }
    }
    return html.slice(startContent, startContent + 8000);
}
function unescapeJsonString(raw) {
    return raw
        .replace(/\\\\/g, '\\')
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '')
        .replace(/\\t/g, ' ')
        .replace(/\\"/g, '"')
        .replace(/\\\//g, '/')
        .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}
function isLoginWall(text) {
    const trimmed = text.trim();
    const lower = trimmed.toLowerCase();
    return (!lower ||
        lower.length < 10 ||
        /^(?:instagram|reels|explore)$/i.test(lower) ||
        /^(?:login|log in|sign in|create an account)\s*[•·|-]?\s*instagram/i.test(lower) ||
        /^(?:see instagram photos, videos|welcome back to instagram|log into instagram)/i.test(lower));
}
export function extractPostTextFromHtml(html, url) {
    const parts = [];
    const host = URL.canParse(url) ? new URL(url).hostname.toLowerCase() : '';
    if (host.includes('instagram.com')) {
        const rawCaptionDiv = extractDivBlockByClass(html, /<div\b[^>]*class\s*=\s*["'][^"']*\bCaption\b[^"']*["'][^>]*>/i);
        const captionFromDiv = rawCaptionDiv
            ? decodeHtml(rawCaptionDiv
                .replace(/<a\b[^>]*class\s*=\s*["'][^"']*CaptionUsername[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, ' ')
                .replace(/<div\b[^>]*class\s*=\s*["'][^"']*(?:CaptionComments|HoverCard|Feedback|SocialProof)[^"']*["'][^>]*>[\s\S]*$/gi, ' '))
            : '';
        const jsonCaptionMatch = html.match(/"edge_media_to_caption"\s*:\s*\{\s*"edges"\s*:\s*\[\s*\{\s*"node"\s*:\s*\{\s*"text"\s*:\s*"((?:\\.|[^"\\])+)"/)?.[1] ||
            html.match(/"caption"\s*:\s*\{[^{}]{0,400}"text"\s*:\s*"((?:\\.|[^"\\])+)"/)?.[1] ||
            html.match(/\\"caption\\"\s*:\s*\{[^{}]{0,400}\\"text\\"\s*:\s*\\"((?:\\\\.|[^"\\])+)\\"/)?.[1] ||
            html.match(/"accessibility_caption"\s*:\s*"((?:\\.|[^"\\])+)"/)?.[1] ||
            '';
        for (const candidate of [captionFromDiv, jsonCaptionMatch ? unescapeJsonString(jsonCaptionMatch).trim() : '']) {
            if (candidate && !isLoginWall(candidate) && !parts.some(p => p.includes(candidate))) {
                parts.push(candidate);
            }
        }
    }
    if (host === 't.me' || host.endsWith('.t.me')) {
        const tgText = extractDivBlockByClass(html, /<div\b[^>]*class\s*=\s*["'][^"']*tgme_widget_message_text[^"']*["'][^>]*>/i);
        if (tgText) {
            const cleaned = decodeHtml(tgText);
            if (cleaned)
                parts.push(cleaned);
        }
    }
    const ogTitle = metaContent(html, 'og:title') || metaContent(html, 'twitter:title');
    const ogDesc = metaContent(html, 'og:description') || metaContent(html, 'description') || metaContent(html, 'twitter:description');
    const pageTitle = decodeHtml(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
    for (const metaText of [ogTitle, ogDesc, pageTitle]) {
        if (metaText && !isLoginWall(metaText) && !parts.some(p => p.includes(metaText))) {
            parts.push(metaText);
        }
    }
    const ldMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const match of ldMatches) {
        const raw = match[1]?.trim();
        if (raw && /JobPosting|hiring|title|description/i.test(raw)) {
            parts.push(raw.slice(0, 4000));
            break;
        }
    }
    if (!parts.length && !host.includes('instagram.com')) {
        const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] || html;
        const stripped = decodeHtml(body.replace(/<(?:script|style|noscript|svg)[\s\S]*?<\/(?:script|style|noscript|svg)>/gi, ' '));
        if (!isLoginWall(stripped) && stripped.length > 40) {
            parts.push(stripped.slice(0, 6000));
        }
    }
    return parts.join('\n\n').trim();
}
function cleanDiscoveredMediaUrl(raw) {
    if (!raw)
        return '';
    const decoded = unescapeJsonString(raw)
        .replace(/&amp;/gi, '&')
        .replace(/\\u0026/gi, '&')
        .trim();
    if (!URL.canParse(decoded))
        return '';
    const u = new URL(decoded);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : '';
}
export function extractPostMediaFromHtml(html) {
    const videoSet = new Set();
    const imageSet = new Set();
    const pushVideo = (raw) => {
        if (!raw)
            return;
        const cleaned = cleanDiscoveredMediaUrl(raw);
        if (cleaned)
            videoSet.add(cleaned);
    };
    const pushImage = (raw) => {
        if (!raw)
            return;
        const cleaned = cleanDiscoveredMediaUrl(raw);
        if (cleaned && !/profile_pic|s150x150|rsrc\.php/i.test(cleaned))
            imageSet.add(cleaned);
    };
    for (const m of html.matchAll(/"video_url"\s*:\s*"((?:\\.|[^"\\])+)"/g))
        pushVideo(m[1]);
    for (const m of html.matchAll(/\\"video_url\\"\s*:\s*\\"((?:\\\\.|[^"\\])+)\\"/g))
        pushVideo(m[1]);
    for (const m of html.matchAll(/"video_versions"\s*:\s*\[\s*\{[^{}]*?"url"\s*:\s*"((?:\\.|[^"\\])+)"/g))
        pushVideo(m[1]);
    for (const m of html.matchAll(/\\"video_versions\\"\s*:\s*\[\s*\{[^{}]*?"url\\"\s*:\s*\\"((?:\\\\.|[^"\\])+)\\"/g))
        pushVideo(m[1]);
    for (const m of html.matchAll(/<video\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi))
        pushVideo(m[1]);
    for (const m of html.matchAll(/<source\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*type\s*=\s*["']video\//gi))
        pushVideo(m[1]);
    pushVideo(metaContent(html, 'og:video:secure_url') || metaContent(html, 'og:video:url') || metaContent(html, 'og:video'));
    for (const m of html.matchAll(/"display_url"\s*:\s*"((?:\\.|[^"\\])+)"/g))
        pushImage(m[1]);
    for (const m of html.matchAll(/<img\b[^>]*class\s*=\s*["'][^"']*EmbeddedMediaImage[^"']*["'][^>]*\bsrc\s*=\s*["']([^"']+)["']/gi))
        pushImage(m[1]);
    pushImage(metaContent(html, 'og:image'));
    return { videoUrls: [...videoSet], imageUrls: [...imageSet] };
}
// Neutral headers first on /embed/captioned/ (Chrome UA can trigger Instagram login wall on embeds).
const fetchUserAgents = [
    'python-requests/2.32.3',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];
function formatNetError(err) {
    if (!(err instanceof Error))
        return 'err';
    const directCode = err.code;
    const cause = err.cause;
    return cause?.code || directCode || cause?.message?.slice(0, 50) || err.message?.slice(0, 50) || err.name || 'err';
}
function requestIpv4Fallback(url, headers, timeoutMs) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const mod = parsed.protocol === 'https:' ? https : http;
        const ipv4Headers = { ...headers, 'Accept-Encoding': 'identity' };
        const req = mod.request(parsed, { method: 'GET', headers: ipv4Headers, family: 4, timeout: timeoutMs }, res => {
            const chunks = [];
            let total = 0;
            res.on('data', chunk => {
                if (total < maxMediaBytes + 65536) {
                    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    chunks.push(b);
                    total += b.length;
                }
            });
            res.on('end', () => {
                const resHeaders = new Headers();
                for (const [k, v] of Object.entries(res.headers)) {
                    if (typeof v === 'string')
                        resHeaders.set(k, v);
                    else if (Array.isArray(v))
                        for (const item of v)
                            resHeaders.append(k, item);
                }
                const status = res.statusCode || 502;
                const body = [204, 304].includes(status) ? null : Buffer.concat(chunks);
                resolve(new Response(body, { status, headers: resHeaders }));
            });
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })));
        req.on('error', reject);
        req.end();
    });
}
async function safeFetch(url, userAgent, timeoutMs = 8000) {
    if (!(await isSafePublicUrl(url))) {
        return { response: new Response(null, { status: 400 }), finalUrl: url, reason: 'unsafe_or_dns' };
    }
    let current = url;
    const cookies = new Map();
    const trace = [];
    const isMocked = 'mock' in globalThis.fetch && Boolean(globalThis.fetch.mock);
    for (let hop = 0; hop < 6; hop++) {
        const isChromeUa = userAgent.includes('Chrome/');
        const isEmbed = /\/embed/i.test(current);
        const headers = {
            'User-Agent': userAgent,
            'Accept': isChromeUa && !isEmbed ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' : '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
        };
        if (cookies.size > 0 && /(^|\.)instagram\.com$/i.test(new URL(current).hostname)) {
            headers['Cookie'] = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
        }
        let response;
        try {
            response = await fetch(current, {
                method: 'GET',
                redirect: 'manual',
                headers,
                signal: AbortSignal.timeout(timeoutMs),
            });
        }
        catch (fetchErr) {
            if (isMocked) {
                return { response: new Response(null, { status: 502 }), finalUrl: current, reason: formatNetError(fetchErr) };
            }
            try {
                response = await requestIpv4Fallback(current, headers, timeoutMs);
            }
            catch (v4Err) {
                return { response: new Response(null, { status: 502 }), finalUrl: current, reason: formatNetError(v4Err) };
            }
        }
        const getSetCookie = response.headers.getSetCookie;
        const rawCookies = typeof getSetCookie === 'function' ? getSetCookie.call(response.headers) : [];
        for (const entry of rawCookies) {
            const pair = entry.split(';')[0];
            const eq = pair.indexOf('=');
            if (eq > 0)
                cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
        }
        trace.push(String(response.status));
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel();
            if (!location || !URL.canParse(location, current)) {
                return { response: new Response(null, { status: response.status }), finalUrl: current, reason: trace.join('>') + ':bad_loc' };
            }
            const next = new URL(location, current).href;
            if (!(await isSafePublicUrl(next))) {
                return { response: new Response(null, { status: 400 }), finalUrl: next, reason: trace.join('>') + ':unsafe_redir' };
            }
            current = next;
            continue;
        }
        return { response, finalUrl: current, reason: trace.join('>') };
    }
    return { response: new Response(null, { status: 310 }), finalUrl: current, reason: trace.join('>') + ':max_hops' };
}
export async function fetchPageHtml(url, userAgent = fetchUserAgents[2]) {
    const fetched = await safeFetch(url, userAgent, 8000);
    if (!fetched.response.ok) {
        await fetched.response.body?.cancel();
        return { html: '', finalUrl: fetched.finalUrl, outcome: fetched.reason };
    }
    const reader = fetched.response.body?.getReader();
    const decoder = new TextDecoder();
    let text = '';
    if (reader) {
        try {
            while (text.length < 512_000) {
                const chunk = await reader.read();
                if (chunk.done)
                    break;
                text += decoder.decode(chunk.value, { stream: true });
            }
            text += decoder.decode();
        }
        finally {
            await reader.cancel();
        }
    }
    return { html: text.slice(0, 512_000), finalUrl: fetched.finalUrl, outcome: fetched.reason + (fetched.finalUrl.includes('/accounts/login') ? ':login' : '') };
}
async function fetchInstagramOembed(canonicalUrl) {
    const endpoint = 'https://www.instagram.com/api/v1/oembed/?url=' + encodeURIComponent(canonicalUrl);
    try {
        const fetched = await safeFetch(endpoint, fetchUserAgents[2], 6000);
        if (!fetched.response.ok) {
            await fetched.response.body?.cancel();
            return { text: '', thumbnailUrl: '', outcome: 'oembed:' + fetched.reason };
        }
        const payload = await fetched.response.json().catch(() => null);
        if (!payload)
            return { text: '', thumbnailUrl: '', outcome: 'oembed:bad_json' };
        const title = typeof payload.title === 'string' ? payload.title.trim() : '';
        const author = typeof payload.author_name === 'string' ? payload.author_name.trim().replace(/^@/, '') : '';
        const thumb = typeof payload.thumbnail_url === 'string' ? cleanDiscoveredMediaUrl(payload.thumbnail_url) : '';
        const text = [author ? `@${author}` : '', title].filter(Boolean).join(': ');
        return { text: !isLoginWall(text) ? text : '', thumbnailUrl: thumb, outcome: 'oembed:ok' };
    }
    catch (err) {
        return { text: '', thumbnailUrl: '', outcome: 'oembed:' + (err instanceof Error ? err.name : 'err') };
    }
}
async function extractViaYtDlp(canonicalUrl, options) {
    if (!(await isSafePublicUrl(canonicalUrl))) {
        return { text: '', thumbnailUrl: '', mediaPart: null, outcome: 'ytdlp:unsafe' };
    }
    let dir = '';
    try {
        dir = await mkdtemp(join(tmpdir(), 'refill-reel-'));
        const baseArgs = [
            '--no-playlist',
            '--no-warnings',
            '--no-progress',
            '--socket-timeout', '15',
            '--max-filesize', '12m',
            '--write-info-json',
            '-o', join(dir, 'reel.%(ext)s'),
        ];
        if (options.includeMedia) {
            baseArgs.push('-f', 'best[ext=mp4][filesize<=12M]/best[ext=mp4]/worst[ext=mp4]');
        }
        else {
            baseArgs.push('--skip-download');
        }
        const sessionVal = (options.sessionId || '').trim().replace(/^sessionid=/i, '').split(';')[0].trim();
        if (sessionVal && !/[\r\n\t]/.test(sessionVal) && /(^|\.)instagram\.com$/i.test(new URL(canonicalUrl).hostname)) {
            const cookiePath = join(dir, 'cookies.txt');
            const netscape = `# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\t${sessionVal}\n`;
            await writeFile(cookiePath, netscape, 'utf8');
            baseArgs.push('--cookies', cookiePath);
        }
        baseArgs.push(canonicalUrl);
        const pyYtDlpRunner = [
            'import sys',
            'try:',
            ' import truststore; truststore.inject_into_ssl()',
            'except Exception:',
            ' pass',
            'import yt_dlp; sys.exit(yt_dlp.main(sys.argv[1:]))',
        ].join('\n');
        let ran = false;
        let lastErr = '';
        for (const [cmd, prefix] of [['python', ['-c', pyYtDlpRunner]], ['yt-dlp', []]]) {
            try {
                await execFileAsync(cmd, [...prefix, ...baseArgs], { timeout: 25000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
                ran = true;
                break;
            }
            catch (err) {
                const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr || '') : '';
                const msg = err instanceof Error ? err.message : String(err);
                const combined = (stderr || msg).trim();
                lastErr = /No module named yt_dlp|ENOENT/i.test(combined)
                    ? 'missing'
                    : (combined.split(/\r?\n/).filter(Boolean).pop() || msg).slice(0, 120);
                if (lastErr === 'missing')
                    continue;
                break;
            }
        }
        const files = await readdir(dir);
        const infoFile = files.find(f => f.endsWith('.info.json'));
        let text = '';
        let thumbnailUrl = '';
        if (infoFile) {
            const infoRaw = await readFile(join(dir, infoFile), 'utf8').catch(() => '');
            const info = infoRaw ? JSON.parse(infoRaw) : null;
            if (info) {
                const desc = typeof info.description === 'string' ? info.description.trim() : '';
                const title = typeof info.title === 'string' ? info.title.trim() : '';
                const creator = [info.channel, info.uploader_id, info.uploader].find(v => typeof v === 'string' && v.trim());
                thumbnailUrl = typeof info.thumbnail === 'string' ? cleanDiscoveredMediaUrl(info.thumbnail) : '';
                text = [creator ? `@${creator.trim().replace(/^@/, '')}` : '', desc || title].filter(Boolean).join('\n\n').trim();
            }
        }
        let mediaPart = null;
        if (options.includeMedia) {
            const mp4File = files.find(f => f.toLowerCase().endsWith('.mp4'));
            if (mp4File) {
                const full = join(dir, mp4File);
                const info = await stat(full);
                if (info.size > 1024 && info.size <= maxMediaBytes) {
                    const buf = await readFile(full);
                    if (buf.subarray(4, 8).toString() === 'ftyp') {
                        mediaPart = { inlineData: { mimeType: 'video/mp4', data: buf.toString('base64') } };
                    }
                }
            }
        }
        return {
            text: !isLoginWall(text) ? text : '',
            thumbnailUrl,
            mediaPart,
            outcome: ran ? `ytdlp:ok(t=${text.length},v=${mediaPart ? 1 : 0})` : `ytdlp:${lastErr || 'fail'}`,
        };
    }
    catch (err) {
        return {
            text: '',
            thumbnailUrl: '',
            mediaPart: null,
            outcome: 'ytdlp:' + (err instanceof Error ? err.name : 'err'),
        };
    }
    finally {
        if (dir) {
            await rm(dir, { recursive: true, force: true }).catch(() => { });
        }
    }
}
async function fetchPublicMediaPart(mediaUrl, kind) {
    try {
        const fetched = await safeFetch(mediaUrl, fetchUserAgents[0], 15000);
        const { response } = fetched;
        if (!response.ok) {
            await response.body?.cancel();
            return null;
        }
        const len = Number(response.headers.get('content-length') || '0');
        if (len > maxMediaBytes) {
            await response.body?.cancel();
            return null;
        }
        const rawMime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const allowedVideo = ['video/mp4', 'video/quicktime'];
        const allowedImage = ['image/jpeg', 'image/png', 'image/webp'];
        const mimeType = kind === 'video'
            ? (allowedVideo.includes(rawMime) ? rawMime : '')
            : (allowedImage.includes(rawMime) ? rawMime : '');
        if (!mimeType) {
            await response.body?.cancel();
            return null;
        }
        const buf = Buffer.from(await response.arrayBuffer());
        if (!buf.length || buf.length > maxMediaBytes)
            return null;
        if (kind === 'video' && buf.length >= 12 && buf.subarray(4, 8).toString() !== 'ftyp')
            return null;
        return { inlineData: { mimeType, data: buf.toString('base64') } };
    }
    catch {
        return null;
    }
}
const socialOnlyHosts = [
    'instagram.com', 'instagr.am', 'l.instagram.com', 'cdninstagram.com',
    't.me', 'telegram.me', 'telegram.dog',
    'x.com', 'twitter.com',
    'facebook.com', 'fb.com', 'fb.watch',
    'tiktok.com', 'youtube.com', 'youtu.be', 'reddit.com', 'threads.net', 'threads.com',
];
const knownJobPortalHosts = [
    'greenhouse.io', 'lever.co', 'ashbyhq.com', 'myworkdayjobs.com', 'smartrecruiters.com',
    'workable.com', 'breezy.hr', 'recruitee.com', 'icims.com', 'bamboohr.com', 'jobvite.com',
    'wellfound.com', 'angel.co', 'naukri.com', 'internshala.com', 'unstop.com', 'instahyre.com',
    'cutshort.io', 'foundit.in', 'indeed.com', 'glassdoor.com', 'himalayas.app', 'remotive.com',
    'forms.gle', 'typeform.com', 'tally.so', 'airtable.com', 'ycombinator.com',
];
const bioAggregatorHosts = ['linktr.ee', 'bio.link', 'beacons.ai', 'taplink.cc', 'bento.me', 'linkin.bio'];
const nonApplyAssetOrPolicyHosts = ['cdninstagram.com', 'fbcdn.net', 'w3.org', 'schema.org', 'policies.google.com', 'support.google.com', 'static.licdn.com', 'duckduckgo.com'];
function hostMatchesDomain(host, domain) {
    return host === domain || host.endsWith('.' + domain);
}
export function unwrapExternalRedirect(rawUrl) {
    if (!URL.canParse(rawUrl))
        return '';
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (hostMatchesDomain(host, 'l.instagram.com') ||
        hostMatchesDomain(host, 'l.facebook.com') ||
        hostMatchesDomain(host, 'lm.facebook.com')) {
        const target = u.searchParams.get('u');
        if (target && URL.canParse(target))
            return unwrapExternalRedirect(new URL(target).href);
    }
    if (hostMatchesDomain(host, 'duckduckgo.com')) {
        const target = u.searchParams.get('uddg');
        if (target && URL.canParse(target))
            return new URL(target).href;
    }
    if (hostMatchesDomain(host, 'youtube.com')) {
        const target = u.searchParams.get('q');
        if (target && URL.canParse(target))
            return new URL(target).href;
    }
    return u.href;
}
export function isSocialPostUrl(rawUrl) {
    if (!rawUrl || !URL.canParse(rawUrl))
        return false;
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
        return false;
    const host = u.hostname.toLowerCase();
    if (socialOnlyHosts.some(d => hostMatchesDomain(host, d)))
        return true;
    if (hostMatchesDomain(host, 'linkedin.com')) {
        return !/(?:^|\/)jobs(?:\/|$)/i.test(u.pathname);
    }
    return false;
}
export function isKnownJobPortalUrl(rawUrl) {
    if (!rawUrl || !URL.canParse(rawUrl) || isSocialPostUrl(rawUrl))
        return false;
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
        return false;
    const host = u.hostname.toLowerCase();
    if (hostMatchesDomain(host, 'docs.google.com') && /\/forms\//i.test(u.pathname))
        return true;
    if (hostMatchesDomain(host, 'linkedin.com') && /(?:^|\/)jobs(?:\/|$)/i.test(u.pathname))
        return true;
    if (knownJobPortalHosts.some(d => hostMatchesDomain(host, d)))
        return true;
    return /\/(?:careers?|jobs?|apply|hiring|openings?|internships?|positions?|requisitions?|join(?:-us)?)\b/i.test(u.pathname);
}
function normalizeComparableUrl(rawUrl) {
    const canonical = canonicalizePublicPostUrl(rawUrl);
    if (!URL.canParse(canonical))
        return rawUrl.trim().toLowerCase();
    const u = new URL(canonical);
    for (const key of [...u.searchParams.keys()]) {
        if (/^(?:utm_|igsh|igshid|fbclid|si|ref|trk|rcm)/i.test(key))
            u.searchParams.delete(key);
    }
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
    return `${u.protocol}//${u.hostname.toLowerCase()}${path}${u.search}`.toLowerCase();
}
export function isSharedPostUrl(candidateUrl, sourceUrl) {
    if (!candidateUrl || !URL.canParse(candidateUrl))
        return false;
    const u = new URL(candidateUrl);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
        return false;
    if (isSocialPostUrl(candidateUrl))
        return true;
    if (sourceUrl && URL.canParse(sourceUrl) && normalizeComparableUrl(candidateUrl) === normalizeComparableUrl(sourceUrl)) {
        return !isKnownJobPortalUrl(candidateUrl);
    }
    return false;
}
function isSkippableCandidateUrl(rawUrl) {
    if (!URL.canParse(rawUrl))
        return true;
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
        return true;
    const host = u.hostname.toLowerCase();
    if (nonApplyAssetOrPolicyHosts.some(d => hostMatchesDomain(host, d)))
        return true;
    if (/\.(?:png|jpe?g|webp|gif|svg|ico|mp4|mov|webm|m4a|mp3|css|js)(?:$|\?)/i.test(u.pathname))
        return true;
    if (/^\/(?:privacy|terms|legal|cookies?|help|support)(?:\/|$)/i.test(u.pathname))
        return true;
    return false;
}
export function pickBestExternalApplyUrl(text, sourceUrl) {
    if (!text)
        return '';
    const urlRegex = /https?:\/\/[^\s<>)"'\]]+/gi;
    let bestUrl = '';
    let bestScore = -1;
    let match;
    while ((match = urlRegex.exec(text)) !== null) {
        const cleaned = unwrapExternalRedirect(match[0].replace(/[.,;:!?)\]"']+$/, ''));
        if (!cleaned || isSkippableCandidateUrl(cleaned) || isSharedPostUrl(cleaned, sourceUrl))
            continue;
        const u = new URL(cleaned);
        const host = u.hostname.toLowerCase();
        let score = 0;
        if (knownJobPortalHosts.some(d => hostMatchesDomain(host, d)))
            score += 60;
        else if (hostMatchesDomain(host, 'docs.google.com') && /\/forms\//i.test(u.pathname))
            score += 60;
        else if (hostMatchesDomain(host, 'linkedin.com') && /(?:^|\/)jobs(?:\/|$)/i.test(u.pathname))
            score += 60;
        if (/\/(?:careers?|jobs?|apply|hiring|openings?|internships?|positions?|requisitions?|join(?:-us)?)\b/i.test(u.pathname)) {
            score += 30;
        }
        if (bioAggregatorHosts.some(d => hostMatchesDomain(host, d)))
            score -= 25;
        const before = text.slice(Math.max(0, match.index - 70), match.index);
        if (/\b(?:apply|application|form|career|hiring|opening|portal|register|link)\b/i.test(before))
            score += 20;
        if (score > bestScore) {
            bestScore = score;
            bestUrl = cleaned;
        }
    }
    return bestScore >= 0 ? bestUrl : '';
}
export function extractAnchorLinks(html, baseUrl) {
    const seen = new Set();
    const links = [];
    for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi)) {
        const rawHref = (m[1] || m[2] || '').trim();
        if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:'))
            continue;
        let resolved = '';
        try {
            resolved = unwrapExternalRedirect(new URL(rawHref, baseUrl).href);
        }
        catch {
            continue;
        }
        if (!resolved || seen.has(resolved) || isSkippableCandidateUrl(resolved) || isSocialPostUrl(resolved))
            continue;
        seen.add(resolved);
        const label = decodeHtml(m[3] || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        links.push({ url: resolved, label });
        if (links.length >= 25)
            break;
    }
    return links;
}
async function crawlExternalCaptionUrls(captionText) {
    const matches = captionText.match(/https?:\/\/[^\s<>)"'\]]+/gi) || [];
    const externalUrls = [];
    for (const raw of matches) {
        const cleaned = unwrapExternalRedirect(raw.replace(/[.,;:!?)\]"']+$/, ''));
        if (!URL.canParse(cleaned) || isSocialPostUrl(cleaned) || isSkippableCandidateUrl(cleaned))
            continue;
        if (!externalUrls.includes(cleaned))
            externalUrls.push(cleaned);
        if (externalUrls.length >= 2)
            break;
    }
    const snippets = [];
    for (const target of externalUrls) {
        try {
            const fetched = await fetchPageHtml(target, fetchUserAgents[2]);
            if (!fetched.html)
                continue;
            const bodyText = extractPostTextFromHtml(fetched.html, fetched.finalUrl);
            const anchorLinks = extractAnchorLinks(fetched.html, fetched.finalUrl)
                .filter(l => !externalUrls.includes(l.url))
                .slice(0, 12);
            const anchorBlock = anchorLinks.length
                ? 'Links on page:\n' + anchorLinks.map(l => `- ${l.label || 'Link'}: ${l.url}`).join('\n')
                : '';
            const combined = [bodyText.slice(0, 1800), anchorBlock].filter(Boolean).join('\n\n');
            if (combined && combined.length >= 20) {
                snippets.push(`Linked page (${fetched.finalUrl}):\n${combined}`);
            }
        }
        catch {
            /* Ignore unreachable external bio link */
        }
    }
    return snippets.join('\n\n');
}
export function parseDuckDuckGoResults(html, searchUrl = 'https://html.duckduckgo.com/html/') {
    const seen = new Set();
    const out = [];
    const blocks = html.split(/<div\b[^>]*class\s*=\s*["'][^"']*\b(?:results_links|web-result)\b/i).slice(1);
    for (const block of blocks) {
        const titleMatch = block.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bresult__a\b[^"']*["'][^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/i);
        if (!titleMatch)
            continue;
        const rawHref = decodeHtml(titleMatch[1] || titleMatch[2] || '');
        let resolved = '';
        try {
            resolved = unwrapExternalRedirect(new URL(rawHref, searchUrl).href);
        }
        catch {
            continue;
        }
        if (!resolved || !URL.canParse(resolved))
            continue;
        const parsed = new URL(resolved);
        const host = parsed.hostname.toLowerCase();
        if (host === 'localhost' || host.endsWith('.local') || (isIP(host) && isPrivateIp(host)))
            continue;
        if (isSocialPostUrl(resolved) || isSkippableCandidateUrl(resolved))
            continue;
        const normKey = normalizeComparableUrl(resolved);
        if (seen.has(normKey))
            continue;
        seen.add(normKey);
        const title = decodeHtml(titleMatch[3] || '').slice(0, 180);
        const snippetMatch = block.match(/class\s*=\s*["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
        const snippet = decodeHtml(snippetMatch?.[1] || '').slice(0, 280);
        out.push({ url: resolved, title, snippet });
        if (out.length >= 8)
            break;
    }
    return out;
}
export async function searchApplyUrlCandidates(company, role, location) {
    const cleanCompany = company.replace(/\s+/g, ' ').trim();
    const cleanRole = role.replace(/\s+/g, ' ').trim();
    if (!cleanCompany || !cleanRole)
        return [];
    const cleanLoc = location && !/^(?:unspecified|unknown|remote)$/i.test(location.trim()) ? location.trim() : '';
    const queries = [
        `"${cleanCompany}" "${cleanRole}" careers OR apply OR jobs`,
        [cleanCompany, cleanRole, cleanLoc, 'apply'].filter(Boolean).join(' '),
    ];
    const seen = new Set();
    const out = [];
    const results = await Promise.all(queries.map(async (q) => {
        const searchUrl = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q);
        try {
            const { html } = await fetchPageHtml(searchUrl);
            return parseDuckDuckGoResults(html, searchUrl);
        }
        catch {
            return [];
        }
    }));
    for (const item of results.flat()) {
        const normKey = normalizeComparableUrl(item.url);
        if (seen.has(normKey))
            continue;
        seen.add(normKey);
        out.push(item);
        if (out.length >= 8)
            break;
    }
    return out;
}
function needsMediaBackup(text) {
    const clean = text.trim();
    if (!clean || clean.length < 120)
        return true;
    if (/\bcomment\s+["']?[a-z0-9_-]{2,20}["']?\s+(?:below|to get|for link)/i.test(clean) && clean.length < 220)
        return true;
    return false;
}
export async function fetchPublicPostContent(rawUrl, options = {}) {
    const includeMedia = options.includeMedia ?? true;
    const isMocked = 'mock' in globalThis.fetch && Boolean(globalThis.fetch.mock);
    const enableYtDlp = options.enableYtDlp ?? (process.env.NODE_ENV !== 'test' && !isMocked);
    const runYtDlp = options.ytDlpExtractor ?? extractViaYtDlp;
    const canonicalUrl = canonicalizePublicPostUrl(rawUrl);
    if (!URL.canParse(canonicalUrl))
        return { canonicalUrl: rawUrl, text: '', mediaParts: [] };
    let resolvedUrl = canonicalUrl;
    const parsedInitial = new URL(canonicalUrl);
    const isInstagram = /(^|\.)instagram\.com$/i.test(parsedInitial.hostname);
    if (isInstagram && /^\/share\//i.test(parsedInitial.pathname)) {
        try {
            const probe = await fetchPageHtml(canonicalUrl, fetchUserAgents[0]);
            if (probe.finalUrl && !/accounts\/login/i.test(probe.finalUrl)) {
                resolvedUrl = canonicalizePublicPostUrl(probe.finalUrl);
            }
        }
        catch {
            /* Continue with canonicalUrl */
        }
    }
    let bestText = '';
    const videoUrls = [];
    const imageUrls = [];
    const mediaParts = [];
    let attempts = 0;
    let nonEmptyHtml = 0;
    const outcomes = [];
    if (isInstagram && enableYtDlp) {
        const yd = await runYtDlp(resolvedUrl, { includeMedia, sessionId: env.INSTAGRAM_SESSION_ID });
        outcomes.push(yd.outcome);
        if (yd.text && yd.text.length > bestText.length)
            bestText = yd.text;
        if (yd.thumbnailUrl && !imageUrls.includes(yd.thumbnailUrl))
            imageUrls.push(yd.thumbnailUrl);
        if (yd.mediaPart)
            mediaParts.push(yd.mediaPart);
    }
    const parsed = new URL(resolvedUrl);
    const candidates = [];
    if (/(^|\.)instagram\.com$/i.test(parsed.hostname)) {
        const reelMatch = parsed.pathname.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
        if (reelMatch?.[1]) {
            const code = reelMatch[1];
            candidates.push(`https://www.instagram.com/reel/${code}/embed/captioned/`);
            candidates.push(`https://www.instagram.com/reel/${code}/embed/`);
            candidates.push(`https://www.instagram.com/p/${code}/embed/captioned/`);
        }
    }
    else if (parsed.hostname === 't.me' && /^\/[^/]+\/\d+/.test(parsed.pathname)) {
        candidates.push(`https://t.me${parsed.pathname}?embed=1`);
    }
    candidates.push(resolvedUrl);
    const enoughAlready = () => bestText.length >= 160 && (!includeMedia || !needsMediaBackup(bestText) || mediaParts.length > 0);
    if (/(^|\.)instagram\.com$/i.test(parsed.hostname) && !enoughAlready()) {
        const oembed = await fetchInstagramOembed(resolvedUrl);
        outcomes.push(oembed.outcome);
        if (oembed.text && oembed.text.length > bestText.length)
            bestText = oembed.text;
        if (oembed.thumbnailUrl && !imageUrls.includes(oembed.thumbnailUrl))
            imageUrls.push(oembed.thumbnailUrl);
    }
    if (!enoughAlready()) {
        let consecutiveNetErrors = 0;
        for (const target of [...new Set(candidates)]) {
            for (const ua of fetchUserAgents) {
                attempts++;
                try {
                    const { html, outcome } = await fetchPageHtml(target, ua);
                    outcomes.push(outcome);
                    if (!html) {
                        if (!/^\d{3}/.test(outcome)) {
                            consecutiveNetErrors++;
                            if (consecutiveNetErrors >= 3)
                                break;
                        }
                        continue;
                    }
                    consecutiveNetErrors = 0;
                    nonEmptyHtml++;
                    const extracted = extractPostTextFromHtml(html, target);
                    if (extracted && !isLoginWall(extracted) && extracted.length > bestText.length) {
                        bestText = extracted;
                    }
                    if (includeMedia) {
                        const media = extractPostMediaFromHtml(html);
                        for (const v of media.videoUrls)
                            if (!videoUrls.includes(v))
                                videoUrls.push(v);
                        for (const img of media.imageUrls)
                            if (!imageUrls.includes(img))
                                imageUrls.push(img);
                    }
                    if (bestText.length >= 200 && (!includeMedia || !needsMediaBackup(bestText) || mediaParts.length > 0 || videoUrls.length > 0)) {
                        break;
                    }
                }
                catch (err) {
                    outcomes.push(formatNetError(err));
                    consecutiveNetErrors++;
                    if (consecutiveNetErrors >= 3)
                        break;
                }
            }
            if (consecutiveNetErrors >= 3)
                break;
            if (bestText.length >= 200 && (!includeMedia || !needsMediaBackup(bestText) || mediaParts.length > 0 || videoUrls.length > 0)) {
                break;
            }
        }
    }
    if (includeMedia && !mediaParts.length && needsMediaBackup(bestText)) {
        for (const vUrl of videoUrls.slice(0, 2)) {
            const part = await fetchPublicMediaPart(vUrl, 'video');
            if (part) {
                mediaParts.push(part);
                break;
            }
        }
        if (!mediaParts.length) {
            for (const imgUrl of imageUrls.slice(0, 2)) {
                const part = await fetchPublicMediaPart(imgUrl, 'image');
                if (part) {
                    mediaParts.push(part);
                    break;
                }
            }
        }
    }
    if (bestText && options.includeMedia !== false) {
        const crawled = await crawlExternalCaptionUrls(bestText);
        if (crawled)
            bestText = bestText + '\n\n' + crawled;
    }
    console.info('[publicPost]', resolvedUrl, `attempts=${attempts}`, `html=${nonEmptyHtml}`, `text=${bestText.length}`, `videos=${videoUrls.length}`, `images=${imageUrls.length}`, `mediaParts=${mediaParts.length}`, `outcomes=${outcomes.slice(0, 8).join(',')}`);
    return { canonicalUrl: resolvedUrl, text: bestText, mediaParts };
}
export async function fetchPublicPostText(rawUrl) {
    const content = await fetchPublicPostContent(rawUrl, { includeMedia: false });
    return content.text;
}
const skillScanRegex = /\b(?:React(?:\.js)?|TypeScript|JavaScript|Next\.js|Node\.js|Angular|Vue(?:\.js)?|Svelte|Python|Java|Go|Golang|Rust|Ruby|Rails|PHP|Laravel|Swift|Kotlin|Flutter|React Native|Django|FastAPI|Flask|Spring(?:\s+Boot)?|Express|GraphQL|REST|HTML|CSS|Tailwind(?:\s*CSS)?|Redux|SQL|PostgreSQL|MySQL|SQLite|MongoDB|Redis|Kafka|RabbitMQ|Docker|Kubernetes|Terraform|AWS|GCP|Azure|Linux|Git|CI\/CD|Playwright|Cypress|Jest|PyTorch|TensorFlow|Figma|Excel|Salesforce)\b/gi;
export function fallbackLeadFromSource(sourceText, sourceUrl, hasFile = false) {
    const clean = (sourceText || '').replace(/\s+/g, ' ').trim();
    const isIg = Boolean(sourceUrl && /(^|\.)instagram\.com$/i.test(new URL(sourceUrl).hostname));
    const companyMatch = sourceText?.match(/(?:^|\n)\s*(?:company|employer|organization)\s*[:\-]\s*([^\n|,;]{2,90})/i)?.[1]?.trim() ||
        clean.match(/\b([A-Z][\w&.-]+(?: [A-Z][\w&.-]+){0,3}) (?:is )?hiring\b/)?.[1] ||
        clean.match(/\b(?:at|@|join)\s+([A-Z][A-Za-z0-9&.\- ]{1,40})(?=[,.;!|\n]|$|\s+(?:is|for|in|as)\b)/)?.[1]?.trim() ||
        clean.match(/^([A-Z][A-Za-z0-9&.\- ]{1,40})\s+is\s+hiring\b/i)?.[1]?.trim() ||
        clean.match(/^([^:]+?)\s+on\s+Instagram\b/i)?.[1]?.trim();
    const roleMatch = sourceText?.match(/(?:^|\n)\s*(?:role|position|job title)\s*[:\-]\s*([^\n|,;]{2,100})/i)?.[1]?.trim() ||
        clean.match(/\b(?:hiring|looking for|seeking|role\s*:|position\s*:)\s+(?:a|an)?\s*([A-Za-z0-9/+.\- ]{3,65}?)(?=[,.;!|\n]|$|\s+(?:at|in|with|for)\b)/i)?.[1]?.trim();
    const email = clean.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || '';
    const externalApply = pickBestExternalApplyUrl(sourceText, sourceUrl);
    const directApplyFromSource = sourceUrl && !isSharedPostUrl(sourceUrl, sourceUrl) ? sourceUrl : '';
    const skills = [...new Set(clean.match(skillScanRegex) || [])];
    const workMode = /\bremote\b/i.test(clean) ? 'REMOTE' : /\bhybrid\b/i.test(clean) ? 'HYBRID' : /\b(?:onsite|on-site)\b/i.test(clean) ? 'ONSITE' : 'UNKNOWN';
    const experienceLevel = /\bintern(?:ship)?\b/i.test(clean) ? 'INTERN'
        : /\b(?:fresher|new grad|entry[- ]level)\b/i.test(clean) ? 'FRESHER'
            : /\b(?:junior|jr)\b/i.test(clean) ? 'JUNIOR'
                : /\b(?:senior|sr|staff|lead)\b/i.test(clean) ? 'SENIOR'
                    : /\bmid[- ]level\b/i.test(clean) ? 'MID'
                        : 'UNKNOWN';
    const experienceText = clean.match(/\b\d{1,2}(?:\s*[-–—]\s*\d{1,2})?\+?\s*(?:years?|yrs?)\b(?:\s+of)?(?:\s+\w+){0,3}\s+experience/i)?.[0] || '';
    const compensation = clean.match(/\b(?:CTC|salary|stipend|compensation|pay)\s*[:=-]?\s*[^.;\n]{2,60}/i)?.[0]?.trim() || '';
    const location = clean.match(/\b(?:Bengaluru|Bangalore|Mumbai|Delhi|NCR|Hyderabad|Pune|Chennai|India|Remote|Worldwide)\b/i)?.[0] || '';
    const fallbackCompany = companyMatch || (isIg ? 'Instagram Reel' : hasFile ? 'Forwarded Clip' : sourceUrl ? new URL(sourceUrl).hostname.replace(/^www\./, '') : 'Saved Lead');
    const fallbackRole = roleMatch || (isIg ? 'Saved Hiring Reel' : hasFile ? 'Forwarded Hiring Clip' : 'Saved Hiring Post');
    const summary = clean
        ? (clean.length > 360 ? clean.slice(0, 360).replace(/\s+\S*$/, '') + '…' : clean)
        : 'Saved from Telegram/web capture. Click Re-extract AI to parse full details once Gemini is available.';
    return {
        company: fallbackCompany.slice(0, 120),
        role: fallbackRole.slice(0, 120),
        location,
        workMode,
        experienceLevel,
        summary,
        compensation,
        experienceText,
        eligibility: '',
        deadline: '',
        recruiterEmail: email,
        applyUrl: externalApply || directApplyFromSource,
        skills,
    };
}
