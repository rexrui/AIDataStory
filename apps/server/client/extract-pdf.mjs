import { arrayBuffer } from 'node:stream/consumers';

// One document per restricted Node process. Reserve stdout for the result,
// including during module initialization (PDF.js normally logs a warning).
console.log = console.warn = console.error = () => {};
globalThis.fetch = undefined;
const limit = Number(process.argv[2]);
const maxPages = 60;

async function extract() {
  // The legacy build supplies Node 24's missing Uint8Array.toHex. Importing
  // its bundled worker registers the in-process handler for PDF.js.
  await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(await arrayBuffer(process.stdin)), verbosity: 0, stopAtErrors: true,
    useWorkerFetch: false, useSystemFonts: false, useWasm: false, disableFontFace: true,
    disableAutoFetch: true, maxImageSize: 0,
    BinaryDataFactory: class {
      async fetch() { throw new Error('External resources disabled'); }
    },
  });
  try {
    const doc = await task.promise;
    if (process.argv[3]) {
      let remaining = limit;
      const result = [];
      for (const n of JSON.parse(process.argv[3])) {
        const row = { page: n, text: '', truncated: remaining === 0 };
        result.push(row);
        if (!remaining || n > doc.numPages) continue;
        try {
          const page = await doc.getPage(n);
          for await (const { items } of page.streamTextContent().values({ preventCancel: true })) {
            for (const item of items) {
              const chunk = (item.str || '') + (item.hasEOL ? '\n' : '');
              row.text += chunk.slice(0, remaining);
              row.truncated ||= chunk.length > remaining;
              remaining = Math.max(0, remaining - chunk.length);
            }
            if (row.truncated) break;
          }
          page.cleanup();
        } catch { row.text = ''; }
      }
      return result;
    }
    let text = '';
    let separator = '';
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const page = await doc.getPage(n);
      // At the limit let task.destroy() close the stream; iterator cancellation
      // races PDF.js's own close when the final chunk already arrived.
      for await (const { items } of page.streamTextContent().values({ preventCancel: true })) {
        for (const item of items) {
          if (item.str) {
            text += separator + item.str;
            if (text.length > limit) return { text: text.slice(0, limit), truncated: true };
            separator = '';
          }
          if (item.hasEOL && text) separator = '\n';
        }
      }
      page.cleanup();
      if (text) separator = '\n';
    }
    return { text, truncated: doc.numPages > maxPages };
  } finally {
    await task.destroy();
  }
}

try {
  process.stdout.write(JSON.stringify(await extract()));
} catch {
  process.exitCode = 1;
}
