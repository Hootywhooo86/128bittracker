package app.bit128.tracker;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.service.notification.StatusBarNotification;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.rule.GrantPermissionRule;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkInfo;
import androidx.work.WorkManager;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

/** "BOOK DONE!" with no app on screen: the job, a stand-in account server, and Android's notifications. */
@RunWith(AndroidJUnit4.class)
public class FinishedCheckTest {

    @Rule
    public GrantPermissionRule permissions = GrantPermissionRule.grant(Manifest.permission.POST_NOTIFICATIONS);

    private Context context;
    private NotificationManager nm;
    private ServerSocket server;
    private volatile int status = 200;
    private volatile String reply = "";
    private volatile String asked = "";

    @Before
    public void start() throws Exception {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        nm = context.getSystemService(NotificationManager.class);
        nm.cancelAll();
        FinishedCheck.stop(context);
        context.getSharedPreferences(FinishedCheck.PREFS, Context.MODE_PRIVATE).edit().clear().commit();
        server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        Thread t = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket s = server.accept()) {
                    InputStream in = s.getInputStream();
                    StringBuilder req = new StringBuilder();
                    int length = -1, body = -1;
                    byte[] buf = new byte[4096];
                    while (body < 0 || req.length() < body + length) {
                        int n = in.read(buf);
                        if (n < 0) break;
                        req.append(new String(buf, 0, n, StandardCharsets.ISO_8859_1));
                        int end = req.indexOf("\r\n\r\n");
                        if (body < 0 && end >= 0) {
                            body = end + 4;
                            for (String h : req.substring(0, end).split("\r\n")) {
                                if (h.toLowerCase().startsWith("content-length:")) length = Integer.parseInt(h.substring(15).trim());
                            }
                        }
                    }
                    asked = req.toString();
                    byte[] out = reply.getBytes(StandardCharsets.UTF_8);
                    s.getOutputStream().write(("HTTP/1.1 " + status + " X\r\nContent-Type: application/json\r\nContent-Length: " + out.length
                        + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                    s.getOutputStream().write(out);
                    s.getOutputStream().flush();
                } catch (Exception e) {
                    // closed
                }
            }
        });
        t.setDaemon(true);
        t.start();
    }

    @After
    public void stop() throws Exception {
        server.close();
        FinishedCheck.stop(context);
        nm.cancelAll();
    }

    private boolean configure(String key, String since, String... known) {
        return FinishedCheck.configure(context, "http://127.0.0.1:" + server.getLocalPort(), "anon", key, since, new JSONArray(java.util.Arrays.asList(known)));
    }

    /** What's in the notification shade, "title / text". Posting takes a moment. */
    private List<String> shown(int expected) throws Exception {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < 20; i++) {
            out.clear();
            for (StatusBarNotification n : nm.getActiveNotifications()) {
                if (!FinishedCheck.CHANNEL.equals(n.getNotification().getChannelId())) continue;
                // Android's own header over several notifications; the app never makes one.
                if ((n.getNotification().flags & Notification.FLAG_GROUP_SUMMARY) != 0) continue;
                out.add(n.getNotification().extras.getString(Notification.EXTRA_TITLE) + " / " + n.getNotification().extras.getCharSequence(Notification.EXTRA_TEXT));
            }
            if (out.size() == expected && i > 2) break;
            Thread.sleep(200);
        }
        Collections.sort(out);
        return out;
    }

    @Test
    public void theJobTellsYouOnceWhatYouFinished() throws Exception {
        assertFalse(configure("k1", "2026-12-28T10:00:00+00:00", "vhs|Seen In The App"));
        List<WorkInfo> planned = WorkManager.getInstance(context).getWorkInfosForUniqueWork(FinishedCheck.WORK).get();
        assertEquals(1, planned.size());
        assertFalse(planned.get(0).getState().isFinished());

        reply = "{\"at\":\"2026-12-28T10:15:00+00:00\",\"items\":[{\"kind\":\"cd\",\"title\":\"Dune\"},"
            + "{\"kind\":\"tv\",\"title\":\"Night Shift · Season 1\"},{\"kind\":\"vhs\",\"title\":\"Seen In The App\"}]}";
        // Through Android's own job runner, as it happens with Tracker closed.
        OneTimeWorkRequest job = OneTimeWorkRequest.from(FinishedWorker.class);
        WorkManager wm = WorkManager.getInstance(context);
        wm.enqueue(job).getResult().get();
        long until = System.currentTimeMillis() + 60_000;
        while (!wm.getWorkInfoById(job.getId()).get().getState().isFinished() && System.currentTimeMillis() < until) Thread.sleep(250);
        assertEquals(WorkInfo.State.SUCCEEDED, wm.getWorkInfoById(job.getId()).get().getState());

        List<String> got = shown(2);
        assertEquals(got.toString(), 2, got.size());
        assertEquals("🏆 BOOK DONE! / Dune — Golden CD earned", got.get(0));
        assertEquals("🏆 SEASON CLEAR! / Night Shift · Season 1 — Golden TV earned", got.get(1));
        assertTrue(asked, asked.contains("POST /rest/v1/rpc/tracker_finished"));

        // The server says it again (its answers overlap): nothing new, and it asked from the new time.
        nm.cancelAll();
        FinishedCheck.run(context);
        assertEquals(0, shown(0).size());
        assertTrue(asked, asked.contains("10:15:00"));

        // The app opens and syncs the same book: it was told already.
        assertEquals(Collections.singletonList("cd|Other"), FinishedCheck.claim(context, java.util.Arrays.asList("cd|Dune", "cd|Other")));
    }

    @Test
    public void aRefusedKeyStopsAskingUntilTheAppGetsANewOne() throws Exception {
        configure("k1", "2026-12-28T10:00:00+00:00");
        status = 400;
        reply = "{\"message\":\"Unknown key\"}";
        FinishedCheck.run(context);
        asked = "";
        FinishedCheck.run(context);
        assertEquals("", asked);
        assertTrue(configure("k1", "2026-12-28T10:00:00+00:00"));
        assertFalse(configure("k2", "2026-12-28T10:00:00+00:00"));
    }
}
