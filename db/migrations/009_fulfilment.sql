-- 009 shipment lines + revenue / prepayment tracking
CREATE TABLE shipment_items (
  id BIGSERIAL PRIMARY KEY,
  shipment_id INT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  order_item_id BIGINT NOT NULL REFERENCES order_items(id),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  unit_cost NUMERIC(18,4) NOT NULL DEFAULT 0,
  warehouse_id INT NOT NULL REFERENCES warehouses(id)
);
CREATE INDEX shipment_items_ship_idx ON shipment_items(shipment_id);

ALTER TABLE shipments
  ADD COLUMN goods_value NUMERIC(18,3) NOT NULL DEFAULT 0,      -- selling value of goods in this shipment
  ADD COLUMN shipping_fee_charged NUMERIC(18,3) NOT NULL DEFAULT 0,
  ADD COLUMN revenue_posted BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE orders
  ADD COLUMN recognized_total NUMERIC(18,3) NOT NULL DEFAULT 0,   -- revenue recognised so far (on delivery)
  ADD COLUMN prepayment_balance NUMERIC(18,3) NOT NULL DEFAULT 0, -- cash received before delivery, not yet applied
  ADD COLUMN cancel_reason TEXT;

ALTER TABLE payment_transactions
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','cod')),
  ADD COLUMN currency TEXT NOT NULL DEFAULT 'IQD';

