'use strict';
// Puts everything from src/ into one self-contained helper.html.
// Usage: node scripts/build.js [--check]   (--check only compares, for CI and tests)

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, 'src', name), 'utf8').replace(/\r\n/g, '\n');

function build() {
  return read('index.html').replace(/\/\*\{\{([\w.]+)\}\}\*\//g, (_, name) => {
    const text = read(name);
    if (/<\/(script|style)/i.test(text)) throw new Error(`${name} would close its own tag`);
    return `\n${text.trimEnd()}\n`;
  });
}

if (require.main === module) {
  const target = path.join(root, 'helper.html');
  const html = build();
  if (/https?:\/\/(?!github\.com|www\.w3\.org)/.test(html.replace(/<!--[\s\S]*?-->/g, ''))) {
    throw new Error('helper.html must not load anything from the network');
  }
  if (process.argv.includes('--check')) {
    const same = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n') === html;
    console.log(same ? 'helper.html is up to date' : 'helper.html is stale: run npm run build');
    process.exit(same ? 0 : 1);
  }
  fs.writeFileSync(target, html);
  console.log(`helper.html: ${(html.length / 1024).toFixed(0)} KB`);
}

module.exports = { build };
