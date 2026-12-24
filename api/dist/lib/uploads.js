import yauzl from 'yauzl';
import { SaxesParser } from 'saxes';
import { HttpError } from '../middleware/errorHandler.js';
import { z } from 'zod';
const maxFile = 4 * 1024 * 1024;
export const fileSchema = z.object({ name: z.string().min(1).max(255), base64: z.string().min(4).max(Math.ceil(maxFile / 3) * 4) }).strict();
function bytes(file) {
    const data = Buffer.from(file.base64, 'base64');
    if (data.length > maxFile)
        throw new HttpError(413, 'Choose a file of 4 MB or less.');
    if (!data.length || data.toString('base64') !== file.base64)
        throw new HttpError(400, 'File encoding is invalid.');
    return data;
}
async function docxText(data) {
    const archive = await yauzl.fromBufferPromise(data);
    try {
        if (archive.entryCount > 3000)
            throw new Error();
        for await (const entry of archive.eachEntry()) {
            if (entry.fileName !== 'word/document.xml')
                continue;
            if (entry.uncompressedSize > 8 * 1024 * 1024)
                throw new Error();
            const stream = await archive.openReadStreamPromise(entry);
            const parser = new SaxesParser({ xmlns: true });
            const decoder = new TextDecoder('utf-8', { fatal: true });
            const chunks = [];
            let inText = false;
            parser.on('doctype', () => { throw new Error(); });
            parser.on('opentag', t => { inText = t.local === 't'; });
            parser.on('text', t => { if (inText)
                chunks.push(t); });
            parser.on('closetag', t => { if (t.local === 'p')
                chunks.push('\n'); inText = false; });
            for await (const chunk of stream)
                parser.write(decoder.decode(chunk, { stream: true }));
            parser.write(decoder.decode()).close();
            return chunks.join('').trim();
        }
        throw new Error();
    }
    finally {
        archive.close();
    }
}
export async function resumePart(file) {
    const data = bytes(file);
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext === 'pdf' && data.subarray(0, 5).toString() === '%PDF-')
        return { inlineData: { mimeType: 'application/pdf', data: file.base64 } };
    try {
        const text = ext === 'docx' ? await docxText(data) : ext === 'txt' ? new TextDecoder('utf-8', { fatal: true }).decode(data).trim() : '';
        if (text && !text.includes('\0'))
            return { text };
    }
    catch { /* Map unsupported documents to a recoverable input error. */ }
    throw new HttpError(422, 'Choose a readable PDF, DOCX or UTF-8 TXT resume, or paste its text.');
}
export function reelPart(file) {
    const data = bytes(file);
    if (!file.name.toLowerCase().endsWith('.mp4') || data.subarray(4, 8).toString() !== 'ftyp')
        throw new HttpError(422, 'Choose an MP4 clip or paste its caption.');
    return { inlineData: { mimeType: 'video/mp4', data: file.base64 } };
}
export function mediaPart(file) {
    const data = bytes(file);
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.mp4') && data.subarray(4, 8).toString() === 'ftyp') {
        return { inlineData: { mimeType: 'video/mp4', data: file.base64 } };
    }
    if ((lower.endsWith('.jpg') || lower.endsWith('.jpeg')) && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
        return { inlineData: { mimeType: 'image/jpeg', data: file.base64 } };
    }
    if (lower.endsWith('.png') && data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
        return { inlineData: { mimeType: 'image/png', data: file.base64 } };
    }
    if (lower.endsWith('.webp') && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') {
        return { inlineData: { mimeType: 'image/webp', data: file.base64 } };
    }
    throw new HttpError(422, 'Choose an MP4 clip, image screenshot, or paste the caption.');
}
