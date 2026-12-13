-- Retire Xendit without deleting historical financial records.
-- Pending sessions can no longer complete because the checkout and callback routes are removed.
UPDATE marketplace_payment_intents
   SET status='expired', updated_at=now()
 WHERE provider='xendit' AND status='pending';

COMMENT ON TABLE marketplace_payment_intents IS
 'Historical payment intents are retained for audit. Xendit is retired; new buyer payments use the approved payment rails.';
