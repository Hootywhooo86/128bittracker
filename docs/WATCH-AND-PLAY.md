# Watch & play connections

What you watched and played on other services, brought into Tracker. Files go
in through **Library → Import** (or `POST /api/v1/imports`); live connections
are under **Connect / Sync → Moving from another tracker**. Re-importing the
same file never doubles anything: sessions are keyed per item per day, day
summaries per day.

## Files

| Service | How to get the file | What comes in |
|---|---|---|
| **Netflix** (full) | netflix.com → Account → *Download your personal information* → *Submit request*. The email link gives a zip: `CONTENT_INTERACTION/ViewingActivity.csv` | Shows (one item each, seasons inside) and movies; watch time as sessions (one per item per day). Trailers and previews (*Supplemental Video Type*) and plays under a minute are skipped. Several profiles: you're asked which is yours. |
| **Netflix** (quick) | netflix.com → your profile → Account → *Viewing activity* → *Download all* (`NetflixViewingHistory.csv`, columns Title, Date) | The same, without watch time. Listed movies count as watched. |
| **Prime Video** | amazon.com/gp/privacycentral/dsar → *Request your data* → Prime Video. The zip has `Digital.PrimeVideo.Viewinghistory/Digital.PrimeVideo.Viewinghistory.csv` | Shows and movies with watch time, like Netflix. Trailers skipped. |
| **YouTube** | takeout.google.com → deselect all → *YouTube and YouTube Music* → *Multiple formats* → History: **JSON** → only *history*. Use `YouTube and YouTube Music/history/watch-history.json` | One timeline line per day ("12 YouTube videos · mostly Kurzgesagt", type `videos.watched`), and the channels you watched 5+ videos from as Library items (type `other`, `meta.videos`). Ads and YouTube Music plays are skipped. |
| **GOG Galaxy** | GOG Galaxy has no API. Run the community *GOG Galaxy 2.0 Export Script* (github.com/AB1908/GOG-Galaxy-Export-Script) on the Galaxy database; import its `gameDB.csv` (comma, tab or semicolon separated) | Games from every platform Galaxy links (title, platforms, `gameMins` play time, last played, tags). A game already in your Library (e.g. from Steam) is reused, not doubled. |
| **Epic Games** | Epic has no play-time API. Either `legendary list --json > epic.json` (Legendary launcher), or Heroic's `~/.config/heroic/store_cache/legendary_library.json` (Windows: `%APPDATA%\heroic\…`). Heroic's play time: `~/.config/heroic/store/timestamp.json` (import after the library) | Owned games (planned until played), covers; play time where Heroic recorded it. Heroic's `gog_library.json` works too (→ GOG). |

## Live connections

| Service | Needs | Notes |
|---|---|---|
| **Simkl** | A Simkl client id: simkl.com/settings/developer → *New app* (redirect `urn:ietf:wg:oauth:2.0:oob`); paste it under *Advanced: your own API keys → Simkl*, or build it in as `SIMKL_CLIENT_ID` in `src/integrations/connectors/simkl.js`. Then **GET A CODE**, enter it at simkl.com/pin, **I ENTERED IT**. | `/sync/all-items` (later syncs only what changed): shows and anime with every watched episode, movies, ratings, imdb/tmdb/tvdb/mal/anilist/kitsu ids in meta. |
| **Spotify** | The 128bit account, and `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` on the account server (developer.spotify.com/dashboard → *Create app*, redirect URI = the Connect callback in `docs/SUPABASE-SETUP.md`, Web API). | Recently played (Spotify shares only the last 50, so it counts from your first sync on): albums with play counts, one `music.listened` line per day. |
| **ListenBrainz** | Your user token from listenbrainz.org/settings. | Listens (first sync: the latest 10,000; then only new ones): albums with play counts like Last.fm, one `music.listened` line per day. |
| **HowLongToBeat** | Nothing. | Game items show "≈ X h left" (main story − your play time). Unofficial: the search path changes now and then, so it's looked up defensively, cached 30 days per title, and silently skipped when it fails. |
