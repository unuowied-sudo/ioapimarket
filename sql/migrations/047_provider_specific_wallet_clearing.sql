-- Separate Buyer funding clearing balances by provider and reclassify historical top-up debits.
-- The fixed UUIDs are internal provider-account identities, not user or owner IDs.
WITH provider_map(method,owner_ref,currency) AS (
 VALUES
  ('paypal','00000000-0000-4000-8000-000000000001'::uuid,'USD'),
  ('lemon_squeezy','00000000-0000-4000-8000-000000000002'::uuid,'USD'),
  ('usdt_trc20','00000000-0000-4000-8000-000000000003'::uuid,'USD'),
  ('usdt_bep20','00000000-0000-4000-8000-000000000004'::uuid,'USD'),
  ('usdc_solana','00000000-0000-4000-8000-000000000005'::uuid,'USD'),
  ('wise_transfer','00000000-0000-4000-8000-000000000006'::uuid,'IDR'),
  ('wise_business','00000000-0000-4000-8000-000000000006'::uuid,'IDR'),
  ('paypal_business','00000000-0000-4000-8000-000000000001'::uuid,'USD'),
  ('bank_transfer','00000000-0000-4000-8000-000000000007'::uuid,'IDR')
)
INSERT INTO marketplace_billing_accounts(account_type,owner_ref,currency,normal_balance)
SELECT 'psp_clearing',owner_ref,currency,'debit' FROM provider_map
ON CONFLICT DO NOTHING;

WITH provider_map(method,owner_ref,currency) AS (
 VALUES
  ('paypal','00000000-0000-4000-8000-000000000001'::uuid,'USD'),
  ('lemon_squeezy','00000000-0000-4000-8000-000000000002'::uuid,'USD'),
  ('usdt_trc20','00000000-0000-4000-8000-000000000003'::uuid,'USD'),
  ('usdt_bep20','00000000-0000-4000-8000-000000000004'::uuid,'USD'),
  ('usdc_solana','00000000-0000-4000-8000-000000000005'::uuid,'USD'),
  ('wise_transfer','00000000-0000-4000-8000-000000000006'::uuid,'IDR')
),
source_map AS (
 SELECT t.id AS transaction_id,pm.owner_ref,pm.currency
 FROM marketplace_ledger_transactions t
 JOIN provider_map pm ON COALESCE(
  t.metadata->>'method',
  t.metadata->>'provider',
  CASE
   WHEN lower(t.description) LIKE '%paypal wallet top-up%' THEN 'paypal'
   WHEN lower(t.description) LIKE '%wise bank transfer wallet top-up%' THEN 'wise_transfer'
   ELSE NULL
  END
 )=pm.method
 WHERE t.source='wallet_topup'
)
UPDATE marketplace_ledger_postings p
SET account_id=provider_account.id
FROM source_map sm
JOIN marketplace_billing_accounts global_account
 ON global_account.account_type='psp_clearing'
 AND global_account.owner_ref IS NULL
 AND global_account.currency=sm.currency
JOIN marketplace_billing_accounts provider_account
 ON provider_account.account_type='psp_clearing'
 AND provider_account.owner_ref=sm.owner_ref
 AND provider_account.currency=sm.currency
WHERE p.transaction_id=sm.transaction_id
 AND p.account_id=global_account.id
 AND p.debit_minor>0;


-- Reclassify historical successful payout cash credits into the same provider accounts.
WITH provider_map(method,owner_ref,currency) AS (
 VALUES
  ('paypal_business','00000000-0000-4000-8000-000000000001'::uuid,'USD'),
  ('wise_business','00000000-0000-4000-8000-000000000006'::uuid,'IDR'),
  ('bank_transfer','00000000-0000-4000-8000-000000000007'::uuid,'IDR'),
  ('usdt_trc20','00000000-0000-4000-8000-000000000003'::uuid,'USD'),
  ('usdt_bep20','00000000-0000-4000-8000-000000000004'::uuid,'USD'),
  ('usdc_solana','00000000-0000-4000-8000-000000000005'::uuid,'USD')
),
source_map AS (
 SELECT t.id AS transaction_id,pm.owner_ref,pm.currency
 FROM marketplace_ledger_transactions t
 JOIN marketplace_payout_requests payout
   ON t.idempotency_key='payout-paid:'||payout.id::text
 JOIN provider_map pm ON pm.method=payout.payout_provider AND pm.currency=payout.currency
 WHERE t.source IN ('owner_payout','seller_payout')
)
UPDATE marketplace_ledger_postings p
SET account_id=provider_account.id
FROM source_map sm
JOIN marketplace_billing_accounts global_account
 ON global_account.account_type='psp_clearing'
 AND global_account.owner_ref IS NULL
 AND global_account.currency=sm.currency
JOIN marketplace_billing_accounts provider_account
 ON provider_account.account_type='psp_clearing'
 AND provider_account.owner_ref=sm.owner_ref
 AND provider_account.currency=sm.currency
WHERE p.transaction_id=sm.transaction_id
 AND p.account_id=global_account.id
 AND p.credit_minor>0;

COMMENT ON COLUMN marketplace_billing_accounts.owner_ref IS
 'For psp_clearing accounts, a reserved internal UUID identifies the payment provider; for beneficiary accounts it identifies the owner.';
