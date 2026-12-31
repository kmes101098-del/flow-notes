package tw.flownotes;

import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.os.Bundle;
import android.view.View;
import android.widget.EditText;
import android.widget.TextView;

public class ConnectActivity extends Activity {
    private TextView message;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.connect);
        message = findViewById(R.id.message);
        EditText link = findViewById(R.id.link);
        View connect = findViewById(R.id.connect);
        connect.setOnClickListener(v -> {
            connect.setEnabled(false);
            message.setText("連線中…");
            new Thread(() -> {
                String error = null;
                try { Notes.connect(getApplicationContext(), link.getText().toString()); } catch (Exception e) { error = Notes.explain(e); }
                String result = error;
                runOnUiThread(() -> {
                    connect.setEnabled(true);
                    if (result != null) { message.setText(result); return; }
                    link.setText("");
                    NotesWidget.rebuild(this);
                    SyncJob.now(this);
                    show();
                });
            }).start();
        });
        findViewById(R.id.pin).setOnClickListener(v -> {
            AppWidgetManager manager = AppWidgetManager.getInstance(this);
            if (!manager.isRequestPinAppWidgetSupported() || !manager.requestPinAppWidget(new ComponentName(this, NotesWidget.class), null, null)) {
                message.setText("請長按主畫面 → 小工具 → 流水筆記，再拖到主畫面。");
            }
        });
        findViewById(R.id.open).setOnClickListener(v -> OpenActivity.openApp(this));
        findViewById(R.id.logout).setOnClickListener(v -> new AlertDialog.Builder(this)
                .setMessage("登出並清除這支手機上的快取？雲端的筆記不受影響。")
                .setNegativeButton("取消", null)
                .setPositiveButton("登出", (d, w) -> {
                    SyncJob.cancel(this);
                    Notes.logout(this);
                    NotesWidget.rebuild(this);
                    show();
                }).show());
        show();
    }

    private void show() {
        boolean ready = Notes.connected(this);
        findViewById(R.id.form).setVisibility(ready ? View.GONE : View.VISIBLE);
        findViewById(R.id.ready).setVisibility(ready ? View.VISIBLE : View.GONE);
        message.setText(ready ? "已連線。把小工具放到主畫面，就能直接看到筆記，按＋新增。\n\n在其他 App 按「分享」，也能把文字或圖片記到這裡。"
                : "在 LINE 傳「筆記 登入」，把回覆的整段連結複製後貼到這裡。");
    }
}
