import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeApisGuruDirectory, normalizeOpenApiCatalogIndex } from '../src/marketplace/api-catalog-import.js';
import { readFile } from 'node:fs/promises';
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/060_unified_api_catalog.sql',import.meta.url),'utf8');
const sellerUi=await readFile(new URL('../public/seller.js',import.meta.url),'utf8');

const directory={
 'example.com':{
  'example.com:petstore':{
   versions:{
    '1.0.0':{
     swaggerUrl:'https://api.apis.guru/v2/specs/example.com/petstore/1.0.0/openapi.json',
     info:{title:'Pet Store API',description:'Public pet inventory API',version:'1.0.0',license:{name:'Apache-2.0',url:'https://example.com/license'}},
     'x-preferred':true,
     'x-apisguru-categories':['Developer tools'],
     'x-origin':[{format:'openapi',url:'https://example.com/openapi.json'}]
    }
   }
  }
 }
};

test('normalizes public APIs.guru entries into safe catalog metadata',()=>{
 const entries=normalizeApisGuruDirectory(directory);
 assert.equal(entries.length,1);
 assert.equal(entries[0].sourceItemKey,'example.com/example.com:petstore');
 assert.equal(entries[0].name,'Pet Store API');
 assert.equal(entries[0].category,'Developer tools');
 assert.equal(entries[0].specUrl,'https://api.apis.guru/v2/specs/example.com/petstore/1.0.0/openapi.json');
 assert.equal(entries[0].licenseName,'Apache-2.0');
});

test('prefers preferred API versions and excludes non-HTTPS specification URLs',()=>{
 const input=structuredClone(directory);
 input['example.com']['example.com:petstore'].versions['2.0.0']={swaggerUrl:'http://internal.example/openapi.json',info:{title:'Bad URL'}};
 assert.equal(normalizeApisGuruDirectory(input).length,1);
 assert.equal(normalizeApisGuruDirectory(input)[0].apiVersion,'1.0.0');
});

test('normalizes OpenAPI Catalog full-index entries and categories',()=>{
 const entries=normalizeOpenApiCatalogIndex('# Catalog\\n## Cloud & Infrastructure (2)\\n- [Kubernetes](https://openapicatalog.com/apis/kubernetes) (kubernetes): Cluster API\\n');
 assert.equal(entries.length,1);
 assert.equal(entries[0].name,'Kubernetes');
 assert.equal(entries[0].providerName,'kubernetes');
 assert.equal(entries[0].category,'Cloud & Infrastructure');
 assert.equal(entries[0].specUrl,'https://openapicatalog.com/apis/kubernetes/openapi.json');
});

test('rejects malformed directory payloads',()=>{
 assert.throws(()=>normalizeApisGuruDirectory(null),/Invalid APIs.guru/);
 assert.throws(()=>normalizeApisGuruDirectory([]),/Invalid APIs.guru/);
});

test('catalog discovery is integrated with Seller claims and Admin review, not auto-published',()=>{
 assert.match(server,/api\\/v1\\/admin\\/api-library\\/import/);
 assert.match(server,/api\\/v1\\/publisher\\/api-library\\/:id\\/claim/);
 assert.match(server,/api\\/v1\\/admin\\/api-library\\/claims\\/:id\\/review/);
 assert.match(server,/fetchCatalogOpenApiSpec\\(entry\\.spec_url\\)/);
 assert.match(server,/Configure Basic, Plus and Pro pricing/);
 assert.match(migration,/status text NOT NULL DEFAULT 'discovered'/);
 assert.match(migration,/status text NOT NULL DEFAULT 'pending'/);
 assert.match(sellerUi,/data-library-claim/);
 assert.match(sellerUi,/data-library-import/);
 assert.match(server,/MARKETPLACE_COMMISSION_BPS\\|\\|'1500'/);
});
