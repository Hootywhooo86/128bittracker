package app.bit128.tracker;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Upcoming episodes and releases → a calendar on the phone (mobile/src/phone-calendar.js).
 *
 *   calendars()            the calendars you can write to (asks for calendar access first)
 *   sync({ calendarId, events: [{ uid, title, date: "YYYY-MM-DD", description }] })
 *                          adds new events, updates changed ones, removes ones no longer
 *                          coming; past events are left alone
 *   clear()                removes every event Tracker added
 *
 * Which phone event belongs to which Upcoming entry is kept in SharedPreferences
 * (uid → event id), so only Tracker's own events are ever changed. A Google
 * account's calendar syncs them on to Google Calendar everywhere.
 */
@CapacitorPlugin(
    name = "TrackerCalendar",
    permissions = { @Permission(alias = "calendar", strings = { Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR }) }
)
public class TrackerCalendarPlugin extends Plugin {

    private static final String PREFS = "tracker_calendar";
    private static final String KEY_MAP = "events"; // { calendarId: n, uids: { uid: eventId } }

    private boolean allowed() {
        return getPermissionState("calendar") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void calendars(PluginCall call) {
        if (!allowed()) {
            requestPermissionForAlias("calendar", call, "calendarsAfterPermission");
            return;
        }
        listCalendars(call);
    }

    @PermissionCallback
    private void calendarsAfterPermission(PluginCall call) {
        if (!allowed()) {
            call.reject("Calendar access was not allowed", "denied");
            return;
        }
        listCalendars(call);
    }

    private void listCalendars(PluginCall call) {
        JSArray list = new JSArray();
        String[] cols = {
            CalendarContract.Calendars._ID,
            CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
            CalendarContract.Calendars.ACCOUNT_NAME,
            CalendarContract.Calendars.ACCOUNT_TYPE,
            CalendarContract.Calendars.CALENDAR_COLOR,
            CalendarContract.Calendars.IS_PRIMARY,
        };
        String where = CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL + " >= " + CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR
            + " AND " + CalendarContract.Calendars.VISIBLE + " = 1";
        try (Cursor c = getContext().getContentResolver().query(CalendarContract.Calendars.CONTENT_URI, cols, where, null, null)) {
            while (c != null && c.moveToNext()) {
                JSObject o = new JSObject();
                o.put("id", c.getLong(0));
                o.put("name", c.getString(1));
                o.put("account", c.getString(2));
                o.put("google", "com.google".equals(c.getString(3)));
                o.put("color", String.format("#%06X", 0xFFFFFF & c.getInt(4)));
                o.put("primary", !c.isNull(5) && c.getInt(5) == 1);
                list.put(o);
            }
        } catch (SecurityException e) {
            call.reject("Calendar access was not allowed", "denied");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("calendars", list);
        call.resolve(ret);
    }

    @PluginMethod
    public void sync(PluginCall call) {
        if (!allowed()) {
            call.reject("Calendar access was not allowed", "denied");
            return;
        }
        // getLong() only accepts a Long, and a small id arrives from JSON as an Integer: read it as a number.
        long calendarId = call.getData().optLong("calendarId", -1);
        JSArray events = call.getArray("events");
        if (calendarId <= 0 || events == null) {
            call.reject("calendarId and events are required");
            return;
        }
        ContentResolver cr = getContext().getContentResolver();
        try {
            JSONObject map = readMap();
            // Moved to another calendar: take ours out of the old one first.
            if (map.optLong("calendarId", -1) != calendarId) {
                removeAll(cr, map);
                map = new JSONObject();
                map.put("calendarId", calendarId);
                map.put("uids", new JSONObject());
            }
            JSONObject uids = map.getJSONObject("uids");
            Set<String> live = new HashSet<>();
            long todayStart = utcDayStart(new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new java.util.Date()));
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
                long existing = uids.optLong(uid, -1);
                if (existing > 0 && exists(cr, existing)) {
                    cr.update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, existing), v, null, null);
                    updated++;
                } else {
                    v.put(CalendarContract.Events.CALENDAR_ID, calendarId);
                    Uri u = cr.insert(CalendarContract.Events.CONTENT_URI, v);
                    if (u != null) {
                        uids.put(uid, ContentUris.parseId(u));
                        added++;
                    }
                }
            }
            // No longer coming: remove it, unless its day has passed (then it's history; just forget it).
            Iterator<String> it = uids.keys();
            Set<String> gone = new HashSet<>();
            while (it.hasNext()) {
                String uid = it.next();
                if (!live.contains(uid)) gone.add(uid);
            }
            for (String uid : gone) {
                long id = uids.optLong(uid, -1);
                if (id > 0 && startOf(cr, id) >= todayStart) {
                    cr.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), null, null);
                    removed++;
                }
                uids.remove(uid);
            }
            writeMap(map);
            JSObject ret = new JSObject();
            ret.put("added", added);
            ret.put("updated", updated);
            ret.put("removed", removed);
            call.resolve(ret);
        } catch (JSONException | ParseException | SecurityException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        if (!allowed()) {
            writeMap(new JSONObject());
            call.resolve();
            return;
        }
        try {
            removeAll(getContext().getContentResolver(), readMap());
            writeMap(new JSONObject());
            call.resolve();
        } catch (JSONException | SecurityException e) {
            call.reject(e.getMessage());
        }
    }

    private void removeAll(ContentResolver cr, JSONObject map) throws JSONException {
        JSONObject uids = map.optJSONObject("uids");
        if (uids == null) return;
        long todayStart;
        try {
            todayStart = utcDayStart(new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new java.util.Date()));
        } catch (ParseException e) {
            todayStart = 0;
        }
        JSONArray names = uids.names();
        for (int i = 0; names != null && i < names.length(); i++) {
            long id = uids.optLong(names.getString(i), -1);
            if (id > 0 && startOf(cr, id) >= todayStart) {
                cr.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), null, null);
            }
        }
    }

    private static long utcDayStart(String day) throws ParseException {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.parse(day).getTime();
    }

    private static boolean exists(ContentResolver cr, long id) {
        return startOf(cr, id) != Long.MIN_VALUE;
    }

    /** The event's start, or Long.MIN_VALUE when it's gone (deleted by hand). */
    private static long startOf(ContentResolver cr, long id) {
        String[] cols = { CalendarContract.Events.DTSTART, CalendarContract.Events.DELETED };
        try (Cursor c = cr.query(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), cols, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getInt(1) == 0) return c.getLong(0);
        }
        return Long.MIN_VALUE;
    }

    private JSONObject readMap() {
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try {
            return new JSONObject(p.getString(KEY_MAP, "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private void writeMap(JSONObject map) {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_MAP, map.toString()).apply();
    }
}
