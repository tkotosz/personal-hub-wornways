-- Who did what an event tells of (personal-hub's contract/events.md); null when nobody is named.
ALTER TABLE outbox ADD COLUMN actor text;
