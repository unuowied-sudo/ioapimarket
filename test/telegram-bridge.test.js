import test from 'node:test';
import assert from 'node:assert/strict';
import {createBridgeSignature,verifyBridgeSignature,validateTelegramBridgeEvent,canonicalJson} from '../src/integrations/telegram-bridge.js';
const secret='test-bridge-secret-with-at-least-32-characters';
const event={eventId:'tg-event-0001',type:'campaign_metric',campaignId:'123e4567-e89b-12d3-a456-426614174000',metricDate:'2026-12-12',metrics:{impressions:1000,clicks:40,reactions:12,comments:3,leads:8,conversions:2,spend:5,revenue:20,currency:'USD'}};
test('canonical JSON sorts object keys consistently',()=>{assert.equal(canonicalJson({b:2,a:1}),canonicalJson({a:1,b:2}));});
test('valid signed webhook is accepted and body tampering is rejected',()=>{const timestamp=1797033600,signature=createBridgeSignature(secret,timestamp,event);assert.equal(verifyBridgeSignature({secret,timestamp,signature,payload:event,now:timestamp*1000}),true);assert.equal(verifyBridgeSignature({secret,timestamp,signature,payload:{...event,metricDate:'2026-12-11'},now:timestamp*1000}),false);});
test('expired signatures and short secrets are rejected',()=>{const timestamp=1797033600,signature=createBridgeSignature(secret,timestamp,event);assert.equal(verifyBridgeSignature({secret,timestamp,signature,payload:event,now:(timestamp+301)*1000}),false);assert.equal(verifyBridgeSignature({secret:'short',timestamp,signature,payload:event,now:timestamp*1000}),false);});
test('telegram bridge accepts only valid campaign metric events',()=>{assert.equal(validateTelegramBridgeEvent(event).valid,true);assert.equal(validateTelegramBridgeEvent({...event,type:'publish'}).valid,false);assert.equal(validateTelegramBridgeEvent({...event,metrics:{clicks:12,impressions:10}}).valid,false);});
