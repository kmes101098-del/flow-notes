package tw.flownotes;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;

public class NotesWidget extends AppWidgetProvider {
    private static final String REFRESH = "tw.flownotes.REFRESH";

    @Override public void onUpdate(Context c, AppWidgetManager manager, int[] ids) {
        for (int id : ids) manager.updateAppWidget(id, views(c, id));
        manager.notifyAppWidgetViewDataChanged(ids, R.id.list);
        SyncJob.schedule(c);
        SyncJob.now(c);
    }

    @Override public void onDisabled(Context c) { SyncJob.cancel(c); }

    @Override public void onReceive(Context c, Intent intent) {
        if (REFRESH.equals(intent.getAction())) { redraw(c); SyncJob.now(c); } else super.onReceive(c, intent);
    }

    private static int[] ids(Context c) { return AppWidgetManager.getInstance(c).getAppWidgetIds(new ComponentName(c, NotesWidget.class)); }

    /** 用快取重畫清單 */
    static void redraw(Context c) { AppWidgetManager.getInstance(c).notifyAppWidgetViewDataChanged(ids(c), R.id.list); }

    /** 連線或登出後整個重建 */
    static void rebuild(Context c) {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        for (int id : ids(c)) manager.updateAppWidget(id, views(c, id));
        redraw(c);
        if (ids(c).length > 0) SyncJob.schedule(c);
    }

    private static RemoteViews views(Context c, int id) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        boolean connected = Notes.connected(c);
        v.setViewVisibility(R.id.list, connected ? View.VISIBLE : View.GONE);
        v.setViewVisibility(R.id.refresh, connected ? View.VISIBLE : View.GONE);
        v.setViewVisibility(R.id.add, connected ? View.VISIBLE : View.GONE);
        v.setViewVisibility(R.id.empty, connected ? View.GONE : View.VISIBLE);
        int fixed = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        v.setOnClickPendingIntent(R.id.empty, PendingIntent.getActivity(c, 0, new Intent(c, ConnectActivity.class), fixed));
        v.setOnClickPendingIntent(R.id.add, PendingIntent.getActivity(c, 0, new Intent(c, ComposeActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), fixed));
        v.setOnClickPendingIntent(R.id.refresh, PendingIntent.getBroadcast(c, 0, new Intent(c, NotesWidget.class).setAction(REFRESH), fixed));
        // 清單的點擊範本要能被每一列補上內容，所以必須是 MUTABLE；目標是自己的 Activity
        v.setPendingIntentTemplate(R.id.list, PendingIntent.getActivity(c, 0, new Intent(c, OpenActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | (android.os.Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0)));
        v.setRemoteAdapter(R.id.list, new Intent(c, ListService.class).setData(Uri.parse("widget:" + id)));
        return v;
    }
}
