package tw.flownotes;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;

/** 快速輸入視窗：小工具的＋，以及其他 App 分享過來的文字與圖片 */
public class ComposeActivity extends Activity {
    private static final int PICK = 1, MAX_IMAGES = 10, EDGE = 2000;
    private final String id = Notes.newId(); // 重送時用同一個 ID，後端不會重複新增
    private final List<byte[]> images = new ArrayList<>();
    private EditText text;
    private TextView message;
    private View send;
    private int reading;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (!Notes.connected(this)) {
            Toast.makeText(this, "請先連線", Toast.LENGTH_SHORT).show();
            startActivity(new Intent(this, ConnectActivity.class));
            finish();
            return;
        }
        setContentView(R.layout.compose);
        setFinishOnTouchOutside(false); // 避免誤觸外面，打到一半的字不見
        text = findViewById(R.id.text);
        message = findViewById(R.id.message);
        send = findViewById(R.id.send);
        text.requestFocus();
        findViewById(R.id.cancel).setOnClickListener(v -> finish());
        findViewById(R.id.pick).setOnClickListener(v -> startActivityForResult(
                new Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK));
        findViewById(R.id.todo).setOnClickListener(v -> {
            String s = text.getText().toString();
            text.setText(Notes.TODO.matcher(s).find() ? Notes.TODO.matcher(s).replaceFirst("") : "待辦 " + s);
            text.setSelection(text.length());
        });
        send.setOnClickListener(v -> send());

        Intent intent = getIntent();
        if (state != null) return;
        String shared = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (shared != null) { text.setText(shared); text.setSelection(text.length()); }
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) add(uri);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            List<Uri> uris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (uris != null) for (Uri uri : uris) add(uri);
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK || result != RESULT_OK || data == null) return;
        ClipData clip = data.getClipData();
        if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) add(clip.getItemAt(i).getUri());
        else if (data.getData() != null) add(data.getData());
    }

    private void say(String s) {
        message.setText(s);
        message.setVisibility(s == null ? View.GONE : View.VISIBLE);
    }

    private void add(Uri uri) {
        // 只讀其他 App 提供的內容，不接受指向本 App 私人檔案的路徑
        if (!"content".equals(uri.getScheme())) { say("無法讀取這張圖片"); return; }
        if (images.size() + reading >= MAX_IMAGES) { say("一則最多 " + MAX_IMAGES + " 張圖片"); return; }
        reading++;
        send.setEnabled(false);
        new Thread(() -> {
            byte[] bytes = null;
            Bitmap small = null;
            try {
                Bitmap bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(), uri), (decoder, info, source) -> {
                    decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    int w = info.getSize().getWidth(), h = info.getSize().getHeight(), max = Math.max(w, h);
                    if (max > EDGE) decoder.setTargetSize(Math.max(1, w * EDGE / max), Math.max(1, h * EDGE / max));
                });
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out);
                bytes = out.toByteArray();
                small = Bitmap.createScaledBitmap(bitmap, 200, Math.max(1, 200 * bitmap.getHeight() / bitmap.getWidth()), true);
            } catch (IOException | RuntimeException e) { /* 下面會告知使用者 */ }
            byte[] data = bytes;
            Bitmap preview = small;
            runOnUiThread(() -> {
                reading--;
                send.setEnabled(reading == 0);
                if (data == null) { say("無法讀取這張圖片"); return; }
                images.add(data);
                LinearLayout photos = findViewById(R.id.photos);
                float d = getResources().getDisplayMetrics().density;
                ImageView view = new ImageView(this);
                view.setImageBitmap(preview);
                view.setScaleType(ImageView.ScaleType.CENTER_CROP);
                view.setContentDescription("移除圖片");
                LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(Math.round(72 * d), Math.round(72 * d));
                p.setMargins(0, Math.round(10 * d), Math.round(8 * d), 0);
                view.setOnClickListener(v -> { images.remove(data); photos.removeView(view); });
                photos.addView(view, p);
            });
        }).start();
    }

    private void send() {
        String value = text.getText().toString().trim();
        if (value.isEmpty() && images.isEmpty()) return;
        List<byte[]> pictures = new ArrayList<>(images);
        send.setEnabled(false);
        say("儲存中…");
        new Thread(() -> {
            String error = null;
            try {
                JSONArray list = new JSONArray();
                for (int i = 0; i < pictures.size(); i++) {
                    list.put(new JSONObject().put("key", id + "-" + i).put("mime", "image/jpeg").put("data", Base64.encodeToString(pictures.get(i), Base64.NO_WRAP)));
                }
                Notes.call(getApplicationContext(), "add", new JSONObject().put("id", id).put("text", value)
                        .put("createdAt", Instant.now().truncatedTo(ChronoUnit.MILLIS).toString()).put("images", list));
            } catch (Exception e) { error = Notes.explain(e); }
            String result = error;
            runOnUiThread(() -> {
                if (result == null) {
                    SyncJob.now(this);
                    Toast.makeText(this, "已記下", Toast.LENGTH_SHORT).show();
                    finish();
                } else {
                    send.setEnabled(true);
                    say("沒有存到，內容還在這裡。" + result);
                }
            });
        }).start();
    }
}
