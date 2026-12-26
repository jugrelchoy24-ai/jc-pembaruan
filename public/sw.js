/* Service worker J^C Finansial: simpan semua berkas agar jalan tanpa internet. Naikkan VERSI jika berkas diperbarui. */
var VERSI="jc-v82";
var INTI=["./","index.html","manifest.webmanifest","icons/icon-192-v2.png","icons/icon-512-v2.png","icons/maskable-512-v2.png","lib/logo-lap.png","lib/jspdf.umd.min.js","lib/jspdf.plugin.autotable.min.js","lib/docx.umd.js","lib/pptxgen.bundle.js","lib/xlsx.full.min.js","lib/html2canvas.min.js"];
self.addEventListener("install",function(e){e.waitUntil(caches.open(VERSI).then(function(c){return c.addAll(INTI)}).then(function(){return self.skipWaiting()}))});
self.addEventListener("activate",function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.filter(function(n){return n!==VERSI}).map(function(n){return caches.delete(n)}))}).then(function(){return self.clients.claim()}))});
/* Cloudflare mengalihkan /index.html ke /. Respons hasil pengalihan tidak boleh dipakai untuk membuka halaman, jadi dibersihkan dulu. */
function bersih(res){
 if(res&&res.redirected){return res.blob().then(function(b){return new Response(b,{status:200,statusText:"OK",headers:res.headers})})}
 return Promise.resolve(res);
}
self.addEventListener("fetch",function(e){
 var r=e.request;if(r.method!=="GET")return;
 var u=new URL(r.url);if(u.origin!==self.location.origin||u.search.indexOf("meta=")>=0)return; /* sinkron/AI/CDN lain: jangan di-cache */
 e.respondWith(caches.match(r,{ignoreSearch:true}).then(function(hit){
  var net=fetch(r).then(function(res){return bersih(res)}).then(function(res){if(res&&(res.ok||res.type==="opaque")){var cp=res.clone();caches.open(VERSI).then(function(c){c.put(r,cp)})}return res}).catch(function(){return hit});
  return hit?bersih(hit):net;
 }));
});
/* Notifikasi alarm saat aplikasi ditutup (Web Push). Tidak menampilkan bila aplikasi sedang terbuka (alarm di dalam aplikasi yang bicara). */
self.addEventListener("push",function(e){
 var d={};try{d=e.data.json()}catch(x){try{d={judul:"J^C Finansial",isi:e.data.text()}}catch(y){}}
 e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(function(cl){
  if(cl.some(function(c){return c.visibilityState==="visible"})&&d.tag!=="uji")return;
  return self.registration.showNotification(String(d.judul||"J^C Finansial").slice(0,100),{body:String(d.isi||"").slice(0,200),tag:String(d.tag||"jc"),icon:"icons/icon-192-v2.png",badge:"icons/icon-192-v2.png",data:{url:String(d.url||"./")}});
 }));
});
self.addEventListener("notificationclick",function(e){
 e.notification.close();var u=(e.notification.data&&e.notification.data.url)||"./";
 e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(function(cl){
  for(var i=0;i<cl.length;i++){if("focus" in cl[i]){try{cl[i].navigate&&cl[i].navigate(u)}catch(x){}return cl[i].focus()}}
  return self.clients.openWindow?self.clients.openWindow(u):undefined;
 }));
});
