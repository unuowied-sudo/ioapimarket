import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const PROVIDER_CLEARING_OWNER_REFS = Object.freeze({
 paypal:'00000000-0000-4000-8000-000000000001',
 lemon_squeezy:'00000000-0000-4000-8000-000000000002',
 usdt_trc20:'00000000-0000-4000-8000-000000000003',
 usdt_bep20:'00000000-0000-4000-8000-000000000004',
 usdc_solana:'00000000-0000-4000-8000-000000000005',
 wise_transfer:'00000000-0000-4000-8000-000000000006',
 wise_business:'00000000-0000-4000-8000-000000000006',
 paypal_business:'00000000-0000-4000-8000-000000000001',
 bank_transfer:'00000000-0000-4000-8000-000000000007'
});
export function providerClearingOwnerRef(provider) {
 const ownerRef=PROVIDER_CLEARING_OWNER_REFS[String(provider||'')];
 if(!ownerRef)throw new Error('Unsupported payment provider clearing account');
 return ownerRef;
}


function encryptionKey() {
  const raw=process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY||'';
  const key=Buffer.from(raw,'base64');
  if(key.length!==32||key.toString('base64')!==raw)throw new Error('MARKETPLACE_PAYOUT_ENCRYPTION_KEY must be a canonical base64-encoded 32-byte key');
  return key;
}
export function encryptBankAccount(value) {
  if(typeof value!=='string'||!/^[0-9]{6,30}$/.test(value))throw new Error('Invalid bank account number');
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',encryptionKey(),iv);
  const ciphertext=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return [iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),ciphertext.toString('base64url')].join('.');
}
function decodeCanonicalBase64Url(value,{exactLength,minLength,maxLength}) {
 if(typeof value!=='string'||!value||!/^[A-Za-z0-9_-]+$/.test(value))throw new Error('Invalid encrypted payout destination');
 const decoded=Buffer.from(value,'base64url');
 if(decoded.toString('base64url')!==value||
    (exactLength!==undefined&&decoded.length!==exactLength)||
    (minLength!==undefined&&decoded.length<minLength)||
    (maxLength!==undefined&&decoded.length>maxLength))throw new Error('Invalid encrypted payout destination');
 return decoded;
}
export function decryptBankAccount(value) {
 const parts=String(value).split('.');
 if(parts.length!==3)throw new Error('Invalid encrypted payout destination');
 const iv=decodeCanonicalBase64Url(parts[0],{exactLength:12});
 const tag=decodeCanonicalBase64Url(parts[1],{exactLength:16});
 const data=decodeCanonicalBase64Url(parts[2],{minLength:6,maxLength:30});
 const decipher=createDecipheriv('aes-256-gcm',encryptionKey(),iv);
 decipher.setAuthTag(tag);
 const plaintext=Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
 if(!/^[0-9]{6,30}$/.test(plaintext))throw new Error('Invalid encrypted payout destination');
 return plaintext;
}
export function bankAccountFingerprint(value) {
  return createHash('sha256').update(value).digest('hex');
}
export async function ensureBillingAccount(client,{type,ownerRef=null,currency='IDR',normalBalance='credit'}) {
  const result=await client.query(
   "INSERT INTO marketplace_billing_accounts(account_type,owner_ref,currency,normal_balance) VALUES($1,$2,$3,$4) "+
   "ON CONFLICT DO NOTHING RETURNING id",
   [type,ownerRef,currency,normalBalance]);
  if(result.rows[0])return result.rows[0].id;
  const existing=await client.query(
   "SELECT id FROM marketplace_billing_accounts WHERE account_type=$1 AND owner_ref IS NOT DISTINCT FROM $2 AND currency=$3",
   [type,ownerRef,currency]);
  if(!existing.rows[0])throw new Error('Could not initialize billing account');
  return existing.rows[0].id;
}
/** Lock every affected billing account in a stable order before reading balances or posting ledger entries. */
export async function lockBillingAccounts(client,accountIds) {
 if(!Array.isArray(accountIds)||accountIds.length===0||accountIds.some(id=>!id))throw new Error('At least one billing account is required for locking');
 const ids=[...new Set(accountIds.map(String))].sort();
 await client.query("SELECT id FROM marketplace_billing_accounts WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",[ids]);
}
function stableJson(value) {
 const normalized=JSON.parse(JSON.stringify(value??{}));
 const canonical=item=>{
  if(Array.isArray(item))return '['+item.map(canonical).join(',')+']';
  if(item&&typeof item==='object')return '{'+Object.keys(item).sort().map(key=>JSON.stringify(key)+':'+canonical(item[key])).join(',')+'}';
  return JSON.stringify(item);
 };
 return canonical(normalized);
}

