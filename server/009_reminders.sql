-- A device can only see bindings already exported for its profile.
CREATE TABLE reminder_devices (
 profile_id uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
 pairing_hash text UNIQUE, pairing_expires timestamptz,
 token_hash text UNIQUE, last_applied timestamptz,
 lease uuid, lease_expires timestamptz
);
CREATE TABLE reminder_bindings (
 id uuid PRIMARY KEY, profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
 cycle_id uuid NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
 week integer NOT NULL, occurrence_id text NOT NULL, revision bigint NOT NULL DEFAULT 1,
 materialized boolean NOT NULL DEFAULT false,
 UNIQUE(cycle_id,week,occurrence_id)
);
CREATE TABLE reminder_exports (
 binding_id uuid NOT NULL REFERENCES reminder_bindings(id) ON DELETE CASCADE,
 revision bigint NOT NULL, planned_date date, title text NOT NULL,
 PRIMARY KEY(binding_id,revision)
);
CREATE TABLE reminder_receipts (
 binding_id uuid NOT NULL REFERENCES reminder_bindings(id) ON DELETE CASCADE,
 event_key text NOT NULL, checked_at timestamptz, revision bigint NOT NULL,
 result text NOT NULL, reason text, planned_date date, title text NOT NULL, resolved_at timestamptz,
 PRIMARY KEY(binding_id,event_key)
);
-- Track changes even if a web edit and its reversal both happen between phone syncs.
-- Whole-week versions alone also change when an unrelated occurrence is checked.
CREATE FUNCTION reminder_facts(s jsonb) RETURNS TABLE(oid text, facts jsonb)
LANGUAGE sql IMMUTABLE AS $$
 SELECT o->>'id', jsonb_build_array(o->'date',o->'completed',o->'executedAt',o->'extra',
                                    o->'tacticId',t->'condition',t->'readingBook',o->'readingRecord')
 FROM jsonb_array_elements(s->'occurrences') o
 JOIN jsonb_array_elements(s->'tactics') t ON t->>'id'=o->>'tacticId'
$$;
CREATE FUNCTION bump_reminder_revision() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER reminder_week_changed AFTER UPDATE OF state ON weeks
 FOR EACH ROW EXECUTE FUNCTION bump_reminder_revision();
