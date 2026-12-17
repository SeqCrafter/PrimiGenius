'use strict';
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const src = path.join(root, 'src'), output = path.join(root, 'dist/tauri-ui');
const shim = path.join(root, 'tauri-desktop');
const aliases = {
    electron: 'desktop.cjs', path: 'path.cjs', fs: 'files.cjs', os: 'os.cjs',
    crypto: 'crypto.cjs', url: 'url.cjs', events: 'events.cjs'
};
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
fs.cpSync(path.join(shim, 'frames'), output, { recursive: true });
fs.cpSync(path.join(src, 'vendor'), path.join(output, 'vendor'), { recursive: true });
for (const name of ['index.html', 'editor.html', 'styles.css', 'special-preview-frame.js', 'vector-geometry-worker.js', 'vector-codecs.js']) {
    let body = fs.readFileSync(path.join(src, name), 'utf8');
    if (name === 'index.html') {
        // Remove the entire navigation column so the remaining controls close the gap.
        // The shared desktop source keeps its original menu in non-Tauri builds.
        const community = /^\s*<!-- tauri:omit-community:start -->[\s\S]*?<!-- tauri:omit-community:end -->[^\S\n]*\n/m;
        if (!community.test(body)) throw new Error('Tauri Community menu markers missing');
        body = body.replace(community, '\n');
    }
    if (name.endsWith('.html')) {
        body = body.replace(/    <script>\s*\/\/ Mark this as a standalone editor window[\s\S]*?<\/script>\s*/u, '');
        body = body.replace('src="renderer.js"', 'defer src="renderer.js"');
        body = body.replace('</head>', '    <link rel="stylesheet" href="vendor/file-preview/tabulator.min.css">\n</head>');
    }
    fs.writeFileSync(path.join(output, name), body);
}
for (const [file, pkg] of [['jszip.min.js','jszip/dist/jszip.min.js'], ['docx-preview.min.js','docx-preview']]) {
    const from = require.resolve(pkg);
    fs.copyFileSync(pkg === 'docx-preview' ? path.join(path.dirname(from), file) : from, path.join(output, 'vendor/file-preview', file));
}
esbuild.build({
    absWorkingDir: root,
    entryPoints: ['tauri-desktop/entry.cjs'],
    outfile: path.join(output, 'renderer.js'),
    bundle: true, platform: 'browser', target: ['safari16.4'], legalComments: 'external',
    define: { __dirname: JSON.stringify(''), 'process.env.NODE_ENV': JSON.stringify('production') },
    plugins: [{ name: 'tauri-desktop-adapters', setup(build) {
        build.onResolve({filter: /^node:buffer$/}, () => ({ path: require.resolve('buffer/') }));
        build.onResolve({filter: /^(electron|path|fs|os|crypto|url|events)$/}, args => ({ path: path.join(shim, aliases[args.path]) }));
    }}],
}).catch(error => { console.error(error); process.exitCode = 1; });
