import test from 'node:test';
import assert from 'node:assert/strict';
import { roleAccessDenial } from '../src/authz.js';

test('role access matrix protects seller, owner/admin operations and MCP management',()=>{
 const cases=[
  ['buyer', 'GET','/api/v1/publisher/overview',false],
  ['seller','GET','/api/v1/publisher/overview',true],
  ['seller','GET','/api/v1/owner/finance',false],
  ['seller','POST','/api/v1/mcp/connections',false],
  ['owner','GET','/api/v1/owner/finance',true],
  ['owner','POST','/api/v1/mcp/connections',true],
  ['owner','POST','/api/v1/admin/finance/owner-commission-reconciliation',false],
  ['admin','POST','/api/v1/admin/finance/owner-commission-reconciliation',true],
  ['admin','POST','/api/v1/campaigns/123/review',true],
  ['operator','POST','/api/v1/campaigns/123/review',false],
  ['viewer','GET','/api/v1/owner/finance',false],
  ['viewer','POST','/api/v1/owner/payouts',false],
  ['buyer','GET','/api/v1/mcp/connections',false],
  ['buyer','GET','/api/v1/mcp/registry',false,false],
 ];
 for(const [role,method,path,allowed,canReadRegistry] of cases){
  const denial=roleAccessDenial({role,method,path,canReadRegistry});
  assert.equal(denial===null,allowed,role+' '+method+' '+path);
 }
});

test('seller role is confined to publisher namespace and viewer is read-only',()=>{
 assert.match(roleAccessDenial({role:'seller',method:'GET',path:'/api/v1/storefront/apis'}),/only access seller portal/);
 assert.equal(roleAccessDenial({role:'viewer',method:'DELETE',path:'/api/v1/owner/profile'}),'Owner role required');
 assert.equal(roleAccessDenial({role:'seller',method:'POST',path:'/api/v1/publisher/apis'}),null);
});
