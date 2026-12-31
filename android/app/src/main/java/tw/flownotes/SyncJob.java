package tw.flownotes;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;

/** 背景同步：每 15 分鐘一次（系統允許的最短間隔），以及按下重新整理、勾選待辦或新增之後立即一次 */
public class SyncJob extends JobService {
    private static final int PERIODIC = 1, NOW = 2, TOGGLE = 1000;

    private static JobInfo.Builder job(Context c, int id) {
        return new JobInfo.Builder(id, new ComponentName(c, SyncJob.class)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
    }

    private static JobInfo.Builder soon(JobInfo.Builder b) {
        if (Build.VERSION.SDK_INT >= 31) b.setExpedited(true); else b.setMinimumLatency(0);
        return b;
    }

    static void schedule(Context c) {
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (jobs.getPendingJob(PERIODIC) == null) jobs.schedule(job(c, PERIODIC).setPeriodic(15 * 60 * 1000).setPersisted(true).build());
    }

    static void now(Context c) {
        if (Notes.connected(c)) c.getSystemService(JobScheduler.class).schedule(soon(job(c, NOW)).build());
    }

    static void toggle(Context c, String id, boolean done) {
        PersistableBundle extras = new PersistableBundle();
        extras.putString("id", id);
        extras.putBoolean("done", done);
        // 同一則連按時，後一次取代前一次
        c.getSystemService(JobScheduler.class).schedule(soon(job(c, TOGGLE + (id.hashCode() & 0xFFFFF))).setExtras(extras).build());
    }

    static void cancel(Context c) { c.getSystemService(JobScheduler.class).cancelAll(); }

    @Override public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            boolean retry = false;
            try {
                String id = params.getExtras().getString("id");
                if (id != null) {
                    Notes.call(this, "patch", new JSONObject().put("id", id)
                            .put("changes", new JSONObject().put("done", params.getExtras().getBoolean("done"))));
                }
                Notes.sync(this);
                NotesWidget.redraw(this);
                if (Notes.fetchThumbs(this)) NotesWidget.redraw(this);
            } catch (Notes.ApiException e) {
                Log.w("FlowNotes", "後端拒絕：" + e.getMessage());
            } catch (IOException e) {
                retry = params.getJobId() != PERIODIC;
            } catch (JSONException | RuntimeException e) {
                Log.e("FlowNotes", "同步失敗", e);
            }
            jobFinished(params, retry);
        }).start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) { return params.getJobId() != PERIODIC; }
}
