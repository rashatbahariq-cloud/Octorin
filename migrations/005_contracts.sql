-- 1) The contact e-mail is no longer shown anywhere in the UI: remove the setting.
DELETE FROM system_settings WHERE key = 'company_email';

-- 2) Contract templates editable from the admin UI. Every save is a new immutable version (history kept).
CREATE TABLE contract_templates (
  code        text PRIMARY KEY,
  title_ar    text NOT NULL,
  title_en    text NOT NULL,
  body        text NOT NULL,
  version     int  NOT NULL DEFAULT 1,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE contract_template_versions (
  id         bigserial PRIMARY KEY,
  code       text NOT NULL REFERENCES contract_templates(code),
  version    int  NOT NULL,
  title_ar   text NOT NULL,
  title_en   text NOT NULL,
  body       text NOT NULL,
  note       text,
  edited_by  uuid REFERENCES users(id),
  edited_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version)
);

INSERT INTO permissions (code, description) VALUES
 ('contracts.manage','Edit contract templates (stored as new versions, audited)');
INSERT INTO role_permissions (role_id, permission)
SELECT r.id, 'contracts.manage' FROM roles r WHERE r.code = 'super_admin';
