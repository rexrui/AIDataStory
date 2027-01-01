import { createHash } from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {mkdir,copyFile,readdir,readFile} from 'node:fs/promises';
const root=new URL('../',import.meta.url),web=new URL('../../web/',import.meta.url);
await mkdir(new URL('vendor/',web),{recursive:true});
for(const [input,output]of [['client/document-editor.mjs','document-editor.mjs'],['client/markdown-desk.mjs','markdown-desk.mjs'],['client/attachment-viewer.mjs','attachment-viewer.mjs']]){
 await build({entryPoints:[new URL(input,root).pathname],outfile:new URL('vendor/'+output,web).pathname,external:['./markdown-desk.mjs'],bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',logLevel:'warning'});
}
await copyFile(new URL('node_modules/pdfjs-dist/build/pdf.worker.min.mjs',root),new URL('vendor/document-worker.mjs',web));
// Bundle the shared parser into dist so production doesn't need browser dev dependencies.
await build({
 entryPoints:[new URL('client/markdown-renderer.mjs',root).pathname],
 outfile:new URL('dist/assets/markdown-renderer.mjs',root).pathname,
 bundle:true,format:'esm',platform:'node',target:'node24',minify:true,legalComments:'eof',logLevel:'warning',
});
// The server's text-only subprocess ships independently of the browser viewer.
await build({
 entryPoints:[new URL('client/extract-pdf.mjs',root).pathname],
 outfile:new URL('dist/knowledge/extract-pdf.mjs',root).pathname,
 bundle:true,format:'esm',platform:'node',target:'node24',minify:true,legalComments:'eof',logLevel:'warning',
});

// Selected pages have a separate entry to preserve the indexing worker.
// Only mapped names from the pinned PDF.js package are available in the sandbox.
const cmapDir=new URL('node_modules/pdfjs-dist/cmaps/',root);
const maps={};
for(const name of (await readdir(cmapDir)).sort()){
 if(name.endsWith('.bcmap'))maps[name]=await readFile(new URL(name,cmapDir),'base64');
}
const cmapLicense=await readFile(new URL('LICENSE',cmapDir),'utf8');
await build({
 define:{MATERIAL_CMAPS:JSON.stringify(maps)},
 footer:{js:'/*\n'+cmapLicense+'\n*/'},
 entryPoints:[new URL('client/material-pdf.ts',root).pathname],
 outfile:new URL('dist/knowledge/material-pdf.js',root).pathname,
 bundle:true,format:'esm',platform:'node',target:'node24',minify:true,legalComments:'eof',logLevel:'warning',
});

// The discovery entry imports the graph and filters via root-relative public URLs.
// Resolve those locally at build time to avoid a second wave of module requests.
await build({
 entryPoints:[fileURLToPath(new URL('product-discovery.mjs',web))],
 outfile:fileURLToPath(new URL('dist/assets/discovery-client.mjs',root)),
 bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',
 plugins:[{name:'product-web',setup(builder){
  builder.onResolve({filter:/^\/[a-z0-9-]+\.mjs$/},args=>({path:fileURLToPath(new URL(args.path.slice(1),web))}));
 }}]
});
// Keep the exact authenticated asset allowlist inside the server bundle.
const ui = await build({
 entryPoints:{sociosync:new URL('client/sociosync/ui/main.tsx',root).pathname},
 outdir:fileURLToPath(web), entryNames:'sociosync-[hash]', chunkNames:'sociosync-chunk-[hash]',
 bundle:true,format:'esm',splitting:true,metafile:true,platform:'browser',target:'es2022',minify:true,legalComments:'eof'
});
const cssSource=new URL('client/sociosync/ui/style.css',root);
const css='sociosync-'+createHash('sha256').update(await readFile(cssSource)).digest('hex').slice(0,16)+'.css';
await copyFile(cssSource,new URL(css,web));
const outputs=ui.metafile.outputs;
const filename=path=>path.split('/').pop();
const entry=Object.keys(outputs).find(path=>outputs[path].entryPoint?.endsWith('/main.tsx'));
const preload=new Set();
function dependencies(path){
 for(const item of outputs[path].imports){
  if(item.kind==='import-statement'&&!preload.has(item.path)){
   preload.add(item.path);
   dependencies(item.path);
  }
 }
}
dependencies(entry);
const manifest={entry:filename(entry),css,files:[css,...Object.keys(outputs).map(filename)],preload:[...preload].map(filename)};
// OW4 shares the server's model. Only sharp requires a native runtime package.
await build({entryPoints:[new URL('src/sociosync.ts',root).pathname],outfile:new URL('dist/sociosync.js',root).pathname,
  // Shared platform modules are compiled by tsc next to this bundle.
  plugins:[{name:'platform-assets',setup(build){
    build.onResolve({filter:/^\.\.\/assets\//},({path})=>({path:path.slice(1),external:true}));
  }}],
  define:{SOCIO_FILES:JSON.stringify(manifest)},bundle:true,platform:'node',format:'esm',target:'node24',external:['sharp'],legalComments:'eof'});

for (const name of ['sandbox-host','sandbox-frame']) {
 await build({entryPoints:[new URL('client/'+name+'.mjs',root).pathname],
  outfile:new URL('dist/assets/'+name+'.js',root).pathname,bundle:true,format:'iife',
  platform:'browser',target:'es2022',minify:true,legalComments:'eof'});
}
