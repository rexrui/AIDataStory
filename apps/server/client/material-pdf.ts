import { arrayBuffer } from 'node:stream/consumers';

// One document per restricted Node process. Reserve stdout for the result,
// including during module initialization (PDF.js normally logs a warning).
console.log = console.warn = console.error = () => {};
Reflect.deleteProperty(globalThis, 'fetch');
const limit = Number(process.argv[2]);
declare const MATERIAL_CMAPS: Readonly<Record<string,string>>;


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
      async fetch({kind, filename}: {kind:string; filename:string}) {
        if (kind !== 'cMapUrl' || !Object.hasOwn(MATERIAL_CMAPS, filename)) {
          throw new Error('External resources disabled');
        }
        return new Uint8Array(Buffer.from(MATERIAL_CMAPS[filename], 'base64'));
      }
    },
  });
  try {
    const doc = await task.promise;
    let remaining = limit;
    const result = [];
    const requested = JSON.parse(process.argv[3]);
    if (requested === 'all' && doc.numPages > 500) throw Error('Too many pages');
    const pages = requested === 'all' ? Array.from({length:doc.numPages}, (_,i)=>i+1) : requested;
    for (const n of pages) {
      const row = { page: n, text: '', truncated: remaining === 0 };
      result.push(row);
      if (!remaining || n > doc.numPages) continue;
      try {
        const page = await doc.getPage(n);
        for await (const { items } of page.streamTextContent().values({ preventCancel: true })) {
          for (const item of items) {
            if (!('str' in item)) continue;
            const chunk = item.str + (item.hasEOL ? '\n' : '');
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
  } finally {
    await task.destroy();
  }
}

try {
  process.stdout.write(JSON.stringify(await extract()));
} catch {
  process.exitCode = 1;
}
