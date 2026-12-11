package app.bit128.tracker;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Our own native bits: the home-screen widget's data (TrackerWidget) and
        // Upcoming → a phone calendar (TrackerCalendar).
        registerPlugin(TrackerWidgetPlugin.class);
        registerPlugin(TrackerCalendarPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
