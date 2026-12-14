-- Register Polar as a distinct provider clearing rail; do not conflate its MoR settlement
-- balance with PayPal, Payoneer, or on-chain treasury wallets.
INSERT INTO marketplace_billing_accounts(account_type,owner_ref,currency,normal_balance)
VALUES('psp_clearing','00000000-0000-4000-8000-000000000009'::uuid,'USD','debit')
ON CONFLICT DO NOTHING;

COMMENT ON TABLE marketplace_provider_webhook_events IS
 'Durable provider webhook inbox. Polar deliveries are retained for authoritative API reconciliation before any ledger credit.';
