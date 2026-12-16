const PAYONEER_API_ORIGINS = Object.freeze({
  sandbox: 'https://api.sandbox.payoneer.com',
  production: 'https://api.payoneer.com'
});

const PAYONEER_REFERENCE_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;
const PAYONEER_PAYEE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const AMOUNT_PATTERN = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/;

/**
 * Payoneer integration remains disabled until the program is approved and
 * credentials/token lifecycle plus callback verification are configured.
 * Never accept a caller-provided API origin (SSRF / credential exfiltration).
 */
export function getPayoneerMassPayoutConfig(env = process.env) {
  const environment = env.PAYONEER_ENV === 'production' ? 'production' : 'sandbox';
  const missing = [];
  if (!String(env.PAYONEER_PROGRAM_ID || '').trim()) missing.push('PAYONEER_PROGRAM_ID');
  if (env.PAYONEER_PROGRAM_ACCESS_CONFIRMED !== 'true') missing.push('PAYONEER_PROGRAM_ACCESS_CONFIRMED');
  if (env.PAYONEER_MASS_PAYOUT_ENABLED !== 'true') missing.push('PAYONEER_MASS_PAYOUT_ENABLED');
  if (environment === 'production' && env.PAYONEER_PRODUCTION_APPROVED !== 'true') missing.push('PAYONEER_PRODUCTION_APPROVED');
  return Object.freeze({
    environment,
    apiOrigin: PAYONEER_API_ORIGINS[environment],
    programId: String(env.PAYONEER_PROGRAM_ID || '').trim() || null,
    enabled: missing.length === 0,
    missing
  });
}