export async function postBalancedTransaction(client,{idempotencyKey,source,description,metadata={},createdBy=null,postings}) {
  if(!Array.isArray(postings)||postings.length<2)throw new Error('Ledger transaction requires at least two postings');
  const postingAccounts=postings.map(item=>String(item.accountId||''));
  if(new Set(postingAccounts).size!==postingAccounts.length)throw new Error('Ledger transaction cannot contain duplicate account postings');
  for(const item of postings){
   const debit=BigInt(item.debit||0),credit=BigInt(item.credit||0);
   if(!item.accountId||debit<0n||credit<0n||!((debit>0n&&credit===0n)||(credit>0n&&debit===0n))){
    throw new Error('Each ledger posting must have one positive, non-negative debit or credit amount');
   }
  }
  const totalDebit=postings.reduce((sum,item)=>sum+BigInt(item.debit||0),0n);
  const totalCredit=postings.reduce((sum,item)=>sum+BigInt(item.credit||0),0n);
  if(totalDebit<=0n||totalDebit!==totalCredit)throw new Error('Ledger transaction must have equal non-zero debit and credit totals');
  await lockBillingAccounts(client,postings.map(item=>item.accountId));
  const inserted=await client.query(
   "INSERT INTO marketplace_ledger_transactions(idempotency_key,source,description,metadata,created_by) VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id",
   [idempotencyKey,source,description,JSON.stringify(metadata),createdBy]);
  if(!inserted.rows[0]){
   const found=await client.query(
    "SELECT id,source,description,metadata FROM marketplace_ledger_transactions WHERE idempotency_key=$1",
    [idempotencyKey]
   );
   if(!found.rows[0])throw new Error('Idempotent ledger transaction could not be loaded');
   const existing=await client.query(
    "SELECT account_id,debit_minor::text AS debit,credit_minor::text AS credit FROM marketplace_ledger_postings WHERE transaction_id=$1 ORDER BY account_id",
    [found.rows[0].id]
   );
   const normalize=items=>items.map(item=>({
    accountId:String(item.accountId),
    debit:BigInt(item.debit||0).toString(),
    credit:BigInt(item.credit||0).toString()
   })).sort((a,b)=>a.accountId.localeCompare(b.accountId)||a.debit.localeCompare(b.debit)||a.credit.localeCompare(b.credit));
   const actual=existing.rows.map(item=>({
    accountId:String(item.account_id),
    debit:BigInt(item.debit||0).toString(),
    credit:BigInt(item.credit||0).toString()
   })).sort((a,b)=>a.accountId.localeCompare(b.accountId));
   if(found.rows[0].source!==source||found.rows[0].description!==description||
      JSON.stringify(actual)!==JSON.stringify(normalize(postings))||
      stableJson(found.rows[0].metadata??{})!==stableJson(metadata??{})){
    throw new Error('Idempotency key was already used for a different ledger transaction');
   }
   return {id:found.rows[0].id,duplicate:true};
  }
  const transactionId=inserted.rows[0].id;
  for(const item of postings)await client.query(
   "INSERT INTO marketplace_ledger_postings(transaction_id,account_id,debit_minor,credit_minor) VALUES($1,$2,$3,$4)",
   [transactionId,item.accountId,String(item.debit||0),String(item.credit||0)]);
  return {id:transactionId,duplicate:false};
}
export async function getBillingBalance(client,{type,ownerRef=null,currency='IDR'}) {
 const {rows}=await client.query(
  "SELECT a.id,a.normal_balance,COALESCE(sum(p.debit_minor),0)::text AS debit,COALESCE(sum(p.credit_minor),0)::text AS credit "+
  "FROM marketplace_billing_accounts a LEFT JOIN marketplace_ledger_postings p ON p.account_id=a.id "+
  "WHERE a.account_type=$1 AND a.owner_ref IS NOT DISTINCT FROM $2 AND a.currency=$3 GROUP BY a.id,a.normal_balance",
  [type,ownerRef,currency]);
 if(!rows[0])return '0';
 const debit=BigInt(rows[0].debit),credit=BigInt(rows[0].credit);
 return (rows[0].normal_balance==='credit'?credit-debit:debit-credit).toString();
}

