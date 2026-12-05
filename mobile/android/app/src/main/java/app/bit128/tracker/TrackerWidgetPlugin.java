package app.bit128.tracker;

import android.content.Context;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The web side (mobile/src/widget.js) hands over the "CONTINUE" snapshot as JSON:
 * { "updated_at": "...", "items": [{ "id": 1, "title": "...", "pct": 42, "kind": "show", "sub": "TV · S2 E3" }] }.
 * It's kept in SharedPreferences for ContinueWidgetProvider, which then redraws.
 */
@CapacitorPlugin(name = "TrackerWidget")
public class TrackerWidgetPlugin extends Plugin {

    @PluginMethod
    public void update(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("json is required");
            return;
        }
        Context context = getContext();
        context
            .getSharedPreferences(ContinueWidgetProvider.PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(ContinueWidgetProvider.KEY_SNAPSHOT, json)
            .apply();
        ContinueWidgetProvider.updateAll(context);
        call.resolve();
    }
}
