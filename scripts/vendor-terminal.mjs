// Copy only the browser distribution from a verified checkout of Radhouse.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
const dir = join(process.argv[2], 'src/radhouse/chat/static/vendor/xterm');
const manifest = JSON.parse(readFileSync(join(dir, 'versions.json')));
const read = name => {
  const data = readFileSync(join(dir, name));
  if (createHash('sha256').update(data).digest('hex') !== manifest.files[name])
    throw Error(name);
  return data.toString('utf8');
};
const assets = {
  xterm: read('xterm.js'),
  fit: read('addon-fit.js'),
  css: read('xterm.css'),
};
for (const name of ['LICENSE.xterm', 'LICENSE.addon-fit'])
  writeFileSync('LICENSES/' + name + '.txt', read(name));
writeFileSync('src/terminal/vendor.json', JSON.stringify(assets) + '\n');
writeFileSync(
  'src/terminal/versions.json',
  JSON.stringify(manifest, null, 2) + '\n',
);
