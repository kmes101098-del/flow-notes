package tw.flownotes;

import android.app.Activity;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.os.Bundle;
import android.util.Log;
import android.widget.FrameLayout;

/** 測試用的主畫面：連到模擬後端，再把真正的小工具放上來 */
public class PreviewActivity extends Activity {
    private AppWidgetHost host;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF8A8F98);
        root.setPadding(60, 160, 60, 300);
        setContentView(root);
        host = new AppWidgetHost(this, 1);
        host.deleteHost();
        host.startListening();
        new Thread(() -> {
            try { Notes.connect(getApplicationContext(), getIntent().getStringExtra("link")); } catch (Exception e) { Log.e("FlowNotesTest", "CONNECT FAILED", e); return; }
            runOnUiThread(() -> {
                AppWidgetManager manager = AppWidgetManager.getInstance(this);
                int id = host.allocateAppWidgetId();
                ComponentName provider = new ComponentName(this, NotesWidget.class);
                if (!manager.bindAppWidgetIdIfAllowed(id, provider)) { Log.e("FlowNotesTest", "BIND FAILED"); return; }
                AppWidgetHostView view = host.createView(getApplicationContext(), id, manager.getAppWidgetInfo(id));
                view.setAppWidget(id, manager.getAppWidgetInfo(id));
                root.addView(view, new FrameLayout.LayoutParams(-1, -1));
                Log.i("FlowNotesTest", "WIDGET READY");
            });
        }).start();
    }

    @Override protected void onDestroy() { host.stopListening(); super.onDestroy(); }
}
