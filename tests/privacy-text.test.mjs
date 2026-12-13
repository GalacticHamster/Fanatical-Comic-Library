// The Options privacy paragraph describes purchase sharing as the code implements it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const privacy = /<h2>Privacy<\/h2>\s*<p>([\s\S]*?)<\/p>/u.exec(read('src/options.html'))?.[1] ?? '';

test('Options says automatic sharing is on by default, as the sharing preference and PRIVACY.md do', () => {
  assert.match(read('src/purchase-sync.js'), /const initial=\{version:1,humble:true,fanatical:true\}/u, 'sharing starts on for both providers');
  assert.match(read('PRIVACY.md'), /\*\*Automatic local sharing is on by default\*\*/u);
  assert.match(privacy, /Automatic sharing of saved purchases is on by default/u);
  assert.doesNotMatch(privacy, /after you enable automatic sync|Disconnect stops/u);
});

test('the paragraph names the control that actually turns sharing off, and where it is', () => {
  const label = "'Automatically share purchases with Galactic Library'";
  assert.ok(read('src/purchase-sync-ui.js').includes(label), 'the sharing checkbox label');
  assert.ok(privacy.includes('clear Automatically share purchases with Galactic Library in the Galactic Library connection section'));
  assert.match(read('src/options.html'), /<h2>Galactic Library connection<\/h2>/u);
  assert.match(privacy, /purchases already shared are kept in both extensions/u);
});
