-- SAAS BY OCTORIN — 010: Developer Portal operations (numbering, tenant-side support endpoints).
CREATE SEQUENCE platform_invoice_seq;
CREATE SEQUENCE support_ticket_seq;
GRANT USAGE ON SEQUENCE platform_invoice_seq, support_ticket_seq TO octorin_platform;
GRANT USAGE ON SEQUENCE support_ticket_seq TO octorin_app;       -- tenants open their own tickets
-- platform staff may update their own ticket/grant rows but never see tenant business tables (no grants exist for them)

-- Ticket messages have no tenant_id column, so the tenant role gets NO table grant; it uses these narrow, tenant-checked functions.
CREATE OR REPLACE FUNCTION app.ticket_messages(p_ticket uuid) RETURNS SETOF support_ticket_messages
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.* FROM support_ticket_messages m JOIN support_tickets t ON t.id = m.ticket_id
   WHERE m.ticket_id = p_ticket AND t.tenant_id = app.current_tenant() ORDER BY m.created_at
$$;
CREATE OR REPLACE FUNCTION app.add_ticket_message(p_ticket uuid, p_author text, p_body text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE mid uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM support_tickets WHERE id = p_ticket AND tenant_id = app.current_tenant()) THEN
    RAISE EXCEPTION 'ticket not found' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO support_ticket_messages (ticket_id, author, body) VALUES (p_ticket, p_author, p_body) RETURNING id INTO mid;
  UPDATE support_tickets SET status = 'open' WHERE id = p_ticket AND status IN ('waiting_customer','resolved');
  RETURN mid;
END $$;
REVOKE ALL ON FUNCTION app.ticket_messages(uuid), app.add_ticket_message(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ticket_messages(uuid), app.add_ticket_message(uuid,text,text) TO octorin_app;
GRANT UPDATE (status) ON support_tickets TO octorin_app;
