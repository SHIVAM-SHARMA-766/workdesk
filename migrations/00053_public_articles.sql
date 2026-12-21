-- +goose Up
-- Public articles: a published article's public copy, served at
-- /help/a/<id>-<title>. It is a copy so that edits (the editor saves every
-- second) reach the public only when someone updates it.
CREATE TABLE public_articles (
    page_id        bigint PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
    title          text NOT NULL,
    body           text NOT NULL,
    version        int NOT NULL,              -- the page version it was copied from
    public_at      timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    views          int NOT NULL DEFAULT 0,
    last_viewed_at timestamptz,
    search         tsvector GENERATED ALWAYS AS (
                     setweight(to_tsvector('simple', title), 'A') ||
                     setweight(to_tsvector('simple', left(body, 200000)), 'B')
                   ) STORED
);
CREATE INDEX public_articles_search_idx ON public_articles USING gin (search);

-- An article that stops being published (unpublished, or moved into the
-- journal or clips, with everything under it) stops being public at once.
-- +goose StatementBegin
CREATE FUNCTION public_articles_withdraw() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM public_articles WHERE page_id = NEW.id;
    RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE TRIGGER public_articles_withdraw AFTER UPDATE OF published_at, owner_id ON pages
    FOR EACH ROW WHEN (NEW.published_at IS NULL OR NEW.owner_id IS NOT NULL) EXECUTE FUNCTION public_articles_withdraw();

-- +goose Down
DROP TRIGGER public_articles_withdraw ON pages;
DROP FUNCTION public_articles_withdraw();
DROP TABLE public_articles;
