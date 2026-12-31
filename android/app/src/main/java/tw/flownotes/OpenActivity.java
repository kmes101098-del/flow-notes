package tw.flownotes;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

/** 小工具清單的點擊：勾選待辦，或開啟完整版 */
public class OpenActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        String id = getIntent().getStringExtra("toggle");
        if (id != null) {
            boolean done = getIntent().getBooleanExtra("done", false);
            Notes.setDoneLocally(this, id, done);
            NotesWidget.redraw(this);
            SyncJob.toggle(this, id, done);
        } else {
            openApp(this);
        }
        finish();
    }

    static void openApp(Activity a) {
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(Notes.APP_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
        catch (ActivityNotFoundException e) { Toast.makeText(a, "找不到瀏覽器", Toast.LENGTH_SHORT).show(); }
    }
}
