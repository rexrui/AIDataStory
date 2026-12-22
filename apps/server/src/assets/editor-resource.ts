import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

// Serve exactly the bytes fingerprinted at startup; never cache workspace HTML.
export const editorBytes=readFileSync(new URL('../../../web/vendor/document-editor.mjs',import.meta.url));
export const editorURL='/document-editor.mjs?v='+createHash('sha256').update(editorBytes).digest('hex').slice(0,16);
