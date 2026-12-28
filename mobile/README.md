# 128bit Tracker for Android

The Android app is the same Tracker: the same screens (`../public`) and the same
logic (`../src/domain`, `../src/integrations`), running **on the phone**. It
works fully offline. The database is SQLite compiled to WebAssembly (sql.js)
and is stored on the device.

```
mobile/
  src/main.js        # entry: Android back button, save on background, auto-sync
  src/transport.js   # runs the /api/v1 routes in-process, instead of over HTTP
  src/engine.js      # sql.js + IndexedDB persistence
  src/adapter.js     # makes sql.js look like node:sqlite, so the domain code is shared
  src/sync.js        # phone ⇄ Tracker server sync
  scripts/           # build-www.mjs (bundle), make-icons.py (pixel icon + splash)
  android/           # Capacitor Android project (committed)
  test/              # runs the shared core on sql.js + sync against a real server
```

## Get the APK

Download it from [Releases](https://github.com/Hootywhooo86/128bittracker/releases).
To ship a new release, bump `"version"` in `mobile/package.json` and push.
The **Release APK** workflow tests, builds and publishes `v<version>`.

### Signing (do this once)

Android only installs an update over an existing app if both are signed with
the **same key**. The release workflow refuses to publish until the four
secrets below exist. (v0.1.0–v0.2.1 were each signed with a throwaway key,
which is why they can't update each other. Uninstall one of those once,
then install the first signed release.)

Repo → Settings → Secrets and variables → Actions → New repository secret:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 128bittracker-release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | `tracker` |
| `ANDROID_KEY_PASSWORD` | key password |

Keep the `.jks` file and its passwords somewhere safe, like a password
manager. If you lose them you can't update the app on anyone's phone, and the
Play Store needs the same key forever. Never commit them.

## Build the APK yourself

Needs Node 22, JDK 21 and the Android SDK (`ANDROID_HOME`, platform 35).

```bash
cd mobile
npm ci
npm test                 # device + sync tests
npm run apk              # → android/app/build/outputs/apk/debug/app-debug.apk
```

`npm run apk` bundles `www/` with esbuild, runs `cap sync`, then runs Gradle.
Every push also builds the APK on GitHub Actions (**Actions → Android APK →
artifacts**).

**Installing:** copy the `.apk` to the phone and open it. Android will ask you
to allow installs from that source. Local builds are debug-signed, which is
fine for testing. Signed releases come from CI (see *Signing* above).

## Updates

The app checks GitHub Releases when it opens (at most every 6 hours) and
shows a **"vX.Y.Z IS OUT → UPDATE"** banner when a newer signed release
exists. Tapping it downloads the APK, and Android installs it as an update.
Data is kept. **Sync → Check for updates** checks on demand. Pre-releases
are ignored.

## Reminders

Give any habit a **daily reminder** time (edit the habit). The app schedules
local notifications for the next 7 days. It skips today once the habit is
done, and re-plans whenever you open the app or log something. Android asks
for notification permission the first time.

## Finished alerts (also while the app is closed)

Finish a book, movie or season in 128bitPlay and the phone says **BOOK DONE!** A native
job (`FinishedWorker.java`, WorkManager) asks the account server about every 15 minutes,
app open or not. It holds its own key, which can only read what was finished lately
(`tracker_finished` in `supabase/tracker.sql`). It needs the 128bit account signed in.
Android may delay it in battery saver, and *Force stop* pauses it until the next open.
Switch: **Sync → Finished alerts**.

## Backups

With a server linked, every sync that changed something also uploads a full
snapshot. The server keeps the last 10 per phone. **Sync → Restore from
server** rebuilds a new or reset phone from the newest one. **Export / Import
JSON** works without a server.

## 128bit family account

**Sync → 128bit family account**: sign in with the account you use in
128bitPlay. Every 5 minutes, and when the app opens, Tracker pulls what Play
and Fit posted to the family feed and shares its own habit completions,
streaks, trophies and finished items. You don't need a Tracker server for this.

## Game platforms

**Sync → Game platforms**: Steam (Web API key + public profile), Xbox
(OpenXBL key) and PlayStation (NPSSO, unofficial, opt-in). They sync every
12 hours, or tap Sync now. RetroAchievements (username + free Web API key)
covers retro games: mastering one earns the golden controller.

## Media accounts

**Sync → Media accounts**: AniList and Letterboxd (just a username), Goodreads
(profile link), Hardcover (API token), MyAnimeList and Trakt (free Client ID +
username) and Last.fm (free API key). Your lists come in with status, progress
and ratings, and re-sync every 12 hours. Finished anime earns the golden idol.

Plex / Jellyfin / Emby auto-tracking needs the Tracker server, because a phone
can't receive webhooks (see `docs/API.md`, *Auto-tracking*).

## Connecting to a Tracker server (optional)

The phone can't receive webhooks, so the Tracker **server** (`npm start` in
the repo root, on a machine that 128bitplay can reach) acts as the hub:

```
128bitplay ──POST /events──▶ Tracker server ◀──sync──▶ phone
                              │
                              └──webhooks──▶ 128bitplay (streaks, completions)
```

1. On the server: **Connect → API keys**. Create a `128bitplay` key
   (*read + send events*) for 128bitplay, and a *phone sync* key for your phone.
2. On the phone: **Sync** tab. Enter the server URL and paste the phone key.

The phone syncs at launch, whenever it comes back to the foreground, every 5
minutes while open, and when you tap **Sync now**:
- **Pull**: events 128bitplay and the other apps sent to the server are applied
  on the phone. Games land in the Library, play time goes to the Play time habit, etc.
- **Push**: the phone's own events (`habit.completed`, `streak.milestone`,
  `item.completed`, …) go to the server, which forwards them to webhooks.
  Linking only pushes what happens from then on.

Plain `http://` is allowed so a server on your home network works. Use
`https://` for anything on the internet: the sync key is a password.
