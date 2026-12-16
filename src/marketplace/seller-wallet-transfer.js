// Seller payout wallet verification without a wallet-browser signature.
//
// Option 1, verification transfer: the Seller sends a small, unique stablecoin amount FROM the payout
// wallet TO the platform deposit address. Only whoever controls that wallet can send from it, so a
// matching on-chain transfer proves ownership. The server finds the transfer itself (no hash needed)
// and re-checks it with the same strict verifiers used for Buyer top-ups, with the sender pinned.
//
// Option 2, address confirmation: the Seller types the address twice and accepts the risk. No proof of
// ownership; a new wallet still waits out the cooling period before the first payout.
import { randomUUID } from 'node:crypto';
import { uniqueStablecoinAmount, tronAddressHex, verifyBep20Payment, verifyTrc20Payment, verifySolanaPayment } from './alternative-payments.js';
import { isValidPayoutAddress } from './payout-ownership.js';
import { decryptPayoutIdentifier, ensureBillingAccount, postBalancedTransaction, providerClearingOwnerRef } from './billing.js';

export const OFFICIAL_USDT_TRC20_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
export const OFFICIAL_USDT_BEP20_CONTRACT = '0x55d398326f99059ff775485246999027b3197955';
export const OFFICIAL_USDC_SOLANA_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/** USD cents credited to the Seller's balance once the verification transfer is confirmed. */
export const VERIFICATION_TRANSFER_MINOR = 10;
export const VERIFICATION_TRANSFER_TTL_MS = 24 * 60 * 60 * 1000;
const BEP20_LOG_CHUNK = 4000;
const BEP20_MAX_CHUNKS_PER_CHECK = 8;
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** Proof methods that make a Seller crypto payout wallet usable. Owner wallets still require wallet_signature. */
export const SELLER_CRYPTO_PROOF_METHODS = Object.freeze(['wallet_signature', 'verification_transfer', 'address_confirmation']);
export function isSellerCryptoProofMethod(method) { return SELLER_CRYPTO_PROOF_METHODS.includes(method); }

export function sellerWalletCoolingHours(env = process.env) {
 const n = Number.parseInt(env.SELLER_WALLET_COOLING_HOURS ?? '24', 10);
 return Number.isInteger(n) && n >= 0 && n <= 720 ? n : 24;
}
export function sellerPayoutMinimumMinor(env = process.env) {
 const n = Number.parseInt(env.SELLER_PAYOUT_MIN_MINOR ?? '100', 10);
 return Number.isInteger(n) && n >= 1 ? n : 100;
}

export function railFor(provider) {
 if (provider === 'usdt_bep20') return { asset: 'USDT', network: 'BSC', decimals: 18, contract: OFFICIAL_USDT_BEP20_CONTRACT };
 if (provider === 'usdt_trc20') return { asset: 'USDT', network: 'TRON', decimals: 6, contract: OFFICIAL_USDT_TRC20_CONTRACT };
 if (provider === 'usdc_solana') return { asset: 'USDC', network: 'Solana', decimals: 6, contract: OFFICIAL_USDC_SOLANA_MINT };
 return null;
}

/** Platform deposit address and chain endpoint for a rail, or null when the rail is not configured. */
export function depositConfigFor(provider, env = process.env) {
 const https = v => /^https:\/\//i.test(v || '');
 if (provider === 'usdt_bep20') {
  const address = env.USDT_BEP20_DEPOSIT_ADDRESS || '';
  if (!/^0x[0-9a-f]{40}$/i.test(address) || !https(env.USDT_BEP20_RPC_URL)) return null;
  return { address, rpcUrl: env.USDT_BEP20_RPC_URL, minConfirmations: Number.parseInt(env.USDT_BEP20_MIN_CONFIRMATIONS || '15', 10) };
 }
 if (provider === 'usdt_trc20') {
  const address = env.USDT_TRC20_DEPOSIT_ADDRESS || '';
  if (!tronAddressHex(address) || !https(env.TRON_SOLIDITY_API_URL)) return null;
  return { address, apiUrl: env.TRON_SOLIDITY_API_URL };
 }
 if (provider === 'usdc_solana') {
  const address = env.USDC_SOLANA_DEPOSIT_ADDRESS || '';
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) || !https(env.USDC_SOLANA_RPC_URL)) return null;
  return { address, rpcUrl: env.USDC_SOLANA_RPC_URL };
 }
 return null;
}

