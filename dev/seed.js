// 放入示範筆記並寫出連線連結：node dev/seed.js 輸出檔（需先啟動 dev/server.js）
const o='http://localhost:5178';const post=(p,b)=>fetch(o+p,{method:'POST',body:JSON.stringify(b)}).then(r=>r.json());
(async()=>{const link=(await post('/line',{text:'登入'})).text.match(/http\S+connect=\S+/)[0];
const {key}=JSON.parse(Buffer.from(link.split('connect=')[1],'base64url'));
const png=require('fs').readFileSync(__dirname+'/../docs/icon-512.png').toString('base64');
const add=(d,text,images=[])=>post('/exec',{key,action:'add',id:'seed'+Math.random().toString(36).slice(2,12),text,createdAt:new Date(Date.now()-d*864e5).toISOString(),images});
await add(1,'週五下午三點看牙醫 #生活');await add(1,'待辦 買牛奶');await add(2,'白板照片 #會議',[{key:'a1',mime:'image/png',data:png}]);await add(3,'長筆記：'+'這是一段很長的內容，用來確認最多顯示四行後就會截斷。'.repeat(6));
require('fs').writeFileSync(process.argv[2],link)})()
