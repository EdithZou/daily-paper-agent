-- Free-text research profile Claude uses to judge relevance (falls back to keywords).
ALTER TABLE subscriptions ADD COLUMN profile TEXT;
