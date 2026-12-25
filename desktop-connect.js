const $=id=>document.getElementById(id);
let endpoint="",deviceToken="",requestId="",deliverySecret="";
const hex=s=>String(s||"").toLowerCase().replace(/^sha256:/,"").replace(/[^a-f0-9]/g,"");
async function api(path,body,token=""){
 const response=await fetch(endpoint+path,{method:body?"POST":"GET",headers:{...(body?{"content-type":"application/json"}:{}),...(token?{authorization:"Bearer "+token}:{})},body:body?JSON.stringify(body):undefined,cache:"no-store",credentials:"omit",redirect:"error"});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data.error||("Desktop returned HTTP "+response.status));
 return data;
}
function secureEndpoint(){const u=new URL($("endpoint").value.trim());if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash)throw new Error("Use a plain HTTPS desktop URL with no username, password, query, or fragment.");return u.origin;}
$("endpoint").addEventListener("change",()=>{try{const base=secureEndpoint();$("certificate-download").href=base+"/desktop-certificate.cer";$("profile-download").href=base+"/desktop-trust.mobileconfig";}catch{$("certificate-download").href="#";$("profile-download").href="#";}});
$("verify-certificate").addEventListener("click",async()=>{
 const file=$("certificate-file").files?.[0],expected=hex($("expected-fingerprint").value);
 $("profile-download").classList.add("hidden");$("certificate-status").textContent="";
 if(!file||expected.length!==64){$("certificate-status").textContent="Enter the full 64-character SHA-256 fingerprint from the desktop dashboard and select the downloaded .cer file.";return;}
 try{const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());const actual=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  if(actual!==expected)throw new Error("Fingerprint mismatch. Do not install this certificate or trust profile.");
  $("certificate-status").textContent="Exact fingerprint match. The iPhone trust profile is now available.";
  $("profile-download").classList.remove("hidden");
 }catch(e){$("certificate-status").textContent=e.message||"Certificate verification failed.";}
});
$("inspect").addEventListener("click",async()=>{
 $("pair").disabled=true;$("fingerprint").textContent="Checking the desktop's HTTPS identity…";
 try{
  endpoint=secureEndpoint();$("certificate-download").href=endpoint+"/desktop-certificate.cer";const identity=await api("/v1/security/identity");
  if(identity.transport!=="https"||!/^sha256:[a-f0-9]{64}$/i.test(identity.certificateFingerprint||""))throw new Error("The desktop returned an invalid TLS identity.");
  $("fingerprint").textContent="Desktop certificate SHA-256: "+identity.certificateFingerprint+" — compare this exact value with the desktop dashboard before pairing.";
  $("pair").disabled=false;
 }catch(e){$("fingerprint").textContent=e.message+" If the browser reports a certificate error, stop and complete the iPhone certificate-trust setup first.";}
});
$("pair").addEventListener("click",async()=>{
 $("pair").disabled=true;$("pair-status").textContent="Submitting a limited device request…";
 try{
  endpoint=secureEndpoint();
  const sessionId=$("session").value.trim(),code=$("code").value.trim();
  if(!sessionId||!code)throw new Error("Enter the session ID and one-time code from the desktop dashboard.");
  deliverySecret=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
  const request=await api("/v1/pairing/request",{sessionId,code,deviceName:"Project Freedom iPhone browser",deliverySecret});
  requestId=request.requestId;$("pair-status").textContent="Request submitted. Approve this device in the Windows desktop dashboard. Waiting for approval…";
  const started=Date.now();
  while(Date.now()-started<180000){
   await new Promise(r=>setTimeout(r,2500));
   const result=await api("/v1/pairing/claim",{requestId,deliverySecret});
   if(result.status==="approved"&&typeof result.token==="string"){
    deviceToken=result.token;deliverySecret="";$("setup").classList.add("hidden");$("connected").classList.remove("hidden");$("pair-status").textContent="";$("device-status").textContent="Paired successfully. Device token is memory-only.";await loadModels();return;
   }
   if(result.status==="rejected")throw new Error("The desktop owner rejected this pairing request.");
   $("pair-status").textContent="Waiting for desktop owner approval…";
  }
  throw new Error("Pairing timed out. Create a fresh session and code on the desktop.");
 }catch(e){deviceToken="";deliverySecret="";$("pair-status").textContent=e.message;$("pair").disabled=false;}
});
async function loadModels(){const data=await api("/v1/models",null,deviceToken);$("models-list").textContent=(data.models||[]).map(m=>m.name||m.id||"Local model").join(", ")||"No local models are currently available.";}
$("models").addEventListener("click",()=>loadModels().catch(e=>$("device-status").textContent=e.message));
$("send").addEventListener("click",async()=>{
 const prompt=$("prompt").value.trim();if(!prompt)return;
 $("send").disabled=true;$("chat").insertAdjacentHTML("beforeend",'<div class="bubble user"></div>');$("chat").lastElementChild.textContent=prompt;$("prompt").value="";
 try{const result=await api("/v1/chat",{prompt},deviceToken);const bubble=document.createElement("div");bubble.className="bubble";bubble.textContent=result.text||"The model returned no text."; $("chat").append(bubble);}
 catch(e){const bubble=document.createElement("div");bubble.className="bubble";bubble.textContent="Desktop request failed: "+e.message;$("chat").append(bubble);}
 finally{$("send").disabled=false;$("chat").scrollTop=$("chat").scrollHeight;}
});
$("disconnect").addEventListener("click",()=>{deviceToken="";deliverySecret="";requestId="";endpoint="";$("connected").classList.add("hidden");$("setup").classList.remove("hidden");$("pair").disabled=true;$("fingerprint").textContent="";$("pair-status").textContent="Disconnected. The device credential has been cleared from this page.";$("endpoint").value="";});
