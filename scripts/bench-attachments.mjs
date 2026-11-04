import { performance } from 'node:perf_hooks';
import { attachmentInput } from '../bridge/attachments.mjs';

// Valid text PDF: no network, user documents or model calls.
export function samplePdf() {
  const stream = 'BT /F1 12 Tf 40 100 Td (Colab performance fixture) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let text = '%PDF-1.4\n'; const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(text);
  text += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  text += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}

export async function measureAttachment(process) {
  const files = [{ name: 'fixture.pdf', kind: 'pdf', bytes: samplePdf() }];
  let previous = performance.now(), maxHeartbeatDelayMs = 0, ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now(); maxHeartbeatDelayMs = Math.max(maxHeartbeatDelayMs, now - previous - 5);
    previous = now; ticks++;
  }, 5);
  const start = performance.now();
  try {
    const result = await process(files);
    await new Promise(resolve => setTimeout(resolve, 10));
    return { durationMs: performance.now() - start, maxHeartbeatDelayMs, ticks,
      extracted: result[0].text.includes('Colab performance fixture') };
  } finally { clearInterval(timer); }
}

if (process.argv[1]?.endsWith('bench-attachments.mjs')) {
  const { writeFile, mkdir } = await import('node:fs/promises');
  const label = process.argv[2] || 'baseline';
  if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Use a simple benchmark label');
  let processor;
  if (label !== 'baseline') {
    const { AttachmentProcessor } = await import('../bridge/attachment-processor.mjs');
    processor = new AttachmentProcessor();
  }
  try {
    const result = await measureAttachment(files => processor ? processor.process(files) : attachmentInput(files));
    await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
    await writeFile(new URL(`../test-results/attachments-${label}.json`, import.meta.url), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally { processor?.close(); }
}