export function buildPayoneerPayeeRegistrationRequest({ payeeId, alreadyHaveAnAccount = false, redirectUrl }) {
  if (typeof payeeId !== 'string' || !PAYONEER_PAYEE_ID_PATTERN.test(payeeId)) {
    throw new Error('Payoneer payee ID must be a non-empty opaque identifier');
  }
  if (typeof alreadyHaveAnAccount !== 'boolean') throw new Error('alreadyHaveAnAccount must be boolean');
  const request = { payee_id: payeeId };
  if (alreadyHaveAnAccount) request.already_have_an_account = true;
  if (redirectUrl !== undefined) {
    let parsed;
    try { parsed = new URL(redirectUrl); } catch { throw new Error('Payoneer redirect URL must be a valid HTTPS URL'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) {
      throw new Error('Payoneer redirect URL must be a credential-free HTTPS URL without a fragment');
    }
    request.redirect_url = parsed.toString();
  }
  return Object.freeze(request);
}

export function buildPayoneerMassPayoutRequest(payments) {
  if (!Array.isArray(payments) || payments.length < 1 || payments.length > 500) {
    throw new Error('Payoneer mass payout must contain between 1 and 500 payments');
  }
  const references = new Set();
  const normalized = payments.map((payment) => {
    if (!payment || typeof payment !== 'object' || Array.isArray(payment)) throw new Error('Invalid Payoneer payment item');
    const { clientReferenceId, payeeId, amount, currency, description } = payment;
    if (typeof clientReferenceId !== 'string' || !PAYONEER_REFERENCE_PATTERN.test(clientReferenceId)) {
      throw new Error('Payoneer client reference must be 8–100 safe characters');
    }
    if (references.has(clientReferenceId)) throw new Error('Payoneer client references must be unique within a batch');
    references.add(clientReferenceId);
    if (typeof payeeId !== 'string' || !PAYONEER_PAYEE_ID_PATTERN.test(payeeId)) throw new Error('Invalid Payoneer payee ID');
    if (typeof amount !== 'string' || !AMOUNT_PATTERN.test(amount) || Number(amount) <= 0) {
      throw new Error('Payoneer payout amount must be a positive decimal string with up to 2 decimal places');
    }
    if (typeof currency !== 'string' || !CURRENCY_PATTERN.test(currency)) throw new Error('Payoneer currency must be a three-letter uppercase code');
    if (typeof description !== 'string' || !description.trim() || description.trim().length > 100 || /[\r\n]/.test(description)) {
      throw new Error('Payoneer payout description must be 1–100 single-line characters');
    }
    return Object.freeze({
      client_reference_id: clientReferenceId,
      payee_id: payeeId,
      description: description.trim(),
      currency,
      amount
    });
  });
  return Object.freeze({ Payments: Object.freeze(normalized) });
}

export function payoneerPayoutStatusPath(programId, clientReferenceId) {
  if (typeof programId !== 'string' || !PAYONEER_PAYEE_ID_PATTERN.test(programId)) throw new Error('Invalid Payoneer program ID');
  if (typeof clientReferenceId !== 'string' || !PAYONEER_REFERENCE_PATTERN.test(clientReferenceId)) throw new Error('Invalid Payoneer client reference');
  return '/v4/programs/' + encodeURIComponent(programId) + '/payouts/' + encodeURIComponent(clientReferenceId) + '/status';
}


const PAYONEER_ACCOUNT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const PAYONEER_RECEIVING_CURRENCIES = new Set(['USD','EUR','GBP']);

function getPayoneerReceivingAccountsConfig(env = process.env) {
  const environment = env.PAYONEER_ENV === 'production' ? 'production' : 'sandbox';
  return Object.freeze({ environment, apiOrigin: PAYONEER_API_ORIGINS[environment] });
}

function validatePayoneerAccountContext({accountId,accessToken,currency}) {
  if(typeof accountId!=='string'||!PAYONEER_ACCOUNT_ID_PATTERN.test(accountId)) throw new Error('Invalid Payoneer account ID');
  if(typeof accessToken!=='string'||accessToken.trim().length<20||accessToken.includes(String.fromCharCode(13))||accessToken.includes(String.fromCharCode(10))) throw new Error('A valid user-authorized Payoneer bearer token is required');
  if(currency!==undefined&&!PAYONEER_RECEIVING_CURRENCIES.has(currency)) throw new Error('Unsupported Payoneer receiving-account currency');
}
async function payoneerReceivingRequest(path,{accessToken,method='GET',body,fetchImpl=fetch,env=process.env}={}) {
  const config=getPayoneerReceivingAccountsConfig(env);
  const response=await fetchImpl(config.apiOrigin+path,{method,headers:{Accept:'application/json','Content-Type':'application/json',Authorization:'Bearer '+accessToken},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  const payload=await response.json().catch(()=>null);
  if(!response.ok){const error=new Error('Payoneer receiving-account request failed');error.status=response.status;error.providerCode=typeof payload?.error==='string'?payload.error:null;throw error;}
  if(!payload||typeof payload!=='object'||!payload.result||typeof payload.result!=='object') throw new Error('Payoneer returned an invalid receiving-account response');
  return payload.result;
}
function mapPayoneerReceivingDetails(raw) {
  const items=Array.isArray(raw)?raw:(Array.isArray(raw?.items)?raw.items:[]);
  return Object.freeze(items.filter(x=>x&&typeof x.name==='string'&&typeof x.value==='string').map(x=>Object.freeze({name:x.name,value:x.value})));
}
export async function createPayoneerReceivingAccount({accountId,accessToken,currency,fetchImpl=fetch,env=process.env}) {
  validatePayoneerAccountContext({accountId,accessToken,currency});
  const result=await payoneerReceivingRequest('/v4/accounts/'+encodeURIComponent(accountId)+'/receiving_account',{accessToken,method:'POST',body:{currency},fetchImpl,env});
  if(typeof result.id!=='string'||!result.id||result.currency!==currency||typeof result.status!=='string'||(!Array.isArray(result.details)&&!Array.isArray(result.details?.items))) throw new Error('Payoneer returned incomplete receiving-account details');
  return Object.freeze({id:result.id,currency:result.currency,status:result.status,statusDescription:typeof result.status_description==='string'?result.status_description:null,nickname:typeof result.nickname==='string'?result.nickname:'',details:mapPayoneerReceivingDetails(result.details)});
}
export async function getPayoneerReceivingAccounts({accountId,accessToken,fetchImpl=fetch,env=process.env}) {
  validatePayoneerAccountContext({accountId,accessToken});
  const result=await payoneerReceivingRequest('/v4/accounts/'+encodeURIComponent(accountId)+'/receiving_accounts',{accessToken,fetchImpl,env});
  if(!Array.isArray(result.items)||!Number.isSafeInteger(result.total)||result.total<0) throw new Error('Payoneer returned an invalid receiving-account list');
  const items=result.items.map(item=>{
    if(!item||typeof item.id!=='string'||typeof item.currency!=='string'||typeof item.status!=='string') throw new Error('Payoneer returned an invalid receiving-account item');
    return Object.freeze({id:item.id,currency:item.currency,status:item.status,statusDescription:typeof item.status_description==='string'?item.status_description:null,nickname:typeof item.nickname==='string'?item.nickname:'',details:mapPayoneerReceivingDetails(item.details)});
  });
  return Object.freeze({items:Object.freeze(items),total:result.total});
}
