export async function lockBuyerWalletForException(client,customerId,currency) {
 await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[String(customerId),String(currency)]);
}

export async function lockBuyerWalletForSpending(client,customerId,currency) {
 await lockBuyerWalletForException(client,customerId,currency);
 return (await client.query(
  "SELECT id FROM marketplace_wallet_payment_holds WHERE customer_id=$1 AND currency=$2 AND status='active' ORDER BY created_at ASC LIMIT 1 FOR UPDATE",
  [customerId,currency]
 )).rows[0] || null;
}
