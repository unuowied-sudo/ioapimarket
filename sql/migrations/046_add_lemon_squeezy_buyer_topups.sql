-- Enable Lemon Squeezy as an optional USD Buyer wallet top-up rail.
-- This does not enable Seller split payouts at Lemon Squeezy; seller/owner allocation
-- remains governed by the existing marketplace purchase ledger.
ALTER TABLE marketplace_alt_payment_intents
 DROP CONSTRAINT IF EXISTS marketplace_alt_payment_intents_payment_method_check;
ALTER TABLE marketplace_alt_payment_intents
 ADD CONSTRAINT marketplace_alt_payment_intents_payment_method_check
 CHECK(payment_method IN ('paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','wise_transfer'));

ALTER TABLE marketplace_alt_payment_events
 DROP CONSTRAINT IF EXISTS marketplace_alt_payment_events_verification_method_check;
ALTER TABLE marketplace_alt_payment_events
 ADD CONSTRAINT marketplace_alt_payment_events_verification_method_check
 CHECK(verification_method IN ('paypal_api_capture','lemon_squeezy_webhook','tron_rpc','bsc_rpc','solana_rpc','manual_bank_review'));
