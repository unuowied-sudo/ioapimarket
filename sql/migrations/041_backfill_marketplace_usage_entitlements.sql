-- Backfill exact entitlement references for pre-migration usage records.
-- Billable calls have an authoritative entitlement on their durable refund job.
UPDATE marketplace_buyer_tool_usage u
SET entitlement_id=j.entitlement_id
FROM marketplace_call_refund_jobs j
WHERE j.usage_id=u.id AND u.entitlement_id IS NULL;

-- For historical free/included calls, backfill only when exactly one entitlement
-- covered the call timestamp. Ambiguous histories remain NULL and fail closed
-- during quota restoration rather than decrementing the wrong subscription.
WITH candidates AS (
 SELECT u.id AS usage_id,(ARRAY_AGG(e.id))[1] AS entitlement_id
 FROM marketplace_buyer_tool_usage u
 JOIN api_purchase_entitlements e
  ON e.customer_id=u.customer_id
 AND e.listing_id=u.listing_id
 AND e.granted_at<=u.occurred_at
 AND (e.expires_at IS NULL OR e.expires_at>u.occurred_at)
 WHERE u.entitlement_id IS NULL
 AND NOT EXISTS (SELECT 1 FROM marketplace_call_refund_jobs j WHERE j.usage_id=u.id)
 GROUP BY u.id
 HAVING COUNT(e.id)=1
)
UPDATE marketplace_buyer_tool_usage u
SET entitlement_id=c.entitlement_id
FROM candidates c
WHERE c.usage_id=u.id AND u.entitlement_id IS NULL;
