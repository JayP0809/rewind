-- Stage 9.2: resolving a recorded time to a sequence ("what was known at 14:05?").
--
-- V3's (organization_id, recorded_at) INCLUDE (sequence) index cannot return the highest
-- sequence among events with the same recorded time without a sort, so the planner preferred
-- walking the sequence index backwards, which far back in a long history reads most of it.
-- With sequence as a key column, "order by recorded_at desc, sequence desc limit 1" is one
-- backward index probe. V3 stays as applied; history of migrations is never edited.

drop index inventory_event_recorded_at;
create index inventory_event_recorded_at on inventory_event (organization_id, recorded_at, sequence);
