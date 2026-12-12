import { buildUsageLedgerPostings, postBalancedTransaction } from './billing.js';

let localRun = false;

export async function processDueMarketplaceRefunds(pool, logger, { limit = 20 } = {}) {
  if (!pool || localRun) return { processed: 0, failed: 0, skipped: true };
  localRun = true;
  let processed = 0, failed = 0;
  try {
    await pool.query(
      "UPDATE marketplace_call_refund_jobs SET status='manual_review',last_error=COALESCE(last_error,'Upstream result was not durably recorded; manual verification required'),updated_at=now() WHERE status='awaiting_result' AND created_at<now()-interval '5 minutes'"
    );
    for (let i = 0; i < Math.min(Math.max(Number(limit) || 20, 1), 100); i++) {
      const client = await pool.connect();
      let usageId = null;
      try {
        await client.query('BEGIN');
        const job = (await client.query(
          "SELECT * FROM marketplace_call_refund_jobs WHERE status='pending' AND next_attempt_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1"
        )).rows[0];
        if (!job) { await client.query('COMMIT'); break; }
        usageId = job.usage_id;
        const amount = String(job.amount_minor);
        const postings = buildUsageLedgerPostings({
          walletId: job.wallet_account_id,
          sellerId: job.seller_account_id,
          platformId: job.platform_account_id,
          amountMinor: amount,
          platformFeeMinor: String(job.platform_fee_minor),
          developerEarningMinor: String(job.developer_earning_minor),
          direction: 'refund'
        });
        await postBalancedTransaction(client, {
          idempotencyKey: 'marketplace-call-refund:' + job.usage_id,
          source: 'marketplace_call_refund',
          description: 'Refund failed marketplace Skill call',
          metadata: { usageId: job.usage_id, recovery: true },
          postings
        });
        await client.query(
          "UPDATE marketplace_call_refund_jobs SET status='completed',updated_at=now(),last_error=NULL WHERE usage_id=$1 AND status='pending'",
          [job.usage_id]
        );
        await client.query('COMMIT');
        processed++;
      } catch (error) {
        await client.query('ROLLBACK');
        if (usageId) {
          try {
            const result = await pool.query(
              "UPDATE marketplace_call_refund_jobs SET attempts=attempts+1,status=CASE WHEN attempts+1>=20 THEN 'manual_review' ELSE 'pending' END,next_attempt_at=now()+LEAST(interval '6 hours',interval '15 seconds'*power(2,LEAST(attempts,10))),last_error=$2,updated_at=now() WHERE usage_id=$1 AND status='pending'",
              [usageId, String(error?.message || 'Refund processing failed').slice(0, 500)]
            );
            if (result.rowCount) failed++;
          } catch (recordError) {
            logger.error({ err: recordError, usageId }, 'Could not persist marketplace refund retry state');
          }
        }
        logger.error({ err: error, usageId }, 'Marketplace refund processing failed');
        break;
      } finally {
        client.release();
      }
    }
    return { processed, failed, skipped: false };
  } finally {
    localRun = false;
  }
}
