import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeApisGuruDirectory } from '../src/marketplace/api-catalog-import.js';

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

test('rejects malformed directory payloads',()=>{
 assert.throws(()=>normalizeApisGuruDirectory(null),/Invalid APIs.guru/);
 assert.throws(()=>normalizeApisGuruDirectory([]),/Invalid APIs.guru/);
});
