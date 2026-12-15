-- SAAS BY OCTORIN — 003: controlled tenant provisioning channel.
-- The Developer Portal can create a tenant but cannot read tenant business data:
-- provisioning runs as the NOLOGIN role octorin_provisioner, which has INSERT-only policies.

GRANT INSERT ON roles, role_permissions, users, user_roles, tenant_settings TO octorin_provisioner;
GRANT EXECUTE ON FUNCTION app.seed_default_roles(uuid) TO octorin_provisioner;

CREATE OR REPLACE FUNCTION app.provision_tenant(
  p_code text, p_name_ar text, p_name_en text, p_country char(2), p_currency char(3), p_timezone text,
  p_owner_username text, p_owner_name text, p_owner_password_hash text,
  p_subscription jsonb, p_license_from date, p_license_to date
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE tid uuid := gen_random_uuid(); owner_role uuid; uid uuid := gen_random_uuid();
BEGIN
  INSERT INTO tenants (id, code, name_ar, name_en, country_code, base_currency, timezone, status)
  VALUES (tid, lower(p_code), p_name_ar, p_name_en, p_country, p_currency, p_timezone, 'active');

  IF p_subscription IS NOT NULL THEN
    INSERT INTO subscriptions (tenant_id, currency, setup_fee, annual_license_fee, monthly_maintenance_fee,
                               max_users, max_branches, storage_gb, ai_features, support_tier, addons, starts_on)
    VALUES (tid, COALESCE(p_subscription->>'currency', p_currency),
            (p_subscription->>'setup_fee')::numeric, (p_subscription->>'annual_license_fee')::numeric,
            (p_subscription->>'monthly_maintenance_fee')::numeric,
            (p_subscription->>'max_users')::int, (p_subscription->>'max_branches')::int, (p_subscription->>'storage_gb')::int,
            COALESCE(p_subscription->'ai_features','{}'::jsonb), COALESCE(p_subscription->>'support_tier','standard'),
            COALESCE(p_subscription->'addons','[]'::jsonb), p_license_from);
  END IF;

  INSERT INTO licenses (tenant_id, starts_on, ends_on, status) VALUES (tid, p_license_from, p_license_to, 'active');
  INSERT INTO tenant_settings (tenant_id, legal_name) VALUES (tid, p_name_ar);
  owner_role := app.seed_default_roles(tid);
  PERFORM app.seed_tenant_accounting(tid, p_country);

  INSERT INTO users (id, tenant_id, username, full_name, password_hash, must_change_password)
  VALUES (uid, tid, lower(p_owner_username), p_owner_name, p_owner_password_hash, true);
  INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES (tid, uid, owner_role);
  RETURN tid;
END $$;

-- placeholder hook, replaced by the accounting migration
CREATE OR REPLACE FUNCTION app.seed_tenant_accounting(p_tenant uuid, p_country char(2)) RETURNS void
LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
GRANT EXECUTE ON FUNCTION app.seed_tenant_accounting(uuid, char) TO octorin_provisioner;

GRANT CREATE ON SCHEMA app TO octorin_provisioner;
ALTER FUNCTION app.provision_tenant(text,text,text,char,char,text,text,text,text,jsonb,date,date) OWNER TO octorin_provisioner;
REVOKE CREATE ON SCHEMA app FROM octorin_provisioner;
REVOKE ALL ON FUNCTION app.provision_tenant(text,text,text,char,char,text,text,text,text,jsonb,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.provision_tenant(text,text,text,char,char,text,text,text,text,jsonb,date,date) TO octorin_platform;
