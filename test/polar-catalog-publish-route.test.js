import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/admin/polar/catalog/:catalogKey/:version/publish'");
const end=server.indexOf("app.post('/api/v1/integrations/polar/webhook'",start);
const route=server.slice(start,end);

test('Polar catalog publication requires explicit admin confirmation and a locked draft',()=>{
 assert.ok(start>=0&&end>start);
 assert.match(route,/req\.body\?\.confirm!==true/);
 assert.match(route,/A valid catalog key, version and explicit confirmation are required/);
 assert.match(route,/req\.user\.role!=='admin'/);
 assert.match(route,/pg_advisory_xact_lock/);
 assert.match(route,/FOR UPDATE/);
 assert.match(route,/catalog\.status==='active'&&catalog\.visibility==='public'/);
 assert.match(route,/alreadyPublished:true/);
 assert.match(route,/catalog\.status!=='draft'\|\|catalog\.visibility!=='draft'/);
 assert.match(route,/status='active',visibility='public',activated_by=\$1/);
 assert.match(route,/billing\.polar_catalog_published/);
});

test('Polar catalog publication blocks parallel active versions and handles uncertain provider outcomes',()=>{
 assert.match(route,/status='active' FOR UPDATE/);
 assert.match(route,/Retire the current active catalog version/);
 assert.match(route,/publishPolarCatalogProduct\(publicationArgs\)/);
 assert.match(route,/providerOutcomeUncertain=true/);
 assert.match(route,/reconciliationRequired:true/);
 assert.match(route,/do not create a replacement product/);
});
