package app.bit128.tracker;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Home-screen widget: "CONTINUE", the top 3 things you're into with their
 * progress. Data comes from the app (TrackerWidgetPlugin) as a JSON snapshot in
 * SharedPreferences; tapping a row opens that item (app.bit128.tracker://item/<id>),
 * tapping the header opens the app.
 */
public class ContinueWidgetProvider extends AppWidgetProvider {

    static final String PREFS = "tracker_widget";
    static final String KEY_SNAPSHOT = "continue_snapshot";

    private static final int[] ROWS = { R.id.widget_row_1, R.id.widget_row_2, R.id.widget_row_3 };
    private static final int[] TITLES = { R.id.widget_title_1, R.id.widget_title_2, R.id.widget_title_3 };
    private static final int[] SUBS = { R.id.widget_sub_1, R.id.widget_sub_2, R.id.widget_sub_3 };
    private static final int[] PCTS = { R.id.widget_pct_1, R.id.widget_pct_2, R.id.widget_pct_3 };
    private static final int[] BARS = { R.id.widget_bar_1, R.id.widget_bar_2, R.id.widget_bar_3 };

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            manager.updateAppWidget(id, build(context));
        }
    }

    /** Redraw every placed widget (after the app wrote a new snapshot). */
    static void updateAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, ContinueWidgetProvider.class));
        if (ids == null || ids.length == 0) return;
        RemoteViews views = build(context);
        for (int id : ids) {
            manager.updateAppWidget(id, views);
        }
    }

    private static RemoteViews build(Context context) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_continue);
        views.setOnClickPendingIntent(R.id.widget_header, open(context, "app.bit128.tracker://home", 0));

        JSONArray items = new JSONArray();
        try {
            String json = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_SNAPSHOT, null);
            if (json != null) {
                JSONArray parsed = new JSONObject(json).optJSONArray("items");
                if (parsed != null) items = parsed;
            }
        } catch (Exception e) {
            // A bad snapshot draws as empty; the next one from the app fixes it.
        }

        int shown = 0;
        for (int i = 0; i < ROWS.length; i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null || item.optString("title", "").isEmpty()) {
                views.setViewVisibility(ROWS[i], View.GONE);
                continue;
            }
            shown++;
            views.setViewVisibility(ROWS[i], View.VISIBLE);
            views.setTextViewText(TITLES[i], item.optString("title"));
            views.setTextViewText(SUBS[i], item.optString("sub", ""));
            if (item.isNull("pct")) {
                views.setTextViewText(PCTS[i], "");
                views.setViewVisibility(BARS[i], View.INVISIBLE);
            } else {
                int pct = Math.max(0, Math.min(100, item.optInt("pct", 0)));
                views.setTextViewText(PCTS[i], pct + "%");
                views.setViewVisibility(BARS[i], View.VISIBLE);
                views.setProgressBar(BARS[i], 100, pct, false);
            }
            long id = item.optLong("id", 0);
            views.setOnClickPendingIntent(ROWS[i], open(context, id > 0 ? "app.bit128.tracker://item/" + id : "app.bit128.tracker://home", i + 1));
        }
        views.setViewVisibility(R.id.widget_empty, shown == 0 ? View.VISIBLE : View.GONE);
        views.setOnClickPendingIntent(R.id.widget_empty, open(context, "app.bit128.tracker://home", 0));
        return views;
    }

    private static PendingIntent open(Context context, String url, int requestCode) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url), context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
