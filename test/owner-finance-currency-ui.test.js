import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const ui=await readFile(new URL('../public/owner.js',import.meta.url),'utf8');

test('owner console shows USD commission earnings with exact minor units',()=>{
 assert.match(ui,/function formatMinor\(value,currency\)/);
 assert.match(ui,/whole=absolute\/100n,fraction=String\(absolute%100n\)\.padStart\(2,'0'\)/);
 assert.match(ui,/\$\('balance'\)\.textContent=usd\(d\.balances\?\.USD\)/);
});
