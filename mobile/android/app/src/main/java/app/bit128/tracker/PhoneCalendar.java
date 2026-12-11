package app.bit128.tracker;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.provider.CalendarContract;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Tracker's Upcoming in a phone calendar: plain Android (no Capacitor), so it can be
 * tested on an emulator (androidTest/PhoneCalendarTest). TrackerCalendarPlugin is the
 * bridge to the app.
 *
 * Each event is { uid, title, date: "YYYY-MM-DD", description, color: "#rrggbb" }.
 * Which phone event belongs to which uid is kept in SharedPreferences, so only
 * Tracker's own events are ever changed. Colours: a Google calendar only keeps
 * colours from its own palette, so the nearest one of those is used there; other
 * calendars take the colour as it is.
 */
public class PhoneCalendar {

    static final String PREFS = "tracker_calendar";
    static final String KEY_MAP = "events"; // { calendarId: n, uids: { uid: eventId } }

    private final Context context;
    private final ContentResolver cr;

    public PhoneCalendar(Context context) {
        this.context = context.getApplicationContext();
        this.cr = this.context.getContentResolver();
    }

    /** Calendars you can add events to: [{ id, name, account, google, color, primary }]. */
    public JSONArray calendars() throws JSONException {
        JSONArray list = new JSONArray();
        String[] cols = {
            CalendarContract.Calendars._ID,
            CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
            CalendarContract.Calendars.ACCOUNT_NAME,
            CalendarContract.Calendars.ACCOUNT_TYPE,
            CalendarContract.Calendars.CALENDAR_COLOR,
            CalendarContract.Calendars.IS_PRIMARY,
        };
        String where = CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL + " >= " + CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR;
        try (Cursor c = cr.query(CalendarContract.Calendars.CONTENT_URI, cols, where, null, null)) {
            while (c != null && c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getLong(0));
                o.put("name", c.getString(1));
                o.put("account", c.getString(2));
                o.put("google", "com.google".equals(c.getString(3)));
                o.put("color", String.format("#%06X", 0xFFFFFF & c.getInt(4)));
                o.put("primary", !c.isNull(5) && c.getInt(5) == 1);
                list.put(o);
            }
        }
        return list;
    }

    /** Adds new events, updates changed ones, removes ones no longer coming. → { added, updated, removed, kept } */
    public JSONObject sync(long calendarId, JSONArray events) throws JSONException, ParseException {
        String[] account = accountOf(calendarId);
        if (account == null) throw new IllegalArgumentException("That calendar isn't on this phone any more: pick it again");
        List<String[]> palette = eventColors(account[0], account[1]); // { key, color } for Google calendars

        JSONObject map = readMap();
        // Moved to another calendar: take ours out of the old one first.
        if (map.optLong("calendarId", -1) != calendarId) {
            removeAll(map);
            map = new JSONObject();
            map.put("calendarId", calendarId);
            map.put("uids", new JSONObject());
        }
        JSONObject uids = map.getJSONObject("uids");
        Set<String> live = new HashSet<>();
        long todayStart = utcDayStart(today());
        int added = 0, updated = 0, removed = 0;
        for (int i = 0; i < events.length(); i++) {
            JSONObject e = events.getJSONObject(i);
            String uid = e.getString("uid");
            long start = utcDayStart(e.getString("date"));
            live.add(uid);
            ContentValues v = new ContentValues();
            v.put(CalendarContract.Events.TITLE, e.optString("title", ""));
            v.put(CalendarContract.Events.DESCRIPTION, e.optString("description", ""));
            v.put(CalendarContract.Events.DTSTART, start);
            v.put(CalendarContract.Events.DTEND, start + 86_400_000L);
            v.put(CalendarContract.Events.ALL_DAY, 1);
            v.put(CalendarContract.Events.EVENT_TIMEZONE, "UTC");
            v.put(CalendarContract.Events.AVAILABILITY, CalendarContract.Events.AVAILABILITY_FREE);
            putColor(v, e.optString("color", ""), palette);
            long existing = uids.optLong(uid, -1);
            if (existing > 0 && startOf(existing) != Long.MIN_VALUE) {
                cr.update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, existing), v, null, null);
                updated++;
            } else {
                v.put(CalendarContract.Events.CALENDAR_ID, calendarId);
                Uri u = cr.insert(CalendarContract.Events.CONTENT_URI, v);
                if (u == null) throw new IllegalStateException("The calendar refused a new event");
                uids.put(uid, ContentUris.parseId(u));
                added++;
            }
        }
        // No longer coming: remove it, unless its day has passed (then it's history; just forget it).
        Set<String> gone = new HashSet<>();
        for (Iterator<String> it = uids.keys(); it.hasNext(); ) {
            String uid = it.next();
            if (!live.contains(uid)) gone.add(uid);
        }
        for (String uid : gone) {
            long id = uids.optLong(uid, -1);
            if (id > 0 && startOf(id) >= todayStart) {
                cr.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), null, null);
                removed++;
            }
            uids.remove(uid);
        }
        writeMap(map);
        JSONObject ret = new JSONObject();
        ret.put("added", added);
        ret.put("updated", updated);
        ret.put("removed", removed);
        ret.put("kept", uids.length());
        return ret;
    }

    /** Removes every coming event Tracker added. */
    public void clear() throws JSONException {
        removeAll(readMap());
        writeMap(new JSONObject());
    }

    // ---------- helpers ----------

    /** { accountName, accountType } of a calendar, or null when it's gone. */
    private String[] accountOf(long calendarId) {
        String[] cols = { CalendarContract.Calendars.ACCOUNT_NAME, CalendarContract.Calendars.ACCOUNT_TYPE };
        try (Cursor c = cr.query(ContentUris.withAppendedId(CalendarContract.Calendars.CONTENT_URI, calendarId), cols, null, null, null)) {
            if (c != null && c.moveToFirst()) return new String[] { c.getString(0), c.getString(1) };
        }
        return null;
    }

    /** The account's own event colours (Google calendars have a fixed palette). */
    private List<String[]> eventColors(String accountName, String accountType) {
        List<String[]> out = new ArrayList<>();
        String[] cols = { CalendarContract.Colors.COLOR_KEY, CalendarContract.Colors.COLOR };
        String where = CalendarContract.Colors.ACCOUNT_NAME + " = ? AND " + CalendarContract.Colors.ACCOUNT_TYPE + " = ? AND "
            + CalendarContract.Colors.COLOR_TYPE + " = " + CalendarContract.Colors.TYPE_EVENT;
        try (Cursor c = cr.query(CalendarContract.Colors.CONTENT_URI, cols, where, new String[] { accountName, accountType }, null)) {
            while (c != null && c.moveToNext()) out.add(new String[] { c.getString(0), String.valueOf(c.getInt(1)) });
        } catch (RuntimeException ignored) {
            // No colour table: use the colour as it is.
        }
        return out;
    }

    private static void putColor(ContentValues v, String hex, List<String[]> palette) {
        if (hex == null || !hex.matches("#[0-9a-fA-F]{6}")) return;
        int want = Color.parseColor(hex);
        if (palette.isEmpty()) {
            v.put(CalendarContract.Events.EVENT_COLOR, want);
            return;
        }
        String best = null;
        long bestD = Long.MAX_VALUE;
        for (String[] p : palette) {
            int c = Integer.parseInt(p[1]);
            long dr = Color.red(c) - Color.red(want), dg = Color.green(c) - Color.green(want), db = Color.blue(c) - Color.blue(want);
            long d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
            if (d < bestD) {
                bestD = d;
                best = p[0];
            }
        }
        v.put(CalendarContract.Events.EVENT_COLOR_KEY, best);
    }

    private void removeAll(JSONObject map) throws JSONException {
        JSONObject uids = map.optJSONObject("uids");
        if (uids == null) return;
        long todayStart;
        try {
            todayStart = utcDayStart(today());
        } catch (ParseException e) {
            todayStart = 0;
        }
        JSONArray names = uids.names();
        for (int i = 0; names != null && i < names.length(); i++) {
            long id = uids.optLong(names.getString(i), -1);
            if (id > 0 && startOf(id) >= todayStart) {
                cr.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), null, null);
            }
        }
    }

    private static String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    static long utcDayStart(String day) throws ParseException {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        f.setLenient(false);
        return f.parse(day).getTime();
    }

    /** The event's start, or Long.MIN_VALUE when it's gone (deleted by hand). */
    private long startOf(long id) {
        String[] cols = { CalendarContract.Events.DTSTART, CalendarContract.Events.DELETED };
        try (Cursor c = cr.query(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), cols, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getInt(1) == 0) return c.getLong(0);
        }
        return Long.MIN_VALUE;
    }

    private JSONObject readMap() {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try {
            return new JSONObject(p.getString(KEY_MAP, "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private void writeMap(JSONObject map) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_MAP, map.toString()).commit();
    }
}
