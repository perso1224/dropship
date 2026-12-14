import { html, escapeHtml } from "../../../src/lib/http";
import { SAMPLE_STORES } from "../../../src/probe";
import type { Env } from "../../../src/lib/env";

/**
 * GET /api/probe — hidden page (not linked from the UI). Contains no data; it asks for the
 * access code (or reuses the one saved by the main app) and calls /api/probe/check per store,
 * filling a phone-readable table as results arrive.
 */
export const onRequestGet: PagesFunction<Env> = async () => {
  const stores = escapeHtml(SAMPLE_STORES.join("\n"));
  return html(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Ingestion probe</title>
<style>
 body{font:17px/1.45 system-ui,-apple-system,sans-serif;margin:0;padding:1rem;color:#1a1a1a;background:#fafafa}
 h1{font-size:1.4rem;margin:.2rem 0 .8rem}
 input,textarea,button{font:inherit;width:100%;padding:.6rem;border:1px solid #999;border-radius:8px;box-sizing:border-box}
 textarea{height:7rem}
 button{background:#1b5e20;color:#fff;border-color:#1b5e20;margin:.6rem 0;min-height:48px}
 .card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:.7rem .9rem;margin:.5rem 0}
 .store{font-weight:600;word-break:break-all}
 .row{display:flex;justify-content:space-between;gap:.5rem;border-top:1px solid #eee;padding:.25rem 0}
 .y{color:#1b5e20;font-weight:600}.n{color:#b71c1c;font-weight:600}.m{color:#666}
 #sum{font-weight:600}
</style></head><body>
<h1>Ingestion probe</h1>
<label>Access code<input id="code" type="password" autocomplete="current-password"></label>
<details><summary>Stores (one per line)</summary><textarea id="stores">${stores}</textarea></details>
<button id="go">Run probe</button>
<p id="sum"></p>
<div id="out"></div>
<script>
const codeEl=document.getElementById("code");
codeEl.value=localStorage.getItem("src_code")||"";
const yes=(b)=>b===true?'<span class="y">yes</span>':b===false?'<span class="n">no</span>':'<span class="m">–</span>';
const st=(s)=>s>=200&&s<300?'<span class="y">'+s+'</span>':'<span class="n">'+(s||"fail")+'</span>';
const esc=(s)=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
function card(r){
  const pj=r.productsJson;
  return '<div class="card"><div class="store">'+esc(r.store.replace(/^https?:\\/\\//,""))+'</div>'+
  '<div class="row"><span>/products.json</span><span>'+(pj.count!=null?'<span class="y">yes ('+pj.count+')</span>':st(pj.status)+(pj.note?' <span class="m">'+esc(pj.note)+'</span>':''))+'</span></div>'+
  '<div class="row"><span>Product sitemap</span><span>'+(r.sitemap.productSitemap?'<span class="y">'+r.sitemap.productUrls+' URLs</span>':st(r.sitemap.status))+'</span></div>'+
  '<div class="row"><span>JSON-LD Product</span><span>'+yes(r.jsonLdProduct)+'</span></div>'+
  '<div class="row"><span>Shipping policy</span><span>'+st(r.shippingPolicy)+'</span></div>'+
  '<div class="row"><span>Refund policy</span><span>'+st(r.refundPolicy)+'</span></div>'+
  '<div class="row m"><span>'+r.requests+' requests</span><span>'+(r.ms/1000).toFixed(1)+' s</span></div>'+
  (r.error?'<div class="n">'+esc(r.error)+'</div>':'')+'</div>';
}
document.getElementById("go").onclick=async()=>{
  const code=codeEl.value.trim(); localStorage.setItem("src_code",code);
  const list=document.getElementById("stores").value.split("\\n").map(s=>s.trim()).filter(Boolean);
  const out=document.getElementById("out"), sum=document.getElementById("sum");
  out.innerHTML=""; const results=[]; let i=0;
  const slots=list.map(s=>{const d=document.createElement("div");d.className="card m";d.textContent=s+" …";out.appendChild(d);return d;});
  async function worker(){
    while(i<list.length){ const k=i++;
      try{
        const r=await fetch("/api/probe/check?store="+encodeURIComponent(list[k]),{headers:{"X-Access-Code":code}});
        const j=await r.json();
        if(!j.ok){slots[k].outerHTML='<div class="card"><div class="store">'+esc(list[k])+'</div><div class="n">'+esc(j.error.code+": "+j.error.message)+'</div></div>'; if(r.status===401||r.status===429){i=list.length;} continue;}
        results.push(j.result); slots[k].outerHTML=card(j.result);
      }catch(e){slots[k].outerHTML='<div class="card n">'+esc(list[k])+': '+esc(e.message)+'</div>';}
      sum.textContent=summary(results,list.length);
    }
  }
  function summary(rs,n){
    const c=(f)=>rs.filter(f).length;
    return "products.json: "+c(r=>r.productsJson.count!=null)+"/"+n+" · sitemap: "+c(r=>r.sitemap.productUrls>0)+"/"+n+" · JSON-LD: "+c(r=>r.jsonLdProduct)+"/"+n+" · policies: "+c(r=>r.shippingPolicy===200&&r.refundPolicy===200)+"/"+n;
  }
  sum.textContent="Running…";
  await Promise.all([worker(),worker(),worker()]);
  sum.textContent=summary(results,list.length);
};
</script></body></html>`);
};
