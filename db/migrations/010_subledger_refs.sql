-- 010 sub-ledger dimensions on journal lines (AR per order, AP per supplier) so reports tie to the GL.
ALTER TABLE journal_lines ADD COLUMN order_id BIGINT REFERENCES orders(id), ADD COLUMN supplier_id INT REFERENCES suppliers(id);
CREATE INDEX jl_order_idx ON journal_lines(order_id) WHERE order_id IS NOT NULL;
CREATE INDEX jl_supplier_idx ON journal_lines(supplier_id) WHERE supplier_id IS NOT NULL;
