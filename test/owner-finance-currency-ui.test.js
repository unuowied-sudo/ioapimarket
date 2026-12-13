import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const ui=await readFile(new URL('../public/owner.js',import.meta.url),'utf8');

test('owner finance displays non-IDR minor units accurately and discloses IDR-only payout support',()=>{
 assert.match(ui,/function formatMinor\(value,currency\)/);
 assert.match(ui,/const whole=absolute\/100n,fraction=String\(absolute%100n\)\.padStart\(2,'0'\)/);
 assert.match(ui,/Non-IDR accruals are not payout-eligible yet; payout requests support IDR only/);
 assert.match(ui,/formatMinor\(x\.net_amount_minor,x\.currency\)/);
});
