import { html } from "../lib/http";

/**
 * GET /api/llm/test — hidden page (not linked from the UI). Contains no data. Runs the 5 synthetic
 * self-test products on the primary or the fallback provider via POST /api/llm/selftest
 * (access code required, 1 usage unit per run). Strings come from /i18n.json (TR/EN).
 */
export function llmTestPage(): Response {
  return html(`<!DOCTYPE html>
<html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>LLM test</title>
<style>
 body{font:17px/1.45 system-ui,-apple-system,sans-serif;margin:0;padding:1rem;color:#1a1a1a;background:#f6f6f4}
 h1{font-size:1.4rem;margin:.2rem 0 .8rem}
 input,button{font:inherit;width:100%;padding:.6rem;border:1px solid #999;border-radius:8px;box-sizing:border-box}
 button{background:#1b5e20;color:#fff;border-color:#1b5e20;margin:.4rem 0;min-height:48px}
 button.alt{background:#fff;color:#1b5e20}
 .card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:.7rem .9rem;margin:.5rem 0}
 .row{display:flex;justify-content:space-between;gap:.6rem;border-top:1px solid #eee;padding:.3rem 0}
 .row>span:last-child{text-align:right}
 .y{color:#1b5e20;font-weight:600}.n{color:#b71c1c;font-weight:600}.m{color:#666}
 ul{margin:.3rem 0;padding-left:1.1rem} li{margin:.25rem 0}
 q{font-style:italic}
</style></head><body>
<h1 data-t="llmt_title"></h1>
<label><span data-t="code_label"></span><input id="code" type="password" autocomplete="current-password"></label>
<button id="p" data-t="llmt_run_primary"></button>
<button id="f" class="alt" data-t="llmt_run_fallback"></button>
<p class="m" data-t="llmt_note"></p>
<div id="out"></div>
<script>
let S={}, lang=localStorage.getItem("src_lang")||"tr";
const t=(k)=>(S[lang]&&S[lang][k])||(S.en&&S.en[k])||k;
const esc=(s)=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
const codeEl=document.getElementById("code"); codeEl.value=localStorage.getItem("src_code")||"";
const row=(a,b)=>'<div class="row"><span>'+a+'</span><span>'+b+'</span></div>';
function caseCard(c){
  const r=c.result, g=r.gpsr;
  const pres=(v)=>'<span class="'+(v==="present"?"y":v==="missing"?"n":"m")+'">'+esc(t("llmt_"+v))+'</span>';
  return '<div class="card"><strong>'+esc(c.title)+'</strong>'+
   row(esc(t("llmt_bucket")),(c.bucketMatches?'<span class="y">✔ ':'<span class="n">✖ ')+esc(r.bucket)+'</span> <span class="m">('+esc(r.bucketConfidence)+(c.bucketMatches?'':', '+esc(t("llmt_expected"))+' '+esc(c.expectBucket))+')</span>')+
   row(esc(t("llmt_claims")),String(r.claims.length)+(r.droppedClaims?' <span class="m">('+esc(t("llmt_dropped"))+' '+r.droppedClaims+')</span>':''))+
   (r.claims.length?'<ul>'+r.claims.map(x=>'<li><strong>'+esc(x.category)+'</strong>: <q>'+esc(x.quote)+'</q><br><span class="m">'+esc(x.why)+'</span><br>→ '+esc(x.safer)+'</li>').join("")+'</ul>':'')+
   row(esc(t("llmt_manufacturer")),pres(g.manufacturer))+row(esc(t("llmt_address")),pres(g.manufacturerAddress))+
   row(esc(t("llmt_eu_rp")),pres(g.euResponsiblePerson))+row(esc(t("llmt_safety")),pres(g.safetyWarnings))+
   row(esc(t("llmt_age")),g.ageWarning==="not_relevant"?'<span class="m">'+esc(t("llmt_not_relevant"))+'</span>':pres(g.ageWarning))+
   (g.missing.length?'<div class="m">'+esc(t("llmt_missing"))+': '+esc(g.missing.join(", "))+'</div>':'')+
   '<div class="m">'+esc(t("llmt_expected"))+': '+esc(c.expect)+'</div></div>';
}
async function run(which){
  const code=codeEl.value.trim(); localStorage.setItem("src_code",code);
  const out=document.getElementById("out"); out.innerHTML='<div class="card">'+esc(t("llmt_running"))+'</div>';
  const t0=Date.now(); let res, j;
  try{
    res=await fetch("/api/llm/selftest",{method:"POST",headers:{"Content-Type":"application/json","X-Access-Code":code},body:JSON.stringify({provider:which,lang})});
    const txt=await res.text(); try{j=JSON.parse(txt);}catch{j={ok:false,error:{code:"http_"+res.status,message:txt.slice(0,200)}};}
  }catch(e){ j={ok:false,error:{code:"network",message:String(e)}}; }
  const secs=((Date.now()-t0)/1000).toFixed(1)+" s";
  if(!j.ok){ out.innerHTML='<div class="card"><span class="n">✖ '+esc(t("llmt_failed"))+'</span>'+row(esc(t("llmt_provider")),esc(which))+row("code",esc(j.error&&j.error.code))+'<div class="m">'+esc(j.error&&j.error.message)+'</div>'+row(esc(t("llmt_time")),secs)+'</div>'; return; }
  const ok=j.cases.filter(c=>c.bucketMatches).length;
  out.innerHTML='<div class="card"><span class="y">✔ '+esc(t("llmt_valid"))+'</span>'+
    row(esc(t("llmt_provider")),esc(j.provider)+' · '+esc(j.model))+row(esc(t("llmt_time")),secs)+row(esc(t("llmt_calls")),String(j.calls))+
    row(esc(t("llmt_bucket_ok")),ok+' / '+j.cases.length)+
    (j.llmToday?row(esc(t("llmt_today")),esc(j.llmToday.used)+' / '+esc(j.llmToday.limit)):'')+
    (j.notices.length?'<div class="m">'+esc(j.notices.join(" | "))+'</div>':'')+'</div>'+j.cases.map(caseCard).join("");
}
document.getElementById("p").onclick=()=>run("primary");
document.getElementById("f").onclick=()=>run("fallback");
fetch("/i18n.json").then(r=>r.json()).then(s=>{S=s;document.documentElement.lang=lang;document.querySelectorAll("[data-t]").forEach(e=>e.textContent=t(e.dataset.t));});
</script></body></html>`);
}
