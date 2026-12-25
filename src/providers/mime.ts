import type { gmail_v1 } from 'googleapis/build/src/apis/gmail/index.js';
type Part = gmail_v1.Schema$MessagePart;

export function header(part: Part | undefined, name: string) {
  return part?.headers?.find(h => h.name?.toLowerCase() === name)?.value ?? '';
}

function decode(bytes: Buffer, charset: string) {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

export function decodeHeader(value: string) {
  return value.replace(/\?=\s+(?==\?)/g, '?=')
    .replace(/=\?([^?]+)\?([bq])\?([^?]+)\?=/gi, (_, charset, encoding, data: string) => {
      const bytes = encoding.toLowerCase() === 'b' ? Buffer.from(data, 'base64')
        : Buffer.from(data.replaceAll('_', ' ').replace(/=([a-f\d]{2})/gi,
          (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
      return decode(bytes, charset);
    }).replaceAll('\0', '');
}

function htmlText(value: string) {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(?:br|div|p|li|tr|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => {
      if (!name.startsWith('#')) return entities[name] ?? whole;
      const n = Number(name.slice(1).replace(/^x/i, '0x'));
      return n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }).replace(/\n{3,}/g, '\n\n').trim();
}

export async function readText(part: Part, load: (id: string) => Promise<string>): Promise<string> {
  if (part.filename || /^\s*attachment/i.test(header(part, 'content-disposition'))) return '';
  const mime = part.mimeType?.toLowerCase() ?? 'text/plain';
  if (mime.startsWith('multipart/')) {
    const parts = [...part.parts ?? []];
    const alternative = mime === 'multipart/alternative';
    if (alternative) parts.sort((a, b) => Number(b.mimeType === 'text/plain') - Number(a.mimeType === 'text/plain'));
    const texts = [];
    for (const child of parts) {
      const text = await readText(child, load);
      if (!text.trim()) continue;
      if (alternative || mime === 'multipart/related') return text;
      texts.push(text);
    }
    return texts.join('\n\n');
  }
  if (mime !== 'text/plain' && mime !== 'text/html') return '';
  const body = part.body;
  const data = body?.data || (body?.attachmentId ? await load(body.attachmentId) : '');
  const charset = /charset\s*=\s*["']?([^"'\s;]+)/i.exec(header(part, 'content-type'))?.[1] ?? 'utf-8';
  const text = decode(Buffer.from(data, 'base64url'), charset);
  return mime === 'text/html' ? htmlText(text) : text;
}