export function verifyXenditCallbackToken(supplied,expected) {
  if(typeof supplied!=='string'||typeof expected!=='string'||expected.length<16||supplied.length!==expected.length)return false;
  return timingSafeEqual(Buffer.from(supplied),Buffer.from(expected));
}
export function validateXenditPaymentSessionEvent(body,intent) {
  const data=body?.data||{};
  if(!['payment_session.completed','payment_session.expired'].includes(body?.event))return {ok:false,error:'Unsupported payment session event'};
  if(data.payment_session_id!==intent.provider_reference)return {ok:false,error:'Payment session mismatch'};
  if(data.reference_id!==intent.merchant_reference)return {ok:false,error:'Payment reference mismatch'};
  if(data.amount!==Number(intent.amount_minor)||data.currency!==intent.currency||data.session_type!=='PAY')return {ok:false,error:'Payment amount or currency mismatch'};
  if(body.event==='payment_session.completed'&&(data.status!=='COMPLETED'||typeof data.payment_id!=='string'))return {ok:false,error:'Payment session is not completed'};
  return {ok:true};
}

/** Build balanced marketplace call charge/refund postings from a verified split. */
/** Allocate platform commission to the verified company owner, or reverse that allocation on a refunded call. */
export function buildOwnerRevenueAllocationPostings({platformId,ownerPayableId,amountMinor,direction='allocate'}) {
 const amount=BigInt(amountMinor);
 if(!platformId||!ownerPayableId||platformId===ownerPayableId||amount<=0n||!['allocate','reverse'].includes(direction))throw new Error('Invalid owner revenue allocation');
 const allocate=direction==='allocate';
 return [
  {accountId:platformId,debit:allocate?amount.toString():'0',credit:allocate?'0':amount.toString()},
  {accountId:ownerPayableId,debit:allocate?'0':amount.toString(),credit:allocate?amount.toString():'0'}
 ];
}

export function buildUsageLedgerPostings({walletId,sellerId,platformId,amountMinor,platformFeeMinor,developerEarningMinor,direction='charge'}) {
 const amount=BigInt(amountMinor),fee=BigInt(platformFeeMinor),earning=BigInt(developerEarningMinor);
 if(!walletId||!sellerId||!platformId||amount<=0n||fee<0n||earning<0n||fee+earning!==amount)throw new Error('Invalid marketplace usage ledger split');
 if(!['charge','refund'].includes(direction))throw new Error('Invalid marketplace usage ledger direction');
 const debit=direction==='charge',postings=[
  {accountId:walletId,debit:debit?amount.toString():'0',credit:debit?'0':amount.toString()},
  {accountId:sellerId,debit:debit?'0':earning.toString(),credit:debit?earning.toString():'0'}
 ];
 if(fee>0n)postings.push({accountId:platformId,debit:debit?'0':fee.toString(),credit:debit?fee.toString():'0'});
 const totalDebit=postings.reduce((sum,p)=>sum+BigInt(p.debit),0n),totalCredit=postings.reduce((sum,p)=>sum+BigInt(p.credit),0n);
 if(totalDebit!==amount||totalCredit!==amount)throw new Error('Marketplace usage ledger postings are not balanced');
 return postings;
}

/** Calculate owner funds available for a new payout request, excluding requests not yet reserved in the ledger. */
export function calculatePayoutRequestAvailability(balanceMinor,pendingRequestedMinor) {
 const balance=BigInt(balanceMinor),pending=BigInt(pendingRequestedMinor);
 if(balance<0n||pending<0n)throw new Error('Payout balances cannot be negative');
 return balance>pending?balance-pending:0n;
}
/** Encrypt arbitrary payout identifiers (PayPal email or chain address) with authenticated encryption. */
export function encryptPayoutIdentifier(value) {
 if(typeof value!=='string'||value.length<3||value.length>254||/[\u0000-\u001f\u007f]/.test(value)||value.trim()!==value)throw new Error('Invalid payout identifier');
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',encryptionKey(),iv);
 const ciphertext=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
 return [iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),ciphertext.toString('base64url')].join('.');
}
export function decryptPayoutIdentifier(value) {
 const parts=String(value).split('.');
 if(parts.length!==3)throw new Error('Invalid encrypted payout identifier');
 const iv=decodeCanonicalBase64Url(parts[0],{exactLength:12});
 const tag=decodeCanonicalBase64Url(parts[1],{exactLength:16});
 const data=decodeCanonicalBase64Url(parts[2],{minLength:3,maxLength:254});
 const decipher=createDecipheriv('aes-256-gcm',encryptionKey(),iv);
 decipher.setAuthTag(tag);
 const plaintext=Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
 if(plaintext.length<3||plaintext.length>254||/[\u0000-\u001f\u007f]/.test(plaintext)||plaintext.trim()!==plaintext)throw new Error('Invalid payout identifier');
 return plaintext;
}
export function payoutIdentifierFingerprint(value,{caseSensitive=false}={}) {
 if(typeof value!=='string'||value.length<3||value.length>254||value.trim()!==value)throw new Error('Invalid payout identifier');
 return createHash('sha256').update(caseSensitive?value:value.toLowerCase()).digest('hex');
}
