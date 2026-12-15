import { html, escapeHtml } from "../lib/http";
import { SAMPLE_STORE_GROUPS } from "../probe";

/**
 * GET /api/probe — hidden page (not linked from the UI). Contains no data; it asks for the
 * access code (or reuses the one saved by the main app) and calls /api/probe/check per store,
 * filling one card per store as results arrive. Strings come from /i18n.json (TR/EN).
 */
export function probePage(): Response {
  const stores = escapeHtml(
    Object.entries(SAMPLE_STORE_GROUPS).map(([group, list]) => `# ${group}\n${list.join("\n")}`).join("\n"),
  );
  return html(`<!DOCTYPE html>
<html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Probe</title>
<style>
 body{font:17px/1.45 system-ui,-apple-system,sans-serif;margin:0;padding:1rem;color:#1a1a1a;background:#f6f6f4}
 h1{font-size:1.4rem;margin:.2rem 0 .8rem}
 input,textarea,button{font:inherit;width:100%;padding:.6rem;border:1px solid #999;border-radius:8px;box-sizing:border-box}
 textarea{height:12rem}
 button{background:#1b5e20;color:#fff;border-color:#1b5e20;margin:.6rem 0;min-height:48px}
 .card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:.7rem .9rem;margin:.5rem 0}
 .group{font-weight:700;margin:1rem 0 .2rem;color:#555}
 .store{font-weight:600;word-break:break-all}
 .row{display:flex;justify-content:space-between;gap:.6rem;border-top:1px solid #eee;padding:.3rem 0}
 .row>span:last-child{text-align:right}
 .y{color:#1b5e20;font-weight:600}.n{color:#b71c1c;font-weight:600}.m{color:#666}
 .route{font-weight:700}
 #sum{font-weight:600;background:#fff;border-radius:10px;padding:.6rem .8rem}
</style></head><body>
<h1 data-t="probe_title"></h1>
<label><span data-t="code_label"></span><input id="code" type="password" autocomplete="current-password"></label>
<details><summary data-t="probe_stores"></summary><textarea id="stores">${stores}</textarea></details>
<button id="go" data-t="probe_run"></button>
<p class="m" data-t="probe_units_note"></p>
<div id="sum" hidden></div>
<div id="out"></div>
<script>
let S={}, lang=localStorage.getItem("src_lang")||"tr";
const t=(k)=>(S[lang]&&S[lang][k])||(S.en&&S.en[k])||k;
const esc=(s)=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
const codeEl=document.getElementById("code");
codeEl.value=localStorage.getItem("src_code")||"";
function check(c,extra){
  if(c.ok) return '<span class="y">✔ '+(extra!=null?esc(extra):t("reason_ok"))+'</span>';
  if(c.code==="not_tried") return '<span class="m">– '+esc(t("reason_not_tried"))+'</span>';
  return '<span class="n">✖ '+esc(t("reason_"+c.code))+(c.status?' ('+c.status+')':'')+'</span>';
}
function card(r){
  const host=(u)=>u.replace(/^https?:\\/\\//,"");
  const routeCls=r.route==="none"?"n":"y";
  return '<div class="card"><div class="store">'+esc(host(r.store))+'</div>'+
  (r.finalBase!==r.store?'<div class="m">'+esc(t("probe_redirects_to"))+' '+esc(host(r.finalBase))+'</div>':'')+
  '<div class="row route"><span>'+esc(t("probe_route"))+'</span><span class="'+routeCls+'">'+esc(t("probe_route_"+r.route))+'</span></div>'+
  '<div class="row"><span>'+esc(t("probe_shopify"))+'</span><span>'+(r.shopify===true?'<span class="y">✔</span>':r.shopify===false?'<span class="n">✖</span>':'<span class="m">'+esc(t("probe_unknown"))+'</span>')+'</span></div>'+
  '<div class="row"><span>'+esc(t("probe_products_json"))+'</span>'+check(r.productsJson,r.productsJson.count!=null?String(r.productsJson.count):null)+'</div>'+
  '<div class="row"><span>'+esc(t("probe_sitemap"))+'</span>'+check(r.sitemap,r.sitemap.productUrls?String(r.sitemap.productUrls):null)+'</div>'+
  '<div class="row"><span>'+esc(t("probe_jsonld"))+'</span>'+check(r.jsonLd)+'</div>'+
  '<div class="row"><span>'+esc(t("probe_shipping"))+'</span>'+check(r.shipping,r.shipping.source==="home_link"?t("probe_via_home_link"):null)+'</div>'+
  '<div class="row"><span>'+esc(t("probe_refund"))+'</span>'+check(r.refund,r.refund.source==="home_link"?t("probe_via_home_link"):null)+'</div>'+
  '<div class="row m"><span>'+r.requests+' '+esc(t("probe_requests"))+'</span><span>'+(r.ms/1000).toFixed(1)+' s</span></div>'+
  (r.error?'<div class="n">'+esc(r.error)+'</div>':'')+'</div>';
}
function summary(rs,n){
  const c=(f)=>rs.filter(f).length;
  return esc(t("probe_summary"))+" ("+rs.length+"/"+n+")<br>"+
    "products.json: "+c(r=>r.productsJson.ok)+" · sitemap: "+c(r=>r.sitemap.ok)+" · JSON-LD: "+c(r=>r.jsonLd.ok)+
    " · "+esc(t("probe_shipping"))+": "+c(r=>r.shipping.ok)+" · "+esc(t("probe_refund"))+": "+c(r=>r.refund.ok)+"<br>"+
    esc(t("probe_route"))+": products.json "+c(r=>r.route==="products_json")+" · sitemap+JSON-LD "+c(r=>r.route==="jsonld")+" · CSV "+c(r=>r.route==="none");
}
async function run(){
  const code=codeEl.value.trim(); localStorage.setItem("src_code",code);
  const lines=document.getElementById("stores").value.split("\\n").map(s=>s.trim()).filter(Boolean);
  const out=document.getElementById("out"), sum=document.getElementById("sum");
  out.innerHTML=""; sum.hidden=false; sum.textContent=t("probe_running");
  const list=[], slots=[];
  for(const line of lines){
    if(line.startsWith("#")){const g=document.createElement("div");g.className="group";g.textContent=line.slice(1).trim();out.appendChild(g);continue;}
    const d=document.createElement("div");d.className="card m";d.textContent=line+" …";out.appendChild(d);list.push(line);slots.push(d);
  }
  const st=await fetch("/api/probe/start",{method:"POST",headers:{"X-Access-Code":code,"Content-Type":"application/json"},body:JSON.stringify({count:list.length})}).then(r=>r.json()).catch(e=>({ok:false,error:{code:"network",message:e.message}}));
  if(!st.ok){sum.innerHTML='<span class="n">'+esc(st.error.code+": "+st.error.message)+'</span>';slots.forEach(s=>s.remove());return;}
  if(st.usage&&st.usage.storageError){const w=document.createElement("div");w.className="card n";w.textContent=t("probe_storage_warning")+": "+st.usage.storageError;out.prepend(w);}
  const ticket=st.ticket;
  const results=[]; let i=0, stop=false;
  async function worker(){
    while(i<list.length&&!stop){ const k=i++;
      try{
        const r=await fetch("/api/probe/check?store="+encodeURIComponent(list[k])+"&ticket="+encodeURIComponent(ticket),{headers:{"X-Access-Code":code}});
        const j=await r.json();
        if(!j.ok){slots[k].outerHTML='<div class="card"><div class="store">'+esc(list[k])+'</div><div class="n">'+esc(j.error.code+": "+j.error.message)+'</div></div>'; if(r.status===401||r.status===429||r.status===503)stop=true; continue;}
        results.push(j.result); slots[k].outerHTML=card(j.result);
      }catch(e){slots[k].outerHTML='<div class="card n">'+esc(list[k])+': '+esc(e.message)+'</div>';}
      sum.innerHTML=summary(results,list.length);
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  sum.innerHTML=summary(results,list.length);
}
document.getElementById("go").onclick=run;
fetch("/i18n.json").then(r=>r.json()).then(j=>{S=j;document.documentElement.lang=lang;document.querySelectorAll("[data-t]").forEach(e=>e.textContent=t(e.dataset.t));});
</script></body></html>`);
}