function sameAddress(provider, a, b) {
 if (!a || !b) return false;
 if (provider === 'usdt_bep20') return String(a).toLowerCase() === String(b).toLowerCase();
 if (provider === 'usdt_trc20') { const x = tronAddressHex(a), y = tronAddressHex(b); return Boolean(x && y && x === y); }
 return a === b;
}

/**
 * Server-side destination checks run on every add and payout request: the address must match the
 * network format and must not be the token contract or a platform wallet (funds sent there are lost
 * or loop back to the platform).
 */
export function payoutAddressProblem(provider, address, env = process.env) {
 const rail = railFor(provider);
 if (!rail) return 'Unsupported payout network';
 if (!isValidPayoutAddress(provider, address)) return 'That address does not match the ' + rail.network + ' network format';
 if (sameAddress(provider, address, rail.contract)) return 'That is the ' + rail.asset + ' token contract, not a wallet. Sending there burns the funds.';
 const platform = provider === 'usdt_bep20'
  ? [env.USDT_BEP20_DEPOSIT_ADDRESS, env.BEP20_PAYOUT_TREASURY_ADDRESS]
  : provider === 'usdt_trc20'
   ? [env.USDT_TRC20_DEPOSIT_ADDRESS, env.TRON_PAYOUT_TREASURY_ADDRESS]
   : [env.USDC_SOLANA_DEPOSIT_ADDRESS, env.SOLANA_PAYOUT_TREASURY_OWNER];
 if (platform.some(p => sameAddress(provider, address, p))) return 'That is an IO API Market platform wallet. Enter your own wallet address.';
 return null;
}

/** Creates the unique amount (0.10 plus a random 1–9999 micro-unit tag) the Seller must send. */
export function buildVerificationTransfer(provider) {
 const rail = railFor(provider);
 if (!rail) throw new Error('Unsupported payout network');
 const unique = uniqueStablecoinAmount(VERIFICATION_TRANSFER_MINOR, rail.decimals);
 return { units: unique.units, display: unique.display, asset: rail.asset, network: rail.network, contract: rail.contract };
}

async function rpc(url, method, params, fetchImpl) {
 const response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(12000) });
 if (!response.ok) throw new Error('Blockchain RPC request failed');
 const body = await response.json();
 if (body.error) throw new Error('Blockchain RPC returned an error');
 return body.result;
}

/** Latest block (BSC) recorded when the challenge is issued, so the log scan starts there. */
export async function currentScanCursor(provider, env = process.env, fetchImpl = fetch) {
 if (provider !== 'usdt_bep20') return null;
 const cfg = depositConfigFor(provider, env);
 if (!cfg) return null;
 return String(BigInt(await rpc(cfg.rpcUrl, 'eth_blockNumber', [], fetchImpl)));
}

/**
 * Looks on-chain for transfers from the Seller wallet to the platform deposit address that happened
 * after the challenge was issued. Returns candidate transaction ids and the next scan cursor; every
 * candidate is still verified strictly by verifyCandidate before anything is trusted.
 */
