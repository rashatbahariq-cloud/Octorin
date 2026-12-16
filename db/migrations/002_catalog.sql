-- 002 catalog: products, variants, bundles, suppliers, categories
CREATE TABLE categories (
  id SERIAL PRIMARY KEY,
  parent_id INT REFERENCES categories(id),
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL
);

CREATE TABLE suppliers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT, email TEXT, address TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id SERIAL PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  description TEXT,
  category_id INT REFERENCES categories(id),
  supplier_id INT REFERENCES suppliers(id),
  product_type TEXT NOT NULL DEFAULT 'simple'
     CHECK (product_type IN ('simple','apparel','food','lifestyle','gift','bundle')),
  track_batches BOOLEAN NOT NULL DEFAULT FALSE,   -- HER TASTE: FEFO batches
  shelf_life_days INT,
  attributes JSONB NOT NULL DEFAULT '{}',         -- ingredients, configurable HER MOOD attrs
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','archived')),
  external_id TEXT UNIQUE,                        -- stable id used by the web store
  images JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A product can be associated with several divisions (commercial association).
CREATE TABLE product_divisions (
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  division_id INT NOT NULL REFERENCES divisions(id),
  is_owner BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (product_id, division_id)
);

-- Every product has >= 1 variant; ALL stock is keyed on variants.
CREATE TABLE product_variants (
  id SERIAL PRIMARY KEY,
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku TEXT NOT NULL UNIQUE,
  barcode TEXT UNIQUE,
  attributes JSONB NOT NULL DEFAULT '{}',          -- {size:'M',color:'Black'}
  price NUMERIC(18,3) NOT NULL CHECK (price >= 0),
  cost NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (cost >= 0),   -- standard/last purchase cost
  packaging_cost NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (packaging_cost >= 0),
  reorder_level NUMERIC(18,3) NOT NULL DEFAULT 0,
  is_bundle BOOLEAN NOT NULL DEFAULT FALSE,
  allow_backorder BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  external_id TEXT UNIQUE
);
CREATE INDEX variants_product_idx ON product_variants(product_id);

-- Bundle stock is derived from component stock; bundles hold no stock of their own.
CREATE TABLE bundle_components (
  bundle_variant_id INT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  component_variant_id INT NOT NULL REFERENCES product_variants(id),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (bundle_variant_id, component_variant_id),
  CHECK (bundle_variant_id <> component_variant_id)
);

CREATE TABLE price_rules (
  id SERIAL PRIMARY KEY,
  variant_id INT REFERENCES product_variants(id),
  division_id INT REFERENCES divisions(id),
  kind TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  value NUMERIC(18,3) NOT NULL CHECK (value >= 0),
  starts_at TIMESTAMPTZ, ends_at TIMESTAMPTZ,
  active BOOLEAN NOT NULL DEFAULT TRUE
);
