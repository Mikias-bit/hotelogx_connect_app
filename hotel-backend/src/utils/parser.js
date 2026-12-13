import { PDFParse } from 'pdf-parse';
import JSZip from 'jszip';

// Parse document content only. Corrupt/binary files never become hotel facts.
export async function parseFile(file) {
  if (!file?.buffer) throw new Error('No file buffer provided');
  const ext = (file.originalname || '').split('.').pop().toLowerCase();
  const allowed = { pdf: ['application/pdf'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], txt: ['text/plain'], csv: ['text/csv', 'application/vnd.ms-excel', 'text/plain'] };
  if (!allowed[ext] || (file.mimetype && !allowed[ext].includes(file.mimetype))) throw new Error('Unsupported file type');
  if (file.buffer.length > 10 * 1024 * 1024) throw new Error('File exceeds 10 MB');
  if (ext === 'pdf') {
    const parser = new PDFParse({ data: new Uint8Array(file.buffer) });
    try { return (await parser.getText()).text; } finally { await parser.destroy(); }
  }
  if (ext === 'docx') {
    const zip = await JSZip.loadAsync(file.buffer);
    const document = zip.file('word/document.xml');
    if (!document) throw new Error('Invalid Word document');
    // Avoid expanding an unreasonably large XML member from a small archive.
    if (document._data?.uncompressedSize > 20 * 1024 * 1024) throw new Error('Word document too large');
    const xml = await document.async('string');
    return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')).join(' ');
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
  if (text.includes('\0')) throw new Error('Binary content is not a text document');
  return text;
}
