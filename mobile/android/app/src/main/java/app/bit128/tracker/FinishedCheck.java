package app.bit128.tracker;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * "BOOK DONE!" without the app: asks the account server what was finished since last
 * time and shows a notification for each thing that's news. FinishedWorker runs it about
 * every 15 minutes; the app (mobile/src/notify.js, through TrackerNotifyPlugin) sets it up.
 *
 * Two lists keep it from repeating itself, both of "kind|title":
 *   known     what the app's library already has (finished in the app, or synced)
 *   notified  what was shown, by this or by the app
 */
final class FinishedCheck {

    static final String PREFS = "tracker_notify";
    static final String WORK = "finished-check";
    static final String CHANNEL = "finished";
    private static final int SHOW_MAX = 5;
    private static final int NOTIFIED_MAX = 300;

    private FinishedCheck() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Set up (or bring up to date) and scheduled. True: the server refused this key, get a new one. */
    static synchronized boolean configure(Context context, String url, String anon, String key, String since, JSONArray known) {
        SharedPreferences p = prefs(context);
        boolean same = key.equals(p.getString("key", null));
        if (same && p.getBoolean("refused", false)) {
            stop(context);
            return true;
        }
        // Both times are the server's own, written the same way, so they compare as text.
        String mine = same ? p.getString("since", "") : "";
        p.edit()
            .putString("url", url)
            .putString("anon", anon)
            .putString("key", key)
            .putString("since", since != null && since.compareTo(mine) > 0 ? since : mine)
            .putString("known", known.toString())
            .putBoolean("refused", false)
            .apply();
        PeriodicWorkRequest work = new PeriodicWorkRequest.Builder(FinishedWorker.class, 15, TimeUnit.MINUTES)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build();
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, work);
        return false;
    }

    /** Signed out or switched off. What was shown is remembered. */
    static synchronized void stop(Context context) {
        prefs(context).edit().remove("url").remove("anon").remove("key").remove("since").remove("known").remove("refused").apply();
        WorkManager.getInstance(context).cancelUniqueWork(WORK);
    }

    /** Of these keys, the ones not shown yet; they count as shown from now on. */
    static synchronized List<String> claim(Context context, List<String> keys) {
        Set<String> notified = read(context, "notified");
        List<String> fresh = new ArrayList<>();
        for (String k : keys) if (notified.add(k)) fresh.add(k);
        if (!fresh.isEmpty()) {
            List<String> all = new ArrayList<>(notified);
            JSONArray keep = new JSONArray(all.subList(Math.max(0, all.size() - NOTIFIED_MAX), all.size()));
            prefs(context).edit().putString("notified", keep.toString()).commit();
        }
        return fresh;
    }

    private static Set<String> read(Context context, String name) {
        Set<String> out = new LinkedHashSet<>();
        try {
            JSONArray a = new JSONArray(prefs(context).getString(name, "[]"));
            for (int i = 0; i < a.length(); i++) out.add(a.getString(i));
        } catch (JSONException e) {
            // Unreadable: start over.
        }
        return out;
    }

    /** One check. Throws when the server couldn't be reached, so the job tries again. */
    static void run(Context context) throws IOException, JSONException {
        SharedPreferences p = prefs(context);
        String key = p.getString("key", null);
        if (key == null || p.getBoolean("refused", false)) return;
        JSONObject ask = new JSONObject().put("notify_key", key).put("since", p.getString("since", null));
        JSONObject res = post(context, p.getString("url", ""), p.getString("anon", ""), key, ask);
        if (res == null) return;

        List<JSONObject> news = new ArrayList<>();
        synchronized (FinishedCheck.class) {
            // Signed out, or another account, while we were asking.
            if (!key.equals(p.getString("key", null))) return;
            Set<String> known = read(context, "known");
            JSONArray items = res.getJSONArray("items");
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.getJSONObject(i);
                String k = it.getString("kind") + "|" + it.getString("title");
                if (!known.contains(k) && !claim(context, java.util.Collections.singletonList(k)).isEmpty()) news.add(it);
            }
            String at = res.getString("at");
            if (at.compareTo(p.getString("since", "")) > 0) p.edit().putString("since", at).commit();
        }
        for (JSONObject it : news.subList(0, Math.min(SHOW_MAX, news.size()))) show(context, it.getString("kind"), it.getString("title"));
    }

    private static JSONObject post(Context context, String url, String anon, String key, JSONObject body) throws IOException, JSONException {
        HttpURLConnection c = (HttpURLConnection) new URL(url + "/rest/v1/rpc/tracker_finished").openConnection();
        try {
            c.setConnectTimeout(20_000);
            c.setReadTimeout(20_000);
            c.setRequestMethod("POST");
            c.setRequestProperty("apikey", anon);
            c.setRequestProperty("Content-Type", "application/json");
            c.setDoOutput(true);
            try (OutputStream o = c.getOutputStream()) {
                o.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int status = c.getResponseCode();
            String text = readAll(status < 400 ? c.getInputStream() : c.getErrorStream());
            if (status < 400) return new JSONObject(text);
            if (text.contains("Unknown key")) {
                // The app gets a new key the next time it's open.
                synchronized (FinishedCheck.class) {
                    if (key.equals(prefs(context).getString("key", null))) prefs(context).edit().putBoolean("refused", true).commit();
                }
                return null;
            }
            throw new IOException("the account server answered " + status);
        } finally {
            c.disconnect();
        }
    }

    private static String readAll(InputStream in) throws IOException {
        if (in == null) return "";
        try (InputStream i = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = i.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }

    // Same words as the app's own (mobile/src/reminder-plan.js).
    private static String headline(String kind) {
        switch (kind) {
            case "cd": return "🏆 BOOK DONE!";
            case "vhs": return "🏆 MOVIE CLEAR!";
            case "tv": return "🏆 SEASON CLEAR!";
            case "anime": return "🏆 SERIES CLEAR!";
            default: return "🏆 TROPHY!";
        }
    }

    private static String trophy(String kind) {
        switch (kind) {
            case "cd": return "Golden CD";
            case "vhs": return "Golden VHS";
            case "tv": return "Golden TV";
            case "anime": return "Golden Idol";
            default: return "trophy";
        }
    }

    private static void show(Context context, String kind, String title) {
        NotificationManagerCompat nm = NotificationManagerCompat.from(context);
        if (!nm.areNotificationsEnabled()) return;
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Finished", NotificationManager.IMPORTANCE_DEFAULT));
        String key = kind + "|" + title;
        try {
            nm.notify(key, 1, new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_tracker)
                .setColor(0xFFFF9F1C)
                .setContentTitle(headline(kind))
                .setContentText(title + " — " + trophy(kind) + " earned")
                .setContentIntent(ContinueWidgetProvider.open(context, "app.bit128.tracker://finished", 900))
                .setAutoCancel(true)
                .build());
        } catch (SecurityException e) {
            // Notifications were just turned off.
        }
    }
}
