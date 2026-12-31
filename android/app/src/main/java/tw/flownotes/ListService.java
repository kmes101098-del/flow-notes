package tw.flownotes;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Paint;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;

/** 小工具的清單：日期標題、筆記，新的在上面 */
public class ListService extends RemoteViewsService {
    @Override public RemoteViewsFactory onGetViewFactory(Intent intent) { return new Factory(getApplicationContext()); }

    private static final class Factory implements RemoteViewsFactory {
        private static final String[] WEEK = { "週一", "週二", "週三", "週四", "週五", "週六", "週日" };
        private static final int[] PHOTOS = { R.id.p0, R.id.p1, R.id.p2 };
        private final Context c;
        private List<Object> rows = new ArrayList<>(); // LocalDate、JSONObject，或 "" 代表今天沒有筆記

        Factory(Context c) { this.c = c; }

        private static ZonedDateTime time(JSONObject n) { return Instant.parse(n.optString("createdAt")).atZone(ZoneId.systemDefault()); }

        @Override public void onDataSetChanged() {
            List<Object> next = new ArrayList<>();
            LocalDate today = LocalDate.now(), day = today;
            next.add(today);
            List<JSONObject> notes = Notes.recent(c);
            if (notes.isEmpty() || !time(notes.get(0)).toLocalDate().equals(today)) next.add("");
            for (JSONObject n : notes) {
                LocalDate d = time(n).toLocalDate();
                if (!d.equals(day)) next.add(day = d);
                next.add(n);
            }
            rows = next;
        }

        private static String label(LocalDate d) {
            LocalDate today = LocalDate.now();
            String date = (d.getYear() == today.getYear() ? "" : d.getYear() + "年 ") + d.getMonthValue() + "月 " + d.getDayOfMonth() + "日, " + WEEK[d.getDayOfWeek().getValue() - 1];
            return d.equals(today) ? "今天, " + date : d.equals(today.minusDays(1)) ? "昨天, " + date : date;
        }

        @Override public RemoteViews getViewAt(int position) {
            List<Object> now = rows;
            if (position >= now.size()) return null;
            Object row = now.get(position);
            if (row instanceof LocalDate) {
                RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.row_day);
                v.setTextViewText(R.id.day, label((LocalDate) row));
                // 第一列的右邊要留給重新整理和＋
                v.setViewPadding(R.id.day, 0, 0, position == 0 ? Math.round(84 * c.getResources().getDisplayMetrics().density) : 0, 0);
                return v;
            }
            if (row instanceof String) return new RemoteViews(c.getPackageName(), R.layout.row_none);
            return note((JSONObject) row);
        }

        private RemoteViews note(JSONObject n) {
            RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.row_note);
            boolean todo = Notes.isTodo(n), done = todo && n.optBoolean("done");
            String text = n.optString("text"), id = n.optString("id");
            v.setInt(R.id.bar, "setColorFilter", todo ? 0xFFF0B040 : "line".equals(n.optString("source")) ? 0xFF4CAF62 : 0xFF4FA3E8);
            v.setTextViewText(R.id.time, time(n).format(DateTimeFormatter.ofPattern("HH:mm")));
            v.setViewVisibility(R.id.text, text.isEmpty() ? View.GONE : View.VISIBLE);
            v.setTextViewText(R.id.text, todo ? Notes.TODO.matcher(text).replaceFirst("") : text);
            v.setTextColor(R.id.text, c.getColor(done ? R.color.soft : R.color.ink));
            v.setInt(R.id.text, "setPaintFlags", Paint.ANTI_ALIAS_FLAG | (done ? Paint.STRIKE_THRU_TEXT_FLAG : 0));
            v.setViewVisibility(R.id.check, todo ? View.VISIBLE : View.GONE);
            v.setTextViewText(R.id.check, done ? "☑" : "☐");
            v.setContentDescription(R.id.check, done ? "取消完成" : "標示完成");
            v.setOnClickFillInIntent(R.id.check, new Intent().putExtra("toggle", id).putExtra("done", !done));
            v.setOnClickFillInIntent(R.id.row, new Intent());

            JSONArray images = n.optJSONArray("images");
            int count = images == null ? 0 : images.length();
            v.setViewVisibility(R.id.photos, count > 0 ? View.VISIBLE : View.GONE);
            int shown = 0;
            for (int i = 0; i < PHOTOS.length; i++) {
                Bitmap b = i < count ? Notes.thumb(c, id, images.optJSONObject(i).optString("key")) : null;
                v.setViewVisibility(PHOTOS[i], b == null ? View.GONE : View.VISIBLE);
                if (b != null) { v.setImageViewBitmap(PHOTOS[i], b); shown++; }
            }
            v.setTextViewText(R.id.more, count > shown ? (shown == 0 ? "圖片 " + count + " 張" : "＋" + (count - shown)) : "");
            return v;
        }

        @Override public void onCreate() { }
        @Override public void onDestroy() { }
        @Override public int getCount() { return rows.size(); }
        @Override public RemoteViews getLoadingView() { return null; }
        @Override public int getViewTypeCount() { return 3; }
        @Override public long getItemId(int position) { return position; }
        @Override public boolean hasStableIds() { return false; }
    }
}
