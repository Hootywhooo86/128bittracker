# Book & audiobook imports

Library → **Import** (or `POST /api/v1/imports` with `{ text, filename }`) takes
the file as it comes out of each service; the format is detected from its
headers / JSON shape, so the file name doesn't matter. Re-importing the same
file updates instead of duplicating.

Audible, Libby, Kindle and the Audiobookshelf connector share one merge
(`src/integrations/book-imports.js`):

- An item already in your Library is matched by the service's own id, then by
  **ASIN** / ISBN, then by **title + author** (an audiobook only matches an
  audiobook, an ebook or paper book only a non-audiobook).
- Status only moves forward (planned → reading → finished): a finished book
  stays finished. Missing details (narrator, series, cover, ASIN…) are filled in;
  what you typed yourself isn't overwritten.
- Bulk imports stay off the timeline.

| Service | Becomes | Status |
|---|---|---|
| Audible | audiobooks (`meta.format: audiobook`, `asin`, `narrator`, `runtime_min`, `series`, `series_position`) | finished / 100% → done; 1–99% → reading with `meta.pct`; otherwise planned |
| Libby | books, or audiobooks when the export says so | borrowed (and not returned since) → reading; returned with no later borrow → done; holds only → planned |
| StoryGraph | books; `Format: audio` → audiobook | read → done, currently-reading → reading, to-read → planned, did-not-finish → dropped, paused → on hold; stars ×2 → rating 1–10 |
| Kindle | ebooks; reading sessions → reading time per day | finished flag or ≥ 95% → done; read at all → reading; owned only → planned |

## Audible

Audible has no public API for your library, so use one of these exports:

- **audible-cli** (`pip install audible-cli`, then `audible quickstart` once):
  `audible library export` writes `library.tsv`; `--format csv` or
  `--format json` work too. Has `percent_complete` / `is_finished`, so progress
  comes across.
- **OpenAudible**: File → Export → Library to CSV (no listening progress: books
  come in as planned).
- **Audible Library Extractor** (browser extension): extract, then export the
  library as CSV. Its `Progress` column ("Finished", "2 hrs left") is used.

Series info from the export marks the book as looked up, so Stats → Series
doesn't search for it again.

## Libby

Libby → **Shelf** → **Timeline** → **Actions** → **Export Timeline**, then pick
**Data (JSON)** or **Spreadsheet (CSV)** and save the file. Each borrow / return /
hold is one row; Tracker groups them per title. Returns count as finished only
when there's no later borrow (so a re-borrowed book stays "reading"). Libby
doesn't always say whether a title was an ebook or an audiobook; without it, a
title comes in as a book.

## The StoryGraph

StoryGraph → your profile → **Manage Account** → **Export StoryGraph Library**;
the CSV arrives by email / download.

## Kindle

Amazon → Account → **Request your data** (amazon.com/hz/privacy-central/data-requests)
→ request **Kindle** (or everything). When the zip arrives:

1. `Kindle/Kindle.Devices.ReadingSession/Kindle.Devices.ReadingSession.csv`:
   one row per reading session (ASIN, start/end, `total_reading_millis`).
   Import this first: each book you read becomes "reading", with the time per
   day as sessions. The file has no titles, so they show as
   "Kindle book B0…" until step 2.
2. `Digital.Content.Ownership` / `Digital Items.csv` (any CSV or JSON with
   `ASIN` + `Product Name`): names the books from step 1 and adds the ones you
   own but haven't opened as planned. Apps, music and video are skipped.

A book is marked finished only when a file has a finished / marked-as-read
column or a percent ≥ 95; otherwise it stays "reading" (finish it in Tracker).

## Audiobookshelf (live connector)

Connect → Moving from another tracker → **Audiobookshelf**: the server address
and an API token (Audiobookshelf → Settings → Users → your account → API token,
or Settings → API Keys on newer servers). Sync pulls `/api/me` progress for the
books in your book libraries (podcast libraries are skipped): finished → done,
started → reading with `meta.pct` and `meta.position_sec`, series from the
first series entry. Type `yes` in "Also add unstarted books?" to add the rest of
the library as planned. Later syncs only touch books changed since the last
one. Covers point at `{server}/api/items/{id}/cover?token=…`, so the token is part
of the cover link: anyone who sees that link (say, on a public list) could use
it. Use the token of a separate, listen-only Audiobookshelf user.
