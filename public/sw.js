/* Service worker J^C Finansial: simpan semua berkas agar jalan tanpa internet. Naikkan VERSI jika berkas diperbarui. */
var VERSI="jc-v8";
var INTI=["./","index.html","manifest.webmanifest","icons/icon-192.png","icons/icon-512.png","icons/maskable-512.png","lib/jspdf.umd.min.js","lib/jspdf.plugin.autotable.min.js","lib/docx.umd.js","lib/pptxgen.bundle.js","lib/xlsx.full.min.js"];
self.addEventListener("install",function(e){e.waitUntil(caches.open(VERSI).then(function(c){return c.addAll(INTI)}).then(function(){return self.skipWaiting()}))});
self.addEventListener("activate",function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.filter(function(n){return n!==VERSI}).map(function(n){return caches.delete(n)}))}).then(function(){return self.clients.claim()}))});
self.addEventListener("fetch",function(e){
 var r=e.request;if(r.method!=="GET")return;
 var u=new URL(r.url);if(u.origin!==self.location.origin||u.search.indexOf("meta=")>=0)return; /* sinkron/AI/CDN lain: jangan di-cache */
 e.respondWith(caches.match(r,{ignoreSearch:true}).then(function(hit){
  var net=fetch(r).then(function(res){if(res&&(res.ok||res.type==="opaque")){var cp=res.clone();caches.open(VERSI).then(function(c){c.put(r,cp)})}return res}).catch(function(){return hit});
  return hit||net;
 }));
});
