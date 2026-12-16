import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeApisGuruDirectory, normalizeOpenApiCatalogIndex } from '../src/marketplace/api-catalog-import.js';
import { calculateRevenueSplit } from '../src/marketplace/purchases.js';
import { readFile } from 'node:fs/promises';
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/060_unified_api_catalog.sql',import.meta.url),'utf8');
const sellerUi=await readFile(new URL('../public/seller.js',import.meta.url),'utf8');

const directory={
 'example.com:petstore':{
  added:'2026-01-01T00:00:00.000Z',
  preferred:'1.0.0',
  versions:{
   '1.0.0':{
    swaggerUrl:'https://api.apis.guru/v2/specs/example.com/petstore/1.0.0/openapi.json',
    info:{title:'Pet Store API',description:'Public pet inventory API',version:'1.0.0',license:{name:'Apache-2.0',url:'https://example.com/license'},'x-providerName':'example.com','x-apisguru-categories':['Developer tools'],'x-origin':{format:'openapi',url:'https://example.com/openapi.json'}},
    'x-preferred':true
   }
  }
 }
};

test('normalizes public APIs.guru entries into safe catalog metadata',()=>{
 const entries=normalizeApisGuruDirectory(directory);
 assert.equal(entries.length,1);
 assert.equal(entries[0].sourceItemKey,'example.com:petstore/1.0.0');
 assert.equal(entries[0].providerName,'example.com');
 assert.equal(entries[0].name,'Pet Store API');
 assert.equal(entries[0].category,'Developer tools');
 assert.equal(entries[0].specUrl,'https://api.apis.guru/v2/specs/example.com/petstore/1.0.0/openapi.json');
 assert.equal(entries[0].licenseName,'Apache-2.0');
});

test('imports every valid published API version and excludes non-HTTPS specifications',()=>{
 const input=structuredClone(directory);
 input['example.com:petstore'].versions['1.1.0']={swaggerUrl:'https://api.apis.guru/v2/specs/example.com/petstore/1.1.0/openapi.json',info:{title:'Pet Store API',version:'1.1.0'}};
 input['example.com:petstore'].versions['2.0.0']={swaggerUrl:'http://internal.example/openapi.json',info:{title:'Bad URL'}};
 const entries=normalizeApisGuruDirectory(input);
 assert.equal(entries.length,2);
 assert.deepEqual(entries.map(x=>x.apiVersion).sort(),['1.0.0','1.1.0']);
});

test('normalizes OpenAPI Catalog full-index entries and categories',()=>{
 const entries=normalizeOpenApiCatalogIndex('# Catalog\n## Cloud & Infrastructure (2)\n- [Kubernetes](https://openapicatalog.com/apis/kubernetes) (kubernetes): Cluster API\n');
 assert.equal(entries.length,1);
 assert.equal(entries[0].name,'Kubernetes');
 assert.equal(entries[0].providerName,'kubernetes');
 assert.equal(entries[0].category,'Cloud & Infrastructure');
 assert.equal(entries[0].specUrl,'https://openapicatalog.com/apis/kubernetes/openapi.json');
 assert.equal(entries[0].status,'discovered');
});

test('marks non-OpenAPI protobuf records unsupported instead of claimable',()=>{
 const entries=normalizeOpenApiCatalogIndex('## Developer Tools (1)\n- [example.proto](https://openapicatalog.com/apis/example-proto) (example): Protobuf service\n');
 assert.equal(entries.length,1);
 assert.equal(entries[0].specFormat,'protobuf');
 assert.equal(entries[0].status,'unsupported');
});

test('uses API key as the directory identity and imports only valid version specs',()=>{
 const input={
  'alpha.example:widgets':{
   preferred:'v2',
   versions:{
    v1:{swaggerUrl:'https://api.apis.guru/v2/specs/alpha.example/widgets/v1/swagger.json',info:{title:'Widgets API',version:'v1','x-providerName':'alpha.example','x-apisguru-categories':['productivity']},'x-preferred':'false'},
    v2:{swaggerUrl:'https://api.apis.guru/v2/specs/alpha.example/widgets/v2/swagger.json',info:{title:'Widgets API',version:'v2','x-providerName':'alpha.example'},'x-preferred':'true'},
    bad:{swaggerUrl:'http://127.0.0.1/openapi.json',info:{title:'Unsafe'}}
   }
  }
 };
 const entries=normalizeApisGuruDirectory(input);
 assert.equal(entries.length,2);
 assert.equal(entries[0].sourceItemKey,'alpha.example:widgets/v2');
 assert.equal(entries[0].rawMetadata.preferred,true);
 assert.equal(entries[1].rawMetadata.preferred,false);
});
test('rejects malformed directory payloads',()=>{
 assert.throws(()=>normalizeApisGuruDirectory(null),/Invalid APIs.guru/);
 assert.throws(()=>normalizeApisGuruDirectory([]),/Invalid APIs.guru/);
});

test('catalog discovery is integrated with Seller claims and Admin review, not auto-published',()=>{
 assert.ok(server.includes("app.post('/api/v1/admin/api-library/import'"));
 assert.ok(server.includes("app.post('/api/v1/admin/api-library/import-url'"));
 assert.ok(server.includes("app.post('/api/v1/publisher/api-library/:id/claim'"));
 assert.ok(server.includes("app.get('/api/v1/admin/api-library/claims'"));
 assert.ok(server.includes("app.post('/api/v1/admin/api-library/claims/:id/review'"));
 assert.ok(server.includes('fetchCatalogOpenApiSpec(candidate.spec_url)'));
 assert.ok(server.includes('Configure Basic, Plus and Pro pricing'));
 assert.ok(server.includes('syncApiCatalogSourcesIfStale()'));
 assert.ok(migration.includes("status text NOT NULL DEFAULT 'discovered'"));
 assert.ok(migration.includes("status text NOT NULL DEFAULT 'pending'"));
 assert.ok(sellerUi.includes('data-library-claim'));
 assert.ok(sellerUi.includes('data-library-import'));
});

test('platform commission is fixed at 15 percent and Seller receives 85 percent',()=>{
 assert.ok(server.includes('const MARKETPLACE_COMMISSION_BPS=1500'));
 assert.deepEqual(calculateRevenueSplit('10000',1500),{
  totalMinor:'10000',platformFeeMinor:'1500',developerEarningMinor:'8500'
 });
});
