-- Enforce that a verified-purchase entitlement matches its paid order item and customer.
CREATE OR REPLACE FUNCTION enforce_api_purchase_entitlement() RETURNS trigger AS $$
DECLARE item_listing uuid; item_order uuid; order_customer uuid; order_status text;
BEGIN
 IF TG_OP='UPDATE' AND NEW.customer_id=OLD.customer_id AND NEW.listing_id=OLD.listing_id AND NEW.order_item_id=OLD.order_item_id THEN
   RETURN NEW;
 END IF;
 SELECT listing_id,order_id INTO item_listing,item_order
 FROM marketplace_order_items WHERE id=NEW.order_item_id;
 IF item_listing IS NULL OR item_listing <> NEW.listing_id THEN
   RAISE EXCEPTION 'Entitlement listing does not match purchased order item';
 END IF;
 SELECT customer_id,status INTO order_customer,order_status
 FROM marketplace_orders WHERE id=item_order;
 IF order_customer IS NULL OR order_customer <> NEW.customer_id THEN
   RAISE EXCEPTION 'Entitlement customer does not match order customer';
 END IF;
 IF order_status <> 'paid' THEN
   RAISE EXCEPTION 'Entitlement can only be granted for a paid order';
 END IF;
 RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS api_purchase_entitlement_guard ON api_purchase_entitlements;
CREATE TRIGGER api_purchase_entitlement_guard
BEFORE INSERT OR UPDATE OF customer_id,listing_id,order_item_id,status
ON api_purchase_entitlements
FOR EACH ROW EXECUTE FUNCTION enforce_api_purchase_entitlement();

-- Prevent an order from being changed to refunded while active entitlements remain.
CREATE OR REPLACE FUNCTION revoke_refunded_api_entitlements() RETURNS trigger AS $$
BEGIN
 IF NEW.status IN ('refunded','failed','cancelled') AND OLD.status IS DISTINCT FROM NEW.status THEN
   UPDATE api_purchase_entitlements SET status='refunded'
   WHERE order_item_id IN (SELECT id FROM marketplace_order_items WHERE order_id=NEW.id)
     AND status='active';
 END IF;
 RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS marketplace_order_entitlement_revoke ON marketplace_orders;
CREATE TRIGGER marketplace_order_entitlement_revoke
AFTER UPDATE OF status ON marketplace_orders
FOR EACH ROW EXECUTE FUNCTION revoke_refunded_api_entitlements();
