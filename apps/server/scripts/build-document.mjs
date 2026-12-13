import {build} from 'esbuild';
import {mkdir,copyFile} from 'node:fs/promises';
const root=new URL('../',import.meta.url),web=new URL('../../web/',import.meta.url);
await mkdir(new URL('vendor/',web),{recursive:true});
for(const [input,output]of [['client/document-editor.mjs','document-editor.mjs'],['client/attachment-viewer.mjs','attachment-viewer.mjs']]){
 await build({entryPoints:[new URL(input,root).pathname],outfile:new URL('vendor/'+output,web).pathname,bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',logLevel:'warning'});
}
await copyFile(new URL('node_modules/pdfjs-dist/build/pdf.worker.min.mjs',root),new URL('vendor/document-worker.mjs',web));
