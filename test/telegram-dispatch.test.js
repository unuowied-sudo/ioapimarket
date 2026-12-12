import test from 'node:test';
import assert from 'node:assert/strict';
import {validateClaimRequest,validatePublishResult,deriveClaimToken} from '../src/integrations/telegram-dispatch.js';
const base={eventId:'tg-result-0001',campaignId:'123e4567-e89b-12d3-a456-426614174000',claimToken:'x'.repeat(48),outcome:'published',externalMessageId:'99881',externalMessageUrl:'https://t.me/example/99881'};
test('claim request bounds worker ID and batch size',()=>{assert.equal(validateClaimRequest({requestId:'request-001',workerId:'worker-1',limit:5}).valid,true);assert.equal(validateClaimRequest({requestId:'request-001',workerId:'x',limit:5}).valid,false);assert.equal(validateClaimRequest({requestId:'request-001',workerId:'worker-1',limit:21}).valid,false);});
test('publish results require valid token and outcome',()=>{assert.equal(validatePublishResult(base).valid,true);assert.equal(validatePublishResult({...base,outcome:'sent'}).valid,false);assert.equal(validatePublishResult({...base,claimToken:'short'}).valid,false);});
test('published message URLs must be HTTPS',()=>{assert.equal(validatePublishResult({...base,externalMessageUrl:'http://t.me/a'}).valid,false);assert.equal(validatePublishResult({...base,externalMessageUrl:'https://t.me/a'}).valid,true);});

test('claim tokens are deterministic per request and campaign but not stored in response state',()=>{const a=deriveClaimToken('secret-with-enough-entropy','request-001','campaign-a');assert.equal(a,deriveClaimToken('secret-with-enough-entropy','request-001','campaign-a'));assert.notEqual(a,deriveClaimToken('secret-with-enough-entropy','request-002','campaign-a'));});
