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
CREATE TABLE reminder_receipts (
 binding_id uuid NOT NULL REFERENCES reminder_bindings(id) ON DELETE CASCADE,
 event_key text NOT NULL, checked_at timestamptz, revision bigint NOT NULL,
 result text NOT NULL, reason text, title text NOT NULL, resolved_at timestamptz,
 PRIMARY KEY(binding_id,event_key)
);
-- Track changes even if a web edit and its reversal both happen between phone syncs.
-- Whole-week versions alone also change when an unrelated occurrence is checked.
CREATE FUNCTION reminder_facts(s jsonb, oid text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_array(o->'date',o->'completed',o->'executedAt',o->'extra',
                          t->'condition',t->'readingBook',o->'readingRecord')
 FROM jsonb_array_elements(s->'occurrences') o
 JOIN jsonb_array_elements(s->'tactics') t ON t->>'id'=o->>'tacticId'
 WHERE o->>'id'=oid
$$;
CREATE FUNCTION bump_reminder_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE reminder_bindings b SET revision=revision+1
 WHERE b.cycle_id=NEW.cycle_id AND b.week=NEW.number
 AND reminder_facts(OLD.state,b.occurrence_id) IS DISTINCT FROM reminder_facts(NEW.state,b.occurrence_id);
 RETURN NEW;
END;
$$;
CREATE TRIGGER reminder_week_changed AFTER UPDATE OF state ON weeks
 FOR EACH ROW EXECUTE FUNCTION bump_reminder_revision();
