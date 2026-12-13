import test from 'node:test';
import assert from 'node:assert/strict';
import { openApiTools, validateOpenApiToolArgs, validateBuyerToolArgs } from '../src/marketplace/buyer-mcp.js';

test('converts OpenAPI operations into namespaced buyer MCP tools',()=>{
 const listing={slug:'weather-api',openapi_document:{openapi:'3.1.0',paths:{
  '/v1/weather/{city}':{get:{operationId:'getWeather',summary:'Get weather',parameters:[
   {name:'city',in:'path',required:true,schema:{type:'string'}},
   {name:'units',in:'query',schema:{type:'string',enum:['metric','imperial']}}
  ]}},
  '/v1/forecast':{post:{operationId:'forecast',requestBody:{content:{'application/json':{schema:{type:'object',properties:{days:{type:'integer'}}}}}}}}
 }}};
 const tools=openApiTools(listing);
 assert.equal(tools.length,2);
 assert.equal(tools[0].name,'weather-api__getWeather');
 assert.deepEqual(tools[0].inputSchema.required,['city']);
 assert.equal(tools[1].inputSchema.properties.body.type,'object');
});

test('does not expose unsafe or unsupported OpenAPI path operations',()=>{
 const listing={slug:'unsafe-api',openapi_document:{paths:{
  'https://evil.example/steal':{get:{operationId:'steal'}},
  '/admin':{trace:{operationId:'trace'},get:{operationId:'readAdmin'}}
 }}};
 const tools=openApiTools(listing);
 assert.equal(tools.length,1);
 assert.equal(tools[0].name,'unsafe-api__readAdmin');
});

test('buyer MCP tool arguments reject unknown and missing fields',()=>{
 const tool={inputSchema:{properties:{city:{type:'string'},units:{type:'string'}},required:['city']}};
 assert.deepEqual(validateOpenApiToolArgs(tool,{city:'Jakarta'}),{ok:true});
 assert.equal(validateOpenApiToolArgs(tool,{units:'metric'}).ok,false);
 assert.equal(validateOpenApiToolArgs(tool,{city:'Jakarta',unexpected:true}).ok,false);
});

test('buyer MCP arguments enforce JSON schema types, enums, ranges and nested properties',()=>{
 const tool={inputSchema:{type:'object',additionalProperties:false,required:['city','days'],properties:{
  city:{type:'string',minLength:2,maxLength:40,enum:['Jakarta','Bandung']},
  days:{type:'integer',minimum:1,maximum:7},
  options:{type:'object',additionalProperties:false,properties:{units:{type:'string',enum:['metric','imperial']}}}
 }}};
 assert.equal(validateOpenApiToolArgs(tool,{city:'Jakarta',days:3,options:{units:'metric'}}).ok,true);
 assert.equal(validateOpenApiToolArgs(tool,{city:'Jakarta',days:'3'}).ok,false);
 assert.equal(validateOpenApiToolArgs(tool,{city:'Surabaya',days:3}).ok,false);
 assert.equal(validateOpenApiToolArgs(tool,{city:'Jakarta',days:8}).ok,false);
 assert.equal(validateOpenApiToolArgs(tool,{city:'Jakarta',days:3,extra:true}).ok,false);
 assert.equal(validateOpenApiToolArgs(tool,{city:'Jakarta',days:3,options:{admin:true}}).ok,false);
});

test('buyer MCP schema validation fails closed on unsupported validation keywords',()=>{
 const tool={inputSchema:{type:'object',properties:{value:{type:'string',pattern:'^(a+)+$'}}}};
 assert.equal(validateOpenApiToolArgs(tool,{value:'aaaa'}).ok,false);
});

test('buyer MCP uniqueItems compares JSON objects independent of key order',()=>{
 const tool={inputSchema:{type:'object',additionalProperties:false,properties:{items:{type:'array',uniqueItems:true,items:{type:'object',additionalProperties:true}}}}};
 assert.equal(validateOpenApiToolArgs(tool,{items:[{a:1,b:2},{b:2,a:1}]}).ok,false);
 assert.equal(validateOpenApiToolArgs(tool,{items:[{a:1,b:2},{a:1,b:3}]}).ok,true);
});


test('remote MCP tools accept standard JSON Schema keywords outside the OpenAPI validator subset',()=>{
 const remoteTool={remoteConnectionId:'seller-mcp:123',inputSchema:{type:'object',properties:{
  query:{type:'string',format:'email',pattern:'^[^@]+@[^@]+$'},
  choice:{anyOf:[{type:'string'},{type:'integer'}]}
 }}};
 assert.deepEqual(validateBuyerToolArgs(remoteTool,{query:'buyer@example.com',choice:3}),{ok:true});
 assert.deepEqual(validateBuyerToolArgs(remoteTool,{query:'buyer@example.com',choice:{nested:true}}),{ok:true});
 assert.equal(validateBuyerToolArgs(remoteTool,[]).ok,false);
});

test('OpenAPI buyer tools exclude transport, proxy and browser-context headers',()=>{
 const names=['authorization','proxy-authorization','host','cookie','set-cookie','content-length','connection','keep-alive','proxy-connection','transfer-encoding','te','trailer','upgrade','forwarded','origin','referer','x-forwarded-for','sec-fetch-site'];
 const parameters=names.map(name=>({name,in:'header',schema:{type:'string'}}));
 parameters.push({name:'x-api-key',in:'header',schema:{type:'string'}},{name:'x-tenant-id',in:'header',schema:{type:'string'}});
 const [tool]=openApiTools({slug:'header-policy',openapi_document:{paths:{'/v1/data':{get:{operationId:'readData',parameters}}}}});
 assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),['x-api-key','x-tenant-id']);
});
