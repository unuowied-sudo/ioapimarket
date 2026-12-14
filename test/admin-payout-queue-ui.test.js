import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('payout review controls are admin-only and backed by admin payout endpoints',()=>{
 assert.match(html,/id="payout-review-card"/);
 assert.match(app,/currentUser\?\.role !== 'admin'/);
 assert.match(app,/api\('\/api\/v1\/admin\/payouts'/);
 assert.match(app,/\/api\/v1\/admin\/payouts\/'.*\/review/);
 assert.match(app,/\/api\/v1\/admin\/payouts\/'.*\/settle/);
 assert.match(app,/payout-review-card'\)\.classList\.toggle\('hidden', user\.role !== 'admin'\)/);
});

test('payout queue UI filters beneficiary and status, escapes API data, and masks bank details',()=>{
 assert.match(html,/id="payout-status"/);
 assert.match(html,/value="processing">Processing \/ claimed/);
 assert.match(html,/id="payout-beneficiary"/);
 assert.match(app,/esc\(item\.account_last4/);
 assert.match(app,/esc\(item\.account_name/);
 assert.match(app,/esc\(item\.bank_code/);
 assert.match(app,/account_last4/);
 assert.doesNotMatch(app,/account_number_ciphertext/);
 assert.match(app,/esc\(item\.beneficiary_name/);
 assert.match(app,/esc\(item\.settlement_evidence_reference/);
});

test('payout approval and settlement require explicit confirmations and evidence validation',()=>{
 assert.match(app,/Approve this payout and reserve the funds/);
 assert.match(app,/Record payout failure and keep reserved funds on reconciliation hold/);
 assert.match(app,/evidenceReference\.length<8/);
 assert.match(app,/providerReference\.length<3/);
 assert.match(server,/payout\.reviewed_by===req\.user\.id/);
 assert.match(server,/evidenceReference/);
});

test('full payout destination reveal is audited, no-store and requires dual control',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'");
 const end=server.indexOf("app.get('/api/v1/admin/payout-destinations'",start);
 const route=server.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.match(route,/req\.user\.role!=='admin'/);
 assert.match(route,/payout\.status!=='processing'/);
 assert.match(route,/payout\.execution_claimed_by!==req\.user\.id/);
 assert.match(route,/!payout\.reviewed_by\|\|payout\.reviewed_by===req\.user\.id/);
 assert.match(route,/payout_destination_revealed/);
 assert.match(route,/decryptBankAccount\(destination\.account_number_ciphertext\)/);
 assert.match(route,/Cache-Control','no-store, private/);
 assert.doesNotMatch(route,/JSON\.stringify\(\{[^}]*accountNumber/);
 assert.match(app,/data-payout-reveal/);
 assert.match(app,/reveal-destination/);
 assert.match(app,/panel\.textContent=/);
});
