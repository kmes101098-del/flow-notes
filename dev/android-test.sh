#!/bin/bash
# 在模擬器裡實測 Android 小工具：連線、顯示、勾選待辦、從＋新增
set -ex
mkdir -p shots
node dev/server.js > server.log 2>&1 & SERVER=$!
sleep 2
node dev/seed.js link.txt
LINK=$(node -e '
const l=require("fs").readFileSync("link.txt","utf8"),d=JSON.parse(Buffer.from(l.split("connect=")[1],"base64url"));
d.url=d.url.replace("localhost","10.0.2.2");console.log("https://x/#connect="+Buffer.from(JSON.stringify(d)).toString("base64url"))')
export KEY=$(node -e 'console.log(JSON.parse(Buffer.from(require("fs").readFileSync("link.txt","utf8").split("connect=")[1],"base64url")).key)')
P=tw.flownotes.dev
trap 'kill $SERVER; adb logcat -d -s FlowNotes FlowNotesTest AndroidRuntime AppWidgetHostView RemoteViews | tail -80' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell appwidget grantbind --package $P --user 0
adb shell am start -W -n $P/tw.flownotes.ConnectActivity; sleep 3; adb exec-out screencap -p > shots/1-connect.png
adb shell am start -W -n $P/tw.flownotes.PreviewActivity --es link "'$LINK'"; sleep 20
adb exec-out screencap -p > shots/2-widget.png
ui() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null; adb shell cat /sdcard/ui.xml; }
tap() { # 依文字或說明點擊
  local b=$(ui | grep -oP "<node[^>]*(text|content-desc)=\"$1\"[^>]*" | head -1 | grep -oP 'bounds="\[\K[^"]*' | tr -c '0-9\n' ' ')
  set -- $b; test -n "$4"; adb shell input tap $((($1+$3)/2)) $((($2+$4)/2)); }
ui > ui.xml
grep -q '買牛奶' ui.xml; grep -qE '"今天, [0-9]{4}\.[0-9]{2}\.[0-9]{2}"' ui.xml; grep -qE '"[0-9]{4}\.[0-9]{2}\.[0-9]{2}"' ui.xml
tap '標示完成'; sleep 8
tap '新增筆記'; sleep 3
adb shell input text 'typed-on-phone'; sleep 1
adb exec-out screencap -p > shots/3-compose.png
tap '記下'; sleep 12
adb exec-out screencap -p > shots/4-after.png
ui | grep -q 'typed-on-phone'
curl -s localhost:5178/exec -d "{\"key\":\"$KEY\",\"action\":\"list\"}" > result.json
node -e '
const n=JSON.parse(require("fs").readFileSync("result.json")).data.notes,a=require("assert");
a(n.some(x=>x.text==="typed-on-phone"),"新增沒有送到後端");a(n.some(x=>x.text==="待辦 買牛奶"&&x.done),"勾選沒有送到後端");console.log("ANDROID OK")'
