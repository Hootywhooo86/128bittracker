package app.bit128.tracker;

import android.Manifest;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Upcoming episodes and releases → a calendar on the phone (mobile/src/phone-calendar.js).
 * The work is in PhoneCalendar; this is the bridge.
 *
 *   calendars()            the calendars you can write to (asks for calendar access first)
 *   sync({ calendarId, events: [{ uid, title, date, description, color }] })
 *   clear()                removes every coming event Tracker added
 *   status()               { allowed }
 */
@CapacitorPlugin(
    name = "TrackerCalendar",
    permissions = { @Permission(alias = "calendar", strings = { Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR }) }
)
public class TrackerCalendarPlugin extends Plugin {

    private boolean allowed() {
        return getPermissionState("calendar") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", allowed());
        call.resolve(ret);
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
        try {
            JSArray list = new JSArray(new PhoneCalendar(getContext()).calendars().toString());
            JSObject ret = new JSObject();
            ret.put("calendars", list);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void sync(PluginCall call) {
        if (!allowed()) {
            call.reject("Calendar access was not allowed", "denied");
            return;
        }
        // getLong() only accepts a Long, and a small id arrives from JSON as an Integer: read it as a number.
        long calendarId = call.getData().optLong("calendarId", -1);
        JSONArray events = call.getData().optJSONArray("events");
        if (calendarId <= 0 || events == null) {
            call.reject("calendarId and events are required");
            return;
        }
        try {
            JSONObject r = new PhoneCalendar(getContext()).sync(calendarId, events);
            call.resolve(JSObject.fromJSONObject(r));
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        try {
            if (allowed()) new PhoneCalendar(getContext()).clear();
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }
}
