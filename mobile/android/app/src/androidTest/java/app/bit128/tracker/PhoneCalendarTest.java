package app.bit128.tracker;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.provider.CalendarContract;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.rule.GrantPermissionRule;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Upcoming → a phone calendar, on a real (emulated) phone: once straight through
 * PhoneCalendar, once through the whole app (its JS, the Capacitor bridge and the
 * plugin), the way you'd connect a calendar in Tracker.
 */
@RunWith(AndroidJUnit4.class)
public class PhoneCalendarTest {

    @Rule
    public GrantPermissionRule permissions = GrantPermissionRule.grant(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR);

    private static final String ACCOUNT = "tracker-test";
    private Context context;
    private ContentResolver cr;
    private long calendarId;

    private static Uri asSyncAdapter(Uri uri) {
        return uri.buildUpon()
            .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, ACCOUNT)
            .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
            .build();
    }

    @Before
    public void makeCalendar() {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        cr = context.getContentResolver();
        context.getSharedPreferences(PhoneCalendar.PREFS, Context.MODE_PRIVATE).edit().clear().commit();
        ContentValues v = new ContentValues();
        v.put(CalendarContract.Calendars.ACCOUNT_NAME, ACCOUNT);
        v.put(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL);
        v.put(CalendarContract.Calendars.NAME, "Tracker test");
        v.put(CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, "Tracker test");
        v.put(CalendarContract.Calendars.CALENDAR_COLOR, 0xFF2DD4BF);
        v.put(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.CAL_ACCESS_OWNER);
        v.put(CalendarContract.Calendars.OWNER_ACCOUNT, ACCOUNT);
        v.put(CalendarContract.Calendars.VISIBLE, 1);
        v.put(CalendarContract.Calendars.SYNC_EVENTS, 1);
        Uri u = cr.insert(asSyncAdapter(CalendarContract.Calendars.CONTENT_URI), v);
        assertNotNull("could not make a test calendar", u);
        calendarId = ContentUris.parseId(u);
    }

    @After
    public void removeCalendar() {
        cr.delete(asSyncAdapter(ContentUris.withAppendedId(CalendarContract.Calendars.CONTENT_URI, calendarId)), null, null);
    }

    /** [title, dtstart, allDay, color] of each event in the test calendar. */
    private List<Object[]> events() {
        List<Object[]> out = new ArrayList<>();
        String[] cols = { CalendarContract.Events.TITLE, CalendarContract.Events.DTSTART, CalendarContract.Events.ALL_DAY, CalendarContract.Events.EVENT_COLOR };
        try (Cursor c = cr.query(CalendarContract.Events.CONTENT_URI, cols,
                CalendarContract.Events.CALENDAR_ID + " = ? AND " + CalendarContract.Events.DELETED + " = 0",
                new String[] { String.valueOf(calendarId) }, CalendarContract.Events.DTSTART)) {
            while (c != null && c.moveToNext()) out.add(new Object[] { c.getString(0), c.getLong(1), c.getInt(2), c.isNull(3) ? null : c.getInt(3) });
        }
        return out;
    }

    private static String inDays(int n) {
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.add(java.util.Calendar.DAY_OF_MONTH, n);
        return String.format(java.util.Locale.US, "%tF", cal);
    }

    @Test
    public void addsUpdatesAndRemovesEventsWithDatesAndColours() throws Exception {
        JSONArray list = new JSONArray()
            .put(new JSONObject().put("uid", "ep-1").put("title", "📺 Severance S2 E3").put("date", inDays(2)).put("description", "TV").put("color", "#facc15"))
            .put(new JSONObject().put("uid", "rel-2").put("title", "🎬 Dune · In cinemas").put("date", inDays(9)).put("description", "Movie").put("color", "#a855f7"));
        PhoneCalendar pc = new PhoneCalendar(context);
        JSONObject r = pc.sync(calendarId, list);
        assertEquals(2, r.getInt("added"));

        List<Object[]> got = events();
        assertEquals(2, got.size());
        assertEquals("📺 Severance S2 E3", got.get(0)[0]);
        assertEquals(PhoneCalendar.utcDayStart(inDays(2)), (long) (Long) got.get(0)[1]);
        assertEquals(1, (int) (Integer) got.get(0)[2]);
        assertEquals(Color.parseColor("#facc15") & 0xFFFFFF, ((Integer) got.get(0)[3]) & 0xFFFFFF);
        assertEquals(Color.parseColor("#a855f7") & 0xFFFFFF, ((Integer) got.get(1)[3]) & 0xFFFFFF);

        // Same again: updated in place, nothing doubled.
        r = pc.sync(calendarId, list);
        assertEquals(0, r.getInt("added"));
        assertEquals(2, r.getInt("updated"));
        assertEquals(2, events().size());

        // The movie's gone from your list, the episode moved a day.
        JSONArray later = new JSONArray().put(list.getJSONObject(0).put("date", inDays(3)));
        r = pc.sync(calendarId, later);
        assertEquals(1, r.getInt("removed"));
        got = events();
        assertEquals(1, got.size());
        assertEquals(PhoneCalendar.utcDayStart(inDays(3)), (long) (Long) got.get(0)[1]);

        pc.clear();
        assertEquals(0, events().size());
    }

    // ---------- the whole app: JS → bridge → plugin → calendar ----------

    private static String js(ActivityScenario<MainActivity> scenario, String script) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> out = new AtomicReference<>();
        scenario.onActivity((a) -> {
            WebView w = a.getBridge().getWebView();
            w.evaluateJavascript(script, (v) -> {
                out.set(v);
                done.countDown();
            });
        });
        assertTrue("JavaScript didn't answer", done.await(30, TimeUnit.SECONDS));
        return out.get();
    }

    /** Runs an async snippet in the app and waits for its JSON result. */
    private static JSONObject app(ActivityScenario<MainActivity> scenario, String body, int seconds) throws Exception {
        js(scenario, "window.__t = null; (async () => {" + body + "})().then((x) => { window.__t = JSON.stringify({ ok: x }); })"
            + ".catch((e) => { window.__t = JSON.stringify({ error: String(e && e.message || e) }); }); 0");
        long until = System.currentTimeMillis() + seconds * 1000L;
        while (System.currentTimeMillis() < until) {
            String v = js(scenario, "window.__t");
            if (v != null && !"null".equals(v)) {
                JSONObject o = new JSONObject(new JSONArray("[" + v + "]").getString(0));
                if (o.has("error")) fail("app: " + o.getString("error"));
                return o;
            }
            Thread.sleep(500);
        }
        fail("app didn't finish in " + seconds + "s");
        return null;
    }

    @Test
    public void connectingACalendarInTheAppWritesUpcoming() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            // The app's JS is up.
            long until = System.currentTimeMillis() + 60_000;
            while (!"\"function\"".equals(js(scenario, "typeof window.__trackerRequest"))) {
                if (System.currentTimeMillis() > until) fail("the app never started");
                Thread.sleep(500);
            }
            String movieDay = inDays(5);
            String showDay = inDays(6);
            JSONObject r = app(scenario,
                "const q = window.__trackerRequest;"
                + "const m = await q('POST', '/items', { type: 'movie', title: 'Calendar Test Movie', status: 'planned', meta: { release_date: '" + movieDay + "' } });"
                + "if (m.status >= 400) throw new Error('item: ' + JSON.stringify(m.data));"
                + "await q('POST', '/items', { type: 'show', title: 'Calendar Test Show', status: 'active', meta: { release_date: '" + showDay + "' } });"
                + "const c = await q('PUT', '/phone-calendar', { calendar_id: " + calendarId + ", calendar_name: 'Tracker test' });"
                + "if (c.status >= 400) throw new Error('connect: ' + JSON.stringify(c.data));"
                + "return { movie: m.data.id, connect: c.data };",
                120);
            JSONObject connect = r.getJSONObject("ok").getJSONObject("connect");
            assertTrue("connect said: " + connect, connect.isNull("last_error"));

            List<Object[]> got = events();
            Object[] movie = null, show = null;
            for (Object[] e : got) {
                if (((String) e[0]).contains("Calendar Test Movie")) movie = e;
                if (((String) e[0]).contains("Calendar Test Show")) show = e;
            }
            assertNotNull("no movie event in " + got.size() + " events; connect said " + connect, movie);
            assertNotNull("no show event", show);
            assertEquals(PhoneCalendar.utcDayStart(movieDay), (long) (Long) movie[1]);
            assertEquals(PhoneCalendar.utcDayStart(showDay), (long) (Long) show[1]);
            assertEquals(Color.parseColor("#a855f7") & 0xFFFFFF, ((Integer) movie[3]) & 0xFFFFFF);
            assertEquals(Color.parseColor("#facc15") & 0xFFFFFF, ((Integer) show[3]) & 0xFFFFFF);

            // Off your list → off the calendar.
            int movieId = r.getJSONObject("ok").getInt("movie");
            app(scenario,
                "const q = window.__trackerRequest;"
                + "const d = await q('DELETE', '/items/" + movieId + "');"
                + "if (d.status >= 400) throw new Error('delete: ' + JSON.stringify(d.data));"
                + "const s = await q('POST', '/phone-calendar/sync', {});"
                + "if (s.status >= 400) throw new Error('sync: ' + JSON.stringify(s.data));"
                + "return s.data;",
                120);
            for (Object[] e : events()) assertTrue("movie still there", !((String) e[0]).contains("Calendar Test Movie"));
        }
    }
}
