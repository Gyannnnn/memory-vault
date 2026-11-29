-- Text found in photos (Phase 2, M4): OCR text joins the search document at weight B,
-- so "invoice" or a PNR number finds the receipt or ticket it's printed on.

CREATE FUNCTION asset_search_document(
  p_asset_id UUID, p_name TEXT, p_kind TEXT, p_make TEXT, p_model TEXT, p_place_id INTEGER, p_text TEXT
) RETURNS tsvector LANGUAGE sql STABLE AS $$
  SELECT
    setweight(to_tsvector('simple', search_words(p_name)), 'A')
    || setweight(to_tsvector('simple', search_words((
         SELECT concat_ws(' ', p.name, p.ascii_name, p.admin1_name, p.country_name)
         FROM places p WHERE p.id = p_place_id))), 'A')
    || setweight(to_tsvector('simple', search_words((
         SELECT string_agg(o.original_path, ' ') FROM asset_origins o WHERE o.asset_id = p_asset_id))), 'B')
    -- A page of text is a few KB; the cap keeps a dense screenshot from bloating the index.
    || setweight(to_tsvector('simple', search_words(left(p_text, 20000))), 'B')
    || setweight(to_tsvector('simple', search_words(concat_ws(' ', p_make, p_model))), 'C')
    || setweight(to_tsvector('simple', coalesce(p_kind, '')), 'D')
$$;

CREATE OR REPLACE FUNCTION assets_search_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_tsv := asset_search_document(
    NEW.id, NEW.original_name, NEW.kind::text, NEW.camera_make, NEW.camera_model, NEW.place_id, NEW.ocr_text);
  RETURN NEW;
END $$;

DROP TRIGGER "assets_search" ON "assets";
CREATE TRIGGER "assets_search"
    BEFORE INSERT OR UPDATE OF original_name, kind, camera_make, camera_model, place_id, ocr_text ON "assets"
    FOR EACH ROW EXECUTE FUNCTION assets_search_refresh();

CREATE OR REPLACE FUNCTION asset_origins_search_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE assets a
       SET search_tsv = asset_search_document(
             a.id, a.original_name, a.kind::text, a.camera_make, a.camera_model, a.place_id, a.ocr_text)
     WHERE a.id = NEW.asset_id;
  END IF;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.asset_id <> NEW.asset_id) THEN
    UPDATE assets a
       SET search_tsv = asset_search_document(
             a.id, a.original_name, a.kind::text, a.camera_make, a.camera_model, a.place_id, a.ocr_text)
     WHERE a.id = OLD.asset_id;
  END IF;
  RETURN NULL;
END $$;

DROP FUNCTION asset_search_document(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER);

-- Photos already read (only those: the rest have no text to add).
UPDATE "assets" SET "ocr_text" = "ocr_text" WHERE "ocr_text" IS NOT NULL;
