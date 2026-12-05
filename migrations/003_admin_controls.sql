-- Admin-controlled business rules.
-- 1) roles.manage: edit which permissions each role holds (super_admin only by default; audited).
-- 2) require_open_shift: when true, a station employee must have an open shift to authorize a fill. Default false (decision pending).
INSERT INTO permissions (code, description) VALUES
 ('roles.manage','Edit the permissions granted to roles');

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, 'roles.manage' FROM roles r WHERE r.code = 'super_admin';

INSERT INTO system_settings (key, value) VALUES ('require_open_shift', 'false');
