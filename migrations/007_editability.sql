-- Full admin editability: interface text overrides (all languages) and a permission to manage them.
INSERT INTO permissions (code, description) VALUES ('texts.manage','Edit interface texts and translations');
INSERT INTO role_permissions (role_id, permission) SELECT r.id, 'texts.manage' FROM roles r WHERE r.code = 'super_admin';
INSERT INTO system_settings (key, value) VALUES ('ui_text_overrides', '{"staff":{},"driver":{}}');
