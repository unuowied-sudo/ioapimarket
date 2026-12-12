import test from 'node:test';
import assert from 'node:assert/strict';
import { roleAccessDenial } from '../src/authz.js';

const publisher = '/api/v1/publisher/overview';
const ownerFinance = '/api/v1/owner/finance';
const adminPayoutReview = '/api/v1/admin/payouts/123/review';
const independentAdminPaths = ['/api/v1/admin/wallet-payments/123/confirm','/api/v1/admin/owner-profiles/123/review','/api/v1/admin/payout-destinations/123/review','/api/v1/admin/payouts/123/review','/api/v1/admin/settlement-accounts/123/review','/api/v1/admin/settlement-records/123/reconcile'];
const mcpManage = '/api/v1/mcp/connections';

test('seller is confined to publisher portal routes', () => {
  assert.equal(roleAccessDenial({role:'seller',method:'GET',path:publisher}), null);
  for (const path of [ownerFinance,adminPayoutReview,mcpManage,'/api/v1/campaigns']) {
    assert.match(roleAccessDenial({role:'seller',method:'GET',path}), /Seller accounts may only access seller portal resources/);
  }
});

test('non-seller roles cannot enter publisher endpoints', () => {
  for (const role of ['owner','admin','operator','viewer','buyer',undefined]) {
    assert.equal(roleAccessDenial({role,method:'GET',path:publisher}), 'Seller role required');
  }
});

test('only owner identity can enter owner portal routes', () => {
  assert.equal(roleAccessDenial({role:'owner',method:'GET',path:ownerFinance}), null);
  for (const role of ['admin','operator','viewer','seller','buyer',undefined]) {
    assert.equal(roleAccessDenial({role,method:'GET',path:ownerFinance}), 'Owner role required');
  }
});

test('only admin identity can review payout destinations, payouts and settlements', () => {
  assert.equal(roleAccessDenial({role:'admin',method:'POST',path:adminPayoutReview}), null);
  for (const role of ['owner','operator','viewer','seller','buyer',undefined]) {
    assert.notEqual(roleAccessDenial({role,method:'POST',path:adminPayoutReview}), null);
  }
});

test('owner and admin can access other administrative management routes', () => {
  for (const role of ['owner','admin']) {
    assert.equal(roleAccessDenial({role,method:'POST',path:'/api/v1/admin/sellers'}), null);
    assert.equal(roleAccessDenial({role,method:'POST',path:'/api/v1/admin/apis/123/review'}), null);
  }
  for (const role of ['operator','viewer','seller','buyer',undefined]) {
    assert.equal(roleAccessDenial({role,method:'POST',path:'/api/v1/admin/sellers'}), 'Owner/admin role required');
  }
});

test('viewer is read-only across protected API routes', () => {
  assert.equal(roleAccessDenial({role:'viewer',method:'GET',path:'/api/v1/analytics/summary'}), null);
  assert.equal(roleAccessDenial({role:'viewer',method:'HEAD',path:'/api/v1/analytics/summary'}), null);
  for (const method of ['POST','PUT','PATCH','DELETE']) {
    assert.equal(roleAccessDenial({role:'viewer',method,path:'/api/v1/analytics/summary'}), 'Insufficient role');
  }
});

test('MCP administration and approval review remain owner/admin only', () => {
  for (const role of ['operator','viewer','seller']) {
    assert.equal(roleAccessDenial({role,method:'POST',path:mcpManage}), 'Admin role required for MCP management');
    assert.equal(roleAccessDenial({role,method:'POST',path:'/api/v1/mcp/approvals/123/review'}), 'Admin role required to review approvals');
  }
  assert.equal(roleAccessDenial({role:'owner',method:'POST',path:'/api/v1/mcp/approvals/123/review'}), null);
  assert.equal(roleAccessDenial({role:'admin',method:'POST',path:'/api/v1/mcp/approvals/123/review'}), null);
});

test('operator and viewer cannot review campaigns or manage channel authorization', () => {
  for (const role of ['operator','viewer','seller']) {
    assert.notEqual(roleAccessDenial({role,method:'POST',path:'/api/v1/campaigns/123/review'}), null);
    assert.notEqual(roleAccessDenial({role,method:'PUT',path:'/api/v1/marketing/channels/123'}), null);
  }
});
