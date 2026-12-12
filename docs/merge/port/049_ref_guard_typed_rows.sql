-- The reference guard read NEW.data, which only the JSONB tables have. ns_reminders
-- is the one table the port made typed that still carries this guard, so every
-- insert and update on it raised "record new has no field data" at commit: the
-- reminder job could not write a single reminder.
--
-- The guard now reads whichever shape the row has: the JSONB payload when there is
-- one, the snake_case column when the row is typed. Same check, same error code, so
-- a reminder that names an invoice from another company is still refused.

CREATE OR REPLACE FUNCTION public.ns_jsonb_ref_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  pair text;
  key_name text;
  target text;
  v_ref text;
  v_key text;
  v_row jsonb;
  found int;
BEGIN
  v_row := to_jsonb(NEW);
  -- one trigger may carry several pairs: flatten them all first
  FOREACH pair IN ARRAY string_to_array(array_to_string(TG_ARGV, ','), ',') LOOP
    key_name := split_part(pair, ':', 1);
    target := split_part(pair, ':', 2);
    -- a typed row keeps the same reference in a snake_case column
    v_key := lower(regexp_replace(key_name, '([A-Z])', '_\1', 'g'));
    IF v_row ? 'data' THEN
      IF NOT (v_row -> 'data' ? key_name) THEN
        CONTINUE;
      END IF;
      v_ref := nullif(v_row -> 'data' ->> key_name, '');
    ELSE
      IF NOT (v_row ? v_key) THEN
        CONTINUE;
      END IF;
      v_ref := nullif(v_row ->> v_key, '');
    END IF;
    IF v_ref IS NULL THEN
      CONTINUE;
    END IF;
    -- the referenced row must exist in the same company
    EXECUTE format('SELECT 1 FROM public.%I WHERE id = $1 AND org_id = $2', target)
      INTO found USING v_ref, NEW.org_id;
    IF found IS NULL THEN
      RAISE EXCEPTION '%: %.% names % % which is not a row of this company', TG_NAME, TG_TABLE_NAME, key_name, target, v_ref
        USING ERRCODE = '23503',
              HINT = format('Create the %s row in this company first, or clear %s on this row.', target, key_name);
    END IF;
  END LOOP;
  RETURN NEW;
END $function$;
