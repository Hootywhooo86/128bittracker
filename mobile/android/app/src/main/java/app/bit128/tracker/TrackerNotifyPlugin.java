package app.bit128.tracker;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;

/** mobile/src/notify.js ⇄ the background check (FinishedCheck). */
@CapacitorPlugin(name = "TrackerNotify")
public class TrackerNotifyPlugin extends Plugin {

    /** { url, anon, key, since, known: ["cd|Dune"] } → { renew }: this key no longer works. */
    @PluginMethod
    public void update(PluginCall call) {
        String url = call.getString("url");
        String anon = call.getString("anon");
        String key = call.getString("key");
        if (url == null || anon == null || key == null) {
            call.reject("url, anon and key are required");
            return;
        }
        JSONArray known = call.getArray("known", new JSArray());
        boolean renew = FinishedCheck.configure(getContext().getApplicationContext(), url, anon, key, call.getString("since"), known);
        call.resolve(new JSObject().put("renew", renew));
    }

    @PluginMethod
    public void disable(PluginCall call) {
        FinishedCheck.stop(getContext().getApplicationContext());
        call.resolve();
    }

    /** { keys } → { keys }: the ones nobody was told about yet, now marked as told. */
    @PluginMethod
    public void claim(PluginCall call) {
        JSONArray in = call.getArray("keys", new JSArray());
        List<String> keys = new ArrayList<>();
        for (int i = 0; i < in.length(); i++) keys.add(in.optString(i));
        call.resolve(new JSObject().put("keys", new JSArray(FinishedCheck.claim(getContext(), keys))));
    }
}
