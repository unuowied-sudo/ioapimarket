import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getPayoneerMassPayoutConfig,
  buildPayoneerPayeeRegistrationRequest,
  buildPayoneerMassPayoutRequest,
  payoneerPayoutStatusPath,
  createPayoneerReceivingAccount,
  getPayoneerReceivingAccounts
} from '../src/integrations/payoneer.js';

test('Payoneer remains disabled by default and production requires an explicit approval gate', () => {
  const defaults = getPayoneerMassPayoutConfig({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.environment, 'sandbox');
  assert.equal(defaults.apiOrigin, 'https://api.sandbox.payoneer.com');
  assert.ok(defaults.missing.includes('PAYONEER_PROGRAM_ID'));
  assert.ok(defaults.missing.includes('PAYONEER_PROGRAM_ACCESS_CONFIRMED'));
  assert.ok(defaults.missing.includes('PAYONEER_MASS_PAYOUT_ENABLED'));

  const production = getPayoneerMassPayoutConfig({
    PAYONEER_ENV: 'production',
    PAYONEER_PROGRAM_ID: 'program-123',
    PAYONEER_PROGRAM_ACCESS_CONFIRMED: 'true',
    PAYONEER_MASS_PAYOUT_ENABLED: 'true'
  });
  assert.equal(production.enabled, false);
  assert.ok(production.missing.includes('PAYONEER_PRODUCTION_APPROVED'));
  assert.equal(production.apiOrigin, 'https://api.payoneer.com');
});

test('Payoneer configuration uses fixed official origins and cannot be redirected by environment input', () => {
  const config = getPayoneerMassPayoutConfig({
    PAYONEER_ENV: 'sandbox',
    PAYONEER_API_BASE_URL: 'https://attacker.example',
    PAYONEER_PROGRAM_ID: 'program-123',
    PAYONEER_PROGRAM_ACCESS_CONFIRMED: 'true',
    PAYONEER_MASS_PAYOUT_ENABLED: 'true'
  });
  assert.equal(config.apiOrigin, 'https://api.sandbox.payoneer.com');
  assert.equal(config.enabled, true);
});

test('payee registration payload uses opaque internal ID and safe optional redirect', () => {
  assert.deepEqual(
    buildPayoneerPayeeRegistrationRequest({
      payeeId: 'seller:opaque-123',
      alreadyHaveAnAccount: true,
      redirectUrl: 'https://ioapimarket.example/payments/payoneer/return'
    }),
    {
      payee_id: 'seller:opaque-123',
      already_have_an_account: true,
      redirect_url: 'https://ioapimarket.example/payments/payoneer/return'
    }
  );
  assert.throws(() => buildPayoneerPayeeRegistrationRequest({ payeeId: 'seller@example.com' }), /opaque identifier/);
  assert.throws(() => buildPayoneerPayeeRegistrationRequest({ payeeId: 'seller-123', redirectUrl: 'http://ioapimarket.example/callback' }), /HTTPS/);
  assert.throws(() => buildPayoneerPayeeRegistrationRequest({ payeeId: 'seller-123', redirectUrl: 'https://user:pass@ioapimarket.example/callback' }), /credential-free/);
});

test('mass payout payload validates exact decimal strings and unique references', () => {
  const payload = buildPayoneerMassPayoutRequest([
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-123', amount: '12.30', currency: 'USD', description: 'Seller earnings' }
  ]);
  assert.deepEqual(payload.Payments[0], {
    client_reference_id: 'payout-ref-0001',
    payee_id: 'payee-123',
    description: 'Seller earnings',
    currency: 'USD',
    amount: '12.30'
  });
  assert.throws(() => buildPayoneerMassPayoutRequest([
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-123', amount: '12.30', currency: 'USD', description: 'Payout' },
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-456', amount: '2.00', currency: 'USD', description: 'Payout' }
  ]), /unique/);
  assert.throws(() => buildPayoneerMassPayoutRequest([
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-123', amount: '1e3', currency: 'USD', description: 'Payout' }
  ]), /positive decimal string/);
  assert.throws(() => buildPayoneerMassPayoutRequest([]), /between 1 and 500/);
  assert.throws(() => buildPayoneerMassPayoutRequest(Array.from({ length: 501 }, (_, i) => ({
    clientReferenceId: 'payout-ref-' + String(i).padStart(4, '0'),
    payeeId: 'payee-' + i,
    amount: '1.00',
    currency: 'USD',
    description: 'Payout'
  }))), /between 1 and 500/);
});

test('payout status route encodes identifiers and rejects invalid input', () => {
  assert.equal(
    payoneerPayoutStatusPath('program-123', 'payout-ref-0001'),
    '/v4/programs/program-123/payouts/payout-ref-0001/status'
  );
  assert.throws(() => payoneerPayoutStatusPath('../other', 'payout-ref-0001'), /program ID/);
});

const receivingEnv={PAYONEER_ENV:'sandbox'};
const accountToken='user-authorized-access-token-1234567890';
test('creates a receiving account for a consented Payoneer account and maps bank details',async()=>{
 let called;
 const result=await createPayoneerReceivingAccount({accountId:'account-123',accessToken:accountToken,currency:'EUR',env:receivingEnv,fetchImpl:async(url,options)=>{called={url,options};return new Response(JSON.stringify({result:{id:'571494',currency:'EUR',status:'1',status_description:'Enabled',details:[{name:'BankName',value:'Example Bank'},{name:'BIC',value:'EXAMPLE01'}]}}),{status:200});}});
 assert.equal(called.url,'https://api.sandbox.payoneer.com/v4/accounts/account-123/receiving_account');
 assert.equal(called.options.method,'POST');assert.deepEqual(JSON.parse(called.options.body),{currency:'EUR'});
 assert.equal(result.id,'571494');assert.deepEqual(result.details,[{name:'BankName',value:'Example Bank'},{name:'BIC',value:'EXAMPLE01'}]);
 assert.equal(called.options.headers.Authorization,'Bearer '+accountToken);
});
test('lists receiving accounts and maps nested details.items',async()=>{
 const result=await getPayoneerReceivingAccounts({accountId:'account-123',accessToken:accountToken,env:receivingEnv,fetchImpl:async url=>{assert.equal(url,'https://api.sandbox.payoneer.com/v4/accounts/account-123/receiving_accounts');return new Response(JSON.stringify({result:{items:[{id:'1227328',currency:'USD',status:'1',details:{items:[{name:'RoutingABA',value:'061120084'},{name:'AccountType',value:'CHECKING'}]}}],total:1}}),{status:200});}});
 assert.equal(result.total,1);assert.deepEqual(result.items[0].details,[{name:'RoutingABA',value:'061120084'},{name:'AccountType',value:'CHECKING'}]);
});
test('receiving account API rejects invalid account IDs, missing user consent tokens and unsupported currencies',async()=>{
 const fetchImpl=async()=>{throw new Error('must not call provider')};
 await assert.rejects(createPayoneerReceivingAccount({accountId:'../attacker',accessToken:accountToken,currency:'EUR',env:receivingEnv,fetchImpl}),/account ID/);
 await assert.rejects(createPayoneerReceivingAccount({accountId:'account-123',accessToken:'short',currency:'EUR',env:receivingEnv,fetchImpl}),/bearer token/);
 await assert.rejects(createPayoneerReceivingAccount({accountId:'account-123',accessToken:accountToken,currency:'IDR',env:receivingEnv,fetchImpl}),/currency/);
});
test('receiving account API rejects incomplete provider responses and ignores caller API origins',async()=>{
 await assert.rejects(createPayoneerReceivingAccount({accountId:'account-123',accessToken:accountToken,currency:'EUR',env:{...receivingEnv,PAYONEER_API_BASE_URL:'https://attacker.example'},fetchImpl:async url=>{assert.equal(url,'https://api.sandbox.payoneer.com/v4/accounts/account-123/receiving_account');return new Response(JSON.stringify({result:{id:'571494',currency:'EUR',status:'1'}}),{status:200});}}),/incomplete/);
});
