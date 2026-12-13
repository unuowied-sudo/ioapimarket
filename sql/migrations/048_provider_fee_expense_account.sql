-- Add an explicit expense ledger account for provider settlement fees.
ALTER TABLE marketplace_billing_accounts
 DROP CONSTRAINT IF EXISTS marketplace_billing_accounts_account_type_check;

ALTER TABLE marketplace_billing_accounts
 ADD CONSTRAINT marketplace_billing_accounts_account_type_check
 CHECK(account_type IN (
  'buyer_wallet','seller_payable','owner_payable','platform_revenue',
  'psp_clearing','payout_clearing','settlement_receivable','bank_cash',
  'provider_fee_expense'
 ));
