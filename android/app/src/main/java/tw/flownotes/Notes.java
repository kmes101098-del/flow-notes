package tw.flownotes;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Shader;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 連線設定、後端呼叫與快取。資料只放在 App 的私人空間，也不參與備份。 */
final class Notes {
    static final String APP_URL = "https://kmes101098-del.github.io/flow-notes/";
    static final Pattern TODO = Pattern.compile("^(?:待辦|todo|\\[ ?\\])[\\s:：]+", Pattern.CASE_INSENSITIVE);
    static final int SHOWN = 60;
    private static final Object LOCK = new Object();

    /** 後端回覆的錯誤，或可以直接給使用者看的訊息 */
    static final class ApiException extends IOException {
        ApiException(String message) { super(message); }
    }

    private Notes() { }

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("connection", Context.MODE_PRIVATE); }
    static boolean connected(Context c) { return prefs(c).contains("key"); }
    static String newId() { return UUID.randomUUID().toString().replace("-", ""); }
    static boolean isTodo(JSONObject n) { return TODO.matcher(n.optString("text")).find(); }

    static String explain(Exception e) {
        return e instanceof ApiException ? e.getMessage() : e instanceof IOException ? "連不上網路，請稍後再試" : "發生錯誤：" + e.getMessage();
    }

    /** 解析「一鍵連線」連結並確認可用；只接受 Apps Script 網址，避免把筆記送到別處 */
    static void connect(Context c, String link) throws IOException, JSONException {
        Matcher m = Pattern.compile("#connect=([\\w-]+)").matcher(link);
        if (!m.find()) throw new ApiException("請貼上整段連線連結（含 #connect=）");
        String url, key;
        try {
            JSONObject data = new JSONObject(new String(Base64.decode(m.group(1), Base64.URL_SAFE), StandardCharsets.UTF_8));
            url = data.getString("url");
            key = data.getString("key");
        } catch (IllegalArgumentException | JSONException e) {
            throw new ApiException("連線連結不正確，請重新複製");
        }
        boolean test = BuildConfig.DEBUG && url.startsWith("http://10.0.2.2:");
        if (!test && !url.matches("https://script\\.google\\.com/macros/s/[\\w-]+/exec")) throw new ApiException("連線連結不正確，請重新複製");
        call(url, key, "list", new JSONObject().put("since", "9999"));
        prefs(c).edit().putString("url", url).putString("key", key).apply();
    }

    static void logout(Context c) {
        synchronized (LOCK) {
            prefs(c).edit().clear().commit();
            File[] files = c.getFilesDir().listFiles();
            if (files != null) for (File f : files) f.delete();
        }
    }

    static Object call(Context c, String action, JSONObject body) throws IOException, JSONException {
        SharedPreferences p = prefs(c);
        if (!p.contains("key")) throw new ApiException("尚未連線");
        return call(p.getString("url", ""), p.getString("key", ""), action, body);
    }

    private static Object call(String url, String key, String action, JSONObject body) throws IOException, JSONException {
        body.put("key", key).put("action", action);
        HttpURLConnection http = (HttpURLConnection) new URL(url).openConnection();
        try {
            http.setRequestMethod("POST");
            http.setDoOutput(true);
            http.setConnectTimeout(20000);
            http.setReadTimeout(60000);
            http.setRequestProperty("Content-Type", "text/plain;charset=utf-8");
            try (OutputStream out = http.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
            if (http.getResponseCode() != 200) throw new ApiException("後端回應 " + http.getResponseCode());
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = http.getInputStream()) {
                byte[] buffer = new byte[16384];
                for (int n; (n = in.read(buffer)) > 0; ) bytes.write(buffer, 0, n);
            }
            JSONObject result;
            try { result = new JSONObject(bytes.toString("UTF-8")); } catch (JSONException e) { throw new ApiException("後端沒有正確回應"); }
            if (!result.getBoolean("ok")) throw new ApiException(result.optString("error"));
            return result.get("data");
        } finally {
            http.disconnect();
        }
    }

    /* ---------- 快取 ---------- */

    private static JSONObject cache(Context c) {
        File file = new File(c.getFilesDir(), "notes.json");
        try {
            if (file.exists()) return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
        } catch (IOException | JSONException e) {
            file.delete(); // 快取壞了就重新下載
        }
        return new JSONObject();
    }

    private static void write(Context c, String name, byte[] data) throws IOException {
        File temp = new File(c.getFilesDir(), name + ".tmp");
        try (FileOutputStream out = new FileOutputStream(temp)) { out.write(data); }
        if (!temp.renameTo(new File(c.getFilesDir(), name))) throw new IOException("無法寫入快取");
    }

    /** 最近的筆記，新的在前 */
    static List<JSONObject> recent(Context c) {
        List<JSONObject> list = new ArrayList<>();
        synchronized (LOCK) {
            JSONArray notes = cache(c).optJSONArray("notes");
            if (notes != null) for (int i = 0; i < notes.length(); i++) list.add(notes.optJSONObject(i));
        }
        list.sort((a, b) -> b.optString("createdAt").compareTo(a.optString("createdAt")));
        return list.size() > SHOWN ? list.subList(0, SHOWN) : list;
    }

    static void sync(Context c) throws IOException, JSONException {
        String cursor;
        synchronized (LOCK) { cursor = cache(c).optString("cursor"); }
        JSONObject data = (JSONObject) call(c, "list", new JSONObject().put("since", cursor));
        synchronized (LOCK) {
            if (!connected(c)) return; // 同步途中登出
            JSONArray incoming = data.getJSONArray("notes"), old = cache(c).optJSONArray("notes"), merged = new JSONArray();
            Set<String> changed = new HashSet<>();
            for (int i = 0; i < incoming.length(); i++) {
                JSONObject n = incoming.getJSONObject(i);
                changed.add(n.getString("id"));
                if (!n.getBoolean("deleted")) merged.put(n);
            }
            if (old != null) for (int i = 0; i < old.length(); i++) {
                if (!changed.contains(old.getJSONObject(i).getString("id"))) merged.put(old.getJSONObject(i));
            }
            write(c, "notes.json", new JSONObject().put("cursor", data.getString("cursor")).put("notes", merged).toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    /** 先改畫面上的勾選，再由 SyncJob 送到後端 */
    static void setDoneLocally(Context c, String id, boolean done) {
        synchronized (LOCK) {
            JSONObject cache = cache(c);
            JSONArray notes = cache.optJSONArray("notes");
            if (notes == null) return;
            try {
                for (int i = 0; i < notes.length(); i++) if (id.equals(notes.getJSONObject(i).getString("id"))) notes.getJSONObject(i).put("done", done);
                write(c, "notes.json", cache.toString().getBytes(StandardCharsets.UTF_8));
            } catch (IOException | JSONException ignored) { /* 之後同步會更正 */ }
        }
    }

    /* ---------- 縮圖 ---------- */

    private static File thumbFile(Context c, String id, String key) { return new File(c.getFilesDir(), "t_" + id + "_" + key + ".png"); }

    static Bitmap thumb(Context c, String id, String key) {
        File file = thumbFile(c, id, key);
        return file.exists() ? BitmapFactory.decodeFile(file.getPath()) : null;
    }

    /** 下載還沒有的縮圖，並清掉已經不顯示的；回傳是否有新的 */
    static boolean fetchThumbs(Context c) throws JSONException {
        Set<String> keep = new HashSet<>();
        boolean added = false;
        for (JSONObject n : recent(c)) {
            JSONArray images = n.getJSONArray("images");
            for (int i = 0; i < Math.min(3, images.length()); i++) {
                String id = n.getString("id"), key = images.getJSONObject(i).getString("key");
                File file = thumbFile(c, id, key);
                keep.add(file.getName());
                if (file.exists()) continue;
                try {
                    JSONObject data = (JSONObject) call(c, "image", new JSONObject().put("id", id).put("imageKey", key));
                    byte[] bytes = Base64.decode(data.getString("data"), Base64.DEFAULT);
                    BitmapFactory.Options o = new BitmapFactory.Options();
                    o.inJustDecodeBounds = true;
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.length, o);
                    o.inSampleSize = Math.max(1, Integer.highestOneBit(Math.max(1, Math.min(o.outWidth, o.outHeight) / 180)));
                    o.inJustDecodeBounds = false;
                    Bitmap full = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, o);
                    if (full == null) continue;
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    rounded(full).compress(Bitmap.CompressFormat.PNG, 100, out);
                    if (!connected(c)) return false;
                    write(c, file.getName(), out.toByteArray());
                    added = true;
                } catch (IOException e) { /* 下次同步再試 */ }
            }
        }
        File[] files = c.getFilesDir().listFiles((dir, name) -> name.startsWith("t_") && !keep.contains(name));
        if (files != null) for (File f : files) f.delete();
        return added;
    }

    private static Bitmap rounded(Bitmap source) {
        int size = 180;
        float scale = (float) size / Math.min(source.getWidth(), source.getHeight());
        Matrix matrix = new Matrix();
        matrix.setScale(scale, scale);
        matrix.postTranslate((size - source.getWidth() * scale) / 2, (size - source.getHeight() * scale) / 2);
        BitmapShader shader = new BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
        shader.setLocalMatrix(matrix);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        paint.setShader(shader);
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        new Canvas(out).drawRoundRect(0, 0, size, size, 22, 22, paint);
        return out;
    }
}
