ALTER TABLE reminder_receipts ADD COLUMN IF NOT EXISTS planned_date date;
CREATE TABLE IF NOT EXISTS reminder_exports (
 binding_id uuid NOT NULL REFERENCES reminder_bindings(id) ON DELETE CASCADE,
 revision bigint NOT NULL, planned_date date, title text NOT NULL,
 PRIMARY KEY(binding_id,revision)
);

-- Track changes even if a web edit and its reversal both happen between phone syncs.
-- Whole-week versions alone also change when an unrelated occurrence is checked.
CREATE OR REPLACE FUNCTION reminder_facts(s jsonb) RETURNS TABLE(oid text, facts jsonb)
LANGUAGE sql IMMUTABLE AS $$
 SELECT o->>'id', jsonb_build_array(o->'date',o->'completed',o->'executedAt',o->'extra',
                                    o->'tacticId',t->'condition',t->'readingBook',o->'readingRecord')
 FROM jsonb_array_elements(s->'occurrences') o
 JOIN jsonb_array_elements(s->'tactics') t ON t->>'id'=o->>'tacticId'
$$;
CREATE OR REPLACE FUNCTION bump_reminder_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM reminder_bindings WHERE cycle_id=NEW.cycle_id AND week=NEW.number)
 THEN RETURN NEW; END IF;
 WITH changed AS (
   SELECT oid FROM reminder_facts(OLD.state) previous FULL JOIN reminder_facts(NEW.state) current USING(oid)
   WHERE previous.facts IS DISTINCT FROM current.facts
 )
 UPDATE reminder_bindings b SET revision=revision+1 FROM changed
 WHERE b.cycle_id=NEW.cycle_id AND b.week=NEW.number AND b.occurrence_id=changed.oid;
 RETURN NEW;
END;
$$;
DROP FUNCTION IF EXISTS reminder_facts(jsonb,text);
