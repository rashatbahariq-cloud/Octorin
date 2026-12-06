-- Admin-defined roles: custom roles, free-text responsibilities (shown in the role matrix and its contract), and a landing screen per role.
ALTER TABLE roles ADD COLUMN is_custom boolean NOT NULL DEFAULT false;
ALTER TABLE roles ADD COLUMN landing text;
ALTER TABLE roles ADD COLUMN duties_ar text NOT NULL DEFAULT '';
ALTER TABLE roles ADD COLUMN duties_en text NOT NULL DEFAULT '';
