package app.bit128.tracker;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Our own native bits: the home-screen widget's data (TrackerWidget),
        // Upcoming → a phone calendar (TrackerCalendar) and BOOK DONE! while closed (TrackerNotify).
        registerPlugin(TrackerWidgetPlugin.class);
        registerPlugin(TrackerCalendarPlugin.class);
        registerPlugin(TrackerNotifyPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
