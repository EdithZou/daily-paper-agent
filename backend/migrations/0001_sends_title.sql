-- Store titles so new papers can be deduped against earlier sends by title
-- (arXiv preprint vs journal version, retitled revisions).
ALTER TABLE sends ADD COLUMN title TEXT;