export async function findCandidateTransfers({ provider, sender, deposit, since, cursor, env = process.env, fetchImpl = fetch }) {
 const rail = railFor(provider), cfg = depositConfigFor(provider, env);
 if (!rail || !cfg) return { candidates: [], cursor };
 if (provider === 'usdt_bep20') {
  const latest = BigInt(await rpc(cfg.rpcUrl, 'eth_blockNumber', [], fetchImpl));
  let from = cursor ? BigInt(cursor) : latest - 200n;
  if (from < 0n) from = 0n;
  const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
  const candidates = [];
  for (let i = 0; i < BEP20_MAX_CHUNKS_PER_CHECK && from <= latest; i++) {
   const to = from + BigInt(BEP20_LOG_CHUNK) - 1n < latest ? from + BigInt(BEP20_LOG_CHUNK) - 1n : latest;
   const logs = await rpc(cfg.rpcUrl, 'eth_getLogs', [{ fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), address: rail.contract, topics: [TRANSFER_TOPIC, pad(sender), pad(deposit)] }], fetchImpl);
   for (const log of logs || []) if (/^0x[0-9a-f]{64}$/i.test(log.transactionHash || '')) candidates.push(log.transactionHash.toLowerCase());
   from = to + 1n;
  }
  // Keep a small overlap so a transfer mined at the edge of a scan is seen again next time.
  const next = from > 20n ? from - 20n : 0n;
  return { candidates: [...new Set(candidates)], cursor: next.toString() };
 }
 if (provider === 'usdt_trc20') {
  const url = new URL(cfg.apiUrl.replace(/\/$/, '') + '/v1/accounts/' + encodeURIComponent(sender) + '/transactions/trc20');
  url.searchParams.set('only_from', 'true');
  url.searchParams.set('only_confirmed', 'true');
  url.searchParams.set('contract_address', rail.contract);
  url.searchParams.set('min_timestamp', String(Math.max(0, new Date(since).getTime() - 60000)));
  url.searchParams.set('limit', '50');
  const response = await fetchImpl(url, { headers: env.TRON_PRO_API_KEY ? { 'TRON-PRO-API-KEY': env.TRON_PRO_API_KEY } : {}, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('TRON transfer lookup failed');
  const body = await response.json();
  const candidates = (body?.data || []).filter(t => sameAddress(provider, t.to, deposit) && sameAddress(provider, t.from, sender) && /^[0-9a-f]{64}$/i.test(t.transaction_id || '')).map(t => t.transaction_id.toLowerCase());
  return { candidates: [...new Set(candidates)], cursor };
 }
 const sigs = await rpc(cfg.rpcUrl, 'getSignaturesForAddress', [sender, { limit: 25, commitment: 'finalized' }], fetchImpl);
 const sinceSec = Math.floor(new Date(since).getTime() / 1000) - 60;
 const candidates = (sigs || []).filter(s => s && s.err === null && (s.blockTime == null || s.blockTime >= sinceSec)).map(s => s.signature).slice(0, 10);
 return { candidates, cursor };
}

/** Strict check of one transaction: exact unique amount, official token, sender = Seller wallet, recipient = platform deposit. */
export async function verifyCandidate({ provider, txId, sender, deposit, expectedUnits, env = process.env }) {
 const rail = railFor(provider), cfg = depositConfigFor(provider, env);
 if (!rail || !cfg) return { verified: false, reason: 'rail_not_configured' };
 if (provider === 'usdt_bep20') return verifyBep20Payment(txId, { rpcUrl: cfg.rpcUrl, contractAddress: rail.contract, recipientAddress: deposit, senderAddress: sender, expectedUnits, minConfirmations: cfg.minConfirmations });
 if (provider === 'usdt_trc20') return verifyTrc20Payment(txId, { apiUrl: cfg.apiUrl, contractAddress: rail.contract, recipientAddress: deposit, senderAddress: sender, expectedUnits });
 return verifySolanaPayment(txId, { rpcUrl: cfg.rpcUrl, mintAddress: rail.contract, recipientOwner: deposit, senderOwner: sender, expectedUnits });
}

/** Normalises a transaction id the Seller pasted (optional fallback when auto-detection is unavailable). */
export function normaliseTxId(provider, value) {
 const v = String(value || '').trim();
 if (provider === 'usdt_bep20') return /^0x[0-9a-f]{64}$/i.test(v) ? v.toLowerCase() : null;
 if (provider === 'usdt_trc20') { const h = v.replace(/^0x/i, ''); return /^[0-9a-f]{64}$/i.test(h) ? h.toLowerCase() : null; }
 return /^[1-9A-HJ-NP-Za-km-z]{64,100}$/.test(v) ? v : null;
}

// ---- Database flow --------------------------------------------------------------------------------

const CHALLENGE_COLUMNS = 'id,beneficiary_id,provider,destination_kind,status,payout_identifier_ciphertext,transfer_challenge_units,transfer_challenge_display,transfer_challenge_deposit_address,transfer_challenge_issued_at,transfer_challenge_expires_at,transfer_scan_cursor';

export function challengeView(row) {
 if (!row?.transfer_challenge_units) return null;
 const rail = railFor(row.provider);
 return { amount: row.transfer_challenge_display, asset: rail?.asset, network: rail?.network, tokenContract: rail?.contract, depositAddress: row.transfer_challenge_deposit_address, issuedAt: row.transfer_challenge_issued_at, expiresAt: row.transfer_challenge_expires_at, creditedMinor: VERIFICATION_TRANSFER_MINOR };
}

/** Issues (or returns the still-valid) verification transfer for a pending Seller wallet. */
export async function issueTransferChallenge(pool, { destinationId, profileId, env = process.env, fetchImpl = fetch, now = Date.now() }) {
 const client = await pool.connect();
 try {
  await client.query('BEGIN');
  const row = (await client.query('SELECT ' + CHALLENGE_COLUMNS + " FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 FOR UPDATE", [destinationId, profileId])).rows[0];
  if (!row || row.destination_kind !== 'crypto' || row.status !== 'pending') { await client.query('ROLLBACK'); return { status: 404, error: 'Pending payout wallet not found' }; }
  if (row.transfer_challenge_units && new Date(row.transfer_challenge_expires_at).getTime() > now) { await client.query('COMMIT'); return { challenge: challengeView(row) }; }
  const cfg = depositConfigFor(row.provider, env);
  if (!cfg) { await client.query('ROLLBACK'); return { status: 503, error: 'Verification transfers are not available on this network yet. Use address confirmation instead.' }; }
  const sender = decryptPayoutIdentifier(row.payout_identifier_ciphertext);
  if (sameAddress(row.provider, sender, cfg.address)) { await client.query('ROLLBACK'); return { status: 400, error: 'This wallet is the platform deposit wallet' }; }
  let cursor = null;
  try { cursor = await currentScanCursor(row.provider, env, fetchImpl); } catch { await client.query('ROLLBACK'); return { status: 502, error: 'Blockchain is temporarily unreachable. Try again in a minute.' }; }
  const t = buildVerificationTransfer(row.provider);
  const issuedAt = new Date(now).toISOString(), expiresAt = new Date(now + VERIFICATION_TRANSFER_TTL_MS).toISOString();
  const updated = (await client.query('UPDATE marketplace_payout_destinations SET transfer_challenge_units=$1,transfer_challenge_display=$2,transfer_challenge_deposit_address=$3,transfer_challenge_issued_at=$4,transfer_challenge_expires_at=$5,transfer_scan_cursor=$6,transfer_last_checked_at=NULL,updated_at=now() WHERE id=$7 RETURNING ' + CHALLENGE_COLUMNS, [t.units, t.display, cfg.address, issuedAt, expiresAt, cursor, row.id])).rows[0];
  await client.query('COMMIT');
  return { challenge: challengeView(updated) };
 } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
}

/**
 * Looks for the verification transfer (or checks the transaction id the Seller pasted) and, when it
 * verifies, marks the wallet verified, starts the cooling period and credits 0.10 USD to the Seller.
 * Returns { status: 'verified' | 'waiting' | 'confirming' | 'expired' | 'not_pending', ... }.
 */
export async function checkTransferVerification(pool, { destinationId, profileId = null, actorId = null, manualTxId = null, env = process.env, fetchImpl = fetch, now = Date.now() }) {
 const params = [destinationId];
 let sql = 'SELECT ' + CHALLENGE_COLUMNS + " FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer'";
 if (profileId) { params.push(profileId); sql += ' AND beneficiary_id=$2'; }
 const row = (await pool.query(sql, params)).rows[0];
 if (!row) return { status: 'not_found' };
 if (row.status !== 'pending') return { status: row.status === 'verified' ? 'verified' : 'not_pending' };
 if (!row.transfer_challenge_units) return { status: 'no_challenge' };
 if (new Date(row.transfer_challenge_expires_at).getTime() <= now) return { status: 'expired' };
 const sender = decryptPayoutIdentifier(row.payout_identifier_ciphertext), deposit = row.transfer_challenge_deposit_address;
 let candidates = [], cursor = row.transfer_scan_cursor;
 if (manualTxId) {
  const id = normaliseTxId(row.provider, manualTxId);
  if (!id) return { status: 'invalid_transaction_id' };
  candidates = [id];
 } else {
  const found = await findCandidateTransfers({ provider: row.provider, sender, deposit, since: row.transfer_challenge_issued_at, cursor, env, fetchImpl });
  candidates = found.candidates; cursor = found.cursor;
 }
 await pool.query('UPDATE marketplace_payout_destinations SET transfer_scan_cursor=$1,transfer_last_checked_at=now() WHERE id=$2 AND status=$3', [cursor, row.id, 'pending']);
 let confirming = null;
 for (const txId of candidates) {
  const used = (await pool.query("SELECT 1 FROM marketplace_payout_destinations WHERE ownership_proof_reference=$1 UNION ALL SELECT 1 FROM marketplace_alt_payment_intents WHERE transaction_reference=$1 LIMIT 1", [txId])).rows[0];
  if (used) continue;
  const result = await verifyCandidate({ provider: row.provider, txId, sender, deposit, expectedUnits: row.transfer_challenge_units, env });
  if (result.verified) return finalizeTransferVerification(pool, { row, txId, actorId, env });
  if (result.reason === 'confirmations_pending') confirming = { status: 'confirming', confirmations: result.confirmations };
  else if (manualTxId && !/not_found|not_finalized|not_solidified/.test(result.reason || '')) return { status: 'mismatch', reason: result.reason };
 }
 return confirming || { status: 'waiting' };
}

async function finalizeTransferVerification(pool, { row, txId, actorId, env }) {
 const client = await pool.connect();
 try {
  await client.query('BEGIN');
  const locked = (await client.query('SELECT id,beneficiary_id,provider,status,transfer_challenge_units FROM marketplace_payout_destinations WHERE id=$1 FOR UPDATE', [row.id])).rows[0];
  if (!locked || locked.status !== 'pending' || locked.transfer_challenge_units !== row.transfer_challenge_units) { await client.query('ROLLBACK'); return { status: locked?.status === 'verified' ? 'verified' : 'not_pending' }; }
  const hours = sellerWalletCoolingHours(env);
  await client.query("UPDATE marketplace_payout_destinations SET status='verified',ownership_proof_method='verification_transfer',ownership_proof_reference=$1,ownership_proof_verified_at=now(),ownership_verified_by=NULL,payout_cooling_until=now()+make_interval(hours=>$2),transfer_challenge_units=NULL,transfer_challenge_display=NULL,transfer_challenge_expires_at=NULL,transfer_scan_cursor=NULL,ownership_challenge_hash=NULL,ownership_challenge_expires_at=NULL,updated_at=now() WHERE id=$3", [txId, hours, row.id]);
  const clearingId = await ensureBillingAccount(client, { type: 'psp_clearing', ownerRef: providerClearingOwnerRef(row.provider), currency: 'USD', normalBalance: 'debit' });
  const sellerId = await ensureBillingAccount(client, { type: 'seller_payable', ownerRef: row.beneficiary_id, currency: 'USD', normalBalance: 'credit' });
  await postBalancedTransaction(client, { idempotencyKey: 'seller-wallet-verification:' + row.id, source: 'seller_wallet_verification', description: 'Seller payout wallet verification transfer credited', metadata: { destinationId: row.id, provider: row.provider, transactionReference: txId }, postings: [{ accountId: clearingId, debit: VERIFICATION_TRANSFER_MINOR }, { accountId: sellerId, credit: VERIFICATION_TRANSFER_MINOR }] });
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.seller_payout_wallet_ownership_proved','payout_destination',$2,$3::jsonb)", [actorId, row.id, JSON.stringify({ provider: row.provider, method: 'verification_transfer', transactionReference: txId, creditedMinor: VERIFICATION_TRANSFER_MINOR })]);
  await client.query('COMMIT');
  return { status: 'verified', transactionId: txId, creditedMinor: VERIFICATION_TRANSFER_MINOR, coolingHours: hours };
 } catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  if (error.code === '23505') return { status: 'mismatch', reason: 'transaction_already_used' };
  throw error;
 } finally { client.release(); }
}

