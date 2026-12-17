'use strict';
const fs=require('node:fs'),path=require('node:path'),esbuild=require('esbuild');
const root=path.resolve(__dirname,'..'),dir=path.join(root,'src-tauri/resources/compat');
fs.mkdirSync(dir,{recursive:true});
for (const [entry,out] of [
    ['tauri-desktop/host.cjs','host.cjs'],
    ['src/archive-preview-worker.js','archive-preview-worker.js'],
    ['src/file-preview-worker.js','file-preview-worker.js']
]) esbuild.buildSync({absWorkingDir:root,entryPoints:[entry],outfile:path.join(dir,out),
    bundle:true,platform:'node',format:'cjs',target:'node18',legalComments:'external'});
fs.copyFileSync(path.join(root,'tauri-desktop/official-plugin-key.pem'),path.join(dir,'official-plugin-key.pem'));
fs.copyFileSync(path.join(root,'src/marketplace-public-key.pem'),path.join(dir,'marketplace-public-key.pem'));