/** Background sweep so a wallet verifies even when the Seller closed the page after sending. */
export async function sweepPendingTransferVerifications(pool, { log = null, env = process.env, fetchImpl = fetch, limit = 20 } = {}) {
 const rows = (await pool.query("SELECT id FROM marketplace_payout_destinations WHERE beneficiary_type='developer' AND status='pending' AND transfer_challenge_units IS NOT NULL AND transfer_challenge_expires_at>now() AND (transfer_last_checked_at IS NULL OR transfer_last_checked_at<now()-interval '50 seconds') ORDER BY transfer_last_checked_at NULLS FIRST LIMIT $1", [limit])).rows;
 let verified = 0;
 for (const { id } of rows) {
  try { const r = await checkTransferVerification(pool, { destinationId: id, env, fetchImpl }); if (r.status === 'verified') verified++; }
  catch (error) { log?.warn?.({ err: error, destinationId: id }, 'Seller wallet transfer check failed'); }
 }
 return { checked: rows.length, verified };
}

/** Option 2: the Seller re-types the full address and accepts that it is not ownership-proven. */
export async function confirmAddressWithoutProof(pool, { destinationId, profileId, typedAddress, actorId, env = process.env }) {
 const client = await pool.connect();
 try {
  await client.query('BEGIN');
  const row = (await client.query("SELECT id,provider,destination_kind,status,payout_identifier_ciphertext FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 FOR UPDATE", [destinationId, profileId])).rows[0];
  if (!row || row.destination_kind !== 'crypto' || row.status !== 'pending') { await client.query('ROLLBACK'); return { status: 404, error: 'Pending payout wallet not found' }; }
  const saved = decryptPayoutIdentifier(row.payout_identifier_ciphertext);
  const typed = String(typedAddress || '').trim();
  const match = row.provider === 'usdt_bep20' ? typed.toLowerCase() === saved.toLowerCase() : typed === saved;
  if (!match) { await client.query('ROLLBACK'); return { status: 400, error: 'The confirmation does not match the saved address. Check every character.' }; }
  const problem = payoutAddressProblem(row.provider, saved, env);
  if (problem) { await client.query('ROLLBACK'); return { status: 400, error: problem }; }
  const hours = sellerWalletCoolingHours(env);
  await client.query("UPDATE marketplace_payout_destinations SET status='verified',ownership_proof_method='address_confirmation',ownership_proof_verified_at=now(),ownership_verified_by=NULL,payout_cooling_until=now()+make_interval(hours=>$1),transfer_challenge_units=NULL,transfer_challenge_display=NULL,transfer_challenge_expires_at=NULL,transfer_scan_cursor=NULL,ownership_challenge_hash=NULL,ownership_challenge_expires_at=NULL,updated_at=now() WHERE id=$2", [hours, row.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.seller_payout_wallet_address_confirmed','payout_destination',$2,$3::jsonb)", [actorId, row.id, JSON.stringify({ provider: row.provider, method: 'address_confirmation', ownershipProven: false })]);
  await client.query('COMMIT');
  return { id: row.id, destinationStatus: 'verified', proofMethod: 'address_confirmation', coolingHours: hours };
 } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
}
