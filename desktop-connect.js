import { createDesktopTrustSession } from "./core/desktop-trust-session.js";
const $=id=>document.getElementById(id);
const trustSession=createDesktopTrustSession();
let endpoint="",deviceToken="",requestId="",deliverySecret="";
const hex=s=>String(s||"").toLowerCase().replace(/^sha256:/,"").replace(/[^a-f0-9]/g,"");
async function verifyProfile(profileText,certBytes){
 const xml=new DOMParser().parseFromString(profileText,"application/xml");
 if(xml.querySelector("parsererror"))throw new Error("The trust profile is not valid XML.");
 const certificatePayload=Array.from(xml.querySelectorAll("dict")).find(dict=>{
  const children=Array.from(dict.children);
  return children.some((node,index)=>node.tagName==="key"&&node.textContent==="PayloadType"&&children[index+1]?.textContent==="com.apple.security.root");
 });
 const children=certificatePayload?Array.from(certificatePayload.children):[];
 const payloadIndex=children.findIndex((node,index)=>node.tagName==="key"&&node.textContent==="PayloadContent"&&children[index+1]?.tagName==="data");
 const payload=payloadIndex>=0?children[payloadIndex+1]:null;
 if(payload?.tagName!=="data")throw new Error("The trust profile does not contain a certificate payload.");
 const embedded=payload.textContent.replace(/\s/g,"");
 const bytes=Array.from(new Uint8Array(certBytes),b=>String.fromCharCode(b)).join("");
 if(embedded!==btoa(bytes)||!xml.documentElement.textContent.includes("com.apple.security.root"))throw new Error("The profile does not embed the exact verified desktop root certificate. Do not continue.");
}
async function api(path,body,token=""){
 const response=await fetch(endpoint+path,{method:body?"POST":"GET",headers:{...(body?{"content-type":"application/json"}:{}),...(token?{authorization:"Bearer "+token}:{})},body:body?JSON.stringify(body):undefined,cache:"no-store",credentials:"omit",redirect:"error"});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data.error||("Desktop returned HTTP "+response.status));
 return data;
}
function secureEndpoint(){const u=new URL($("endpoint").value.trim());if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash)throw new Error("Use a plain HTTPS desktop URL with no username, password, query, or fragment.");return u.origin;}
function invalidateTrustCheck(){trustSession.invalidate();$("pair").disabled=true;$("fingerprint").textContent="";$("certificate-status").textContent="Re-verify the certificate and live HTTPS identity after changing these values.";}
$("endpoint").addEventListener("change",()=>{invalidateTrustCheck();try{const base=secureEndpoint();$("certificate-download").href=base+"/desktop-certificate.cer";$("profile-download").href=base+"/desktop-trust.mobileconfig";}catch{$("certificate-download").href="#";$("profile-download").href="#";}});
$("expected-fingerprint").addEventListener("input",invalidateTrustCheck);
$("certificate-file").addEventListener("change",invalidateTrustCheck);
$("profile-file").addEventListener("change",invalidateTrustCheck);
$("verify-certificate").addEventListener("click",async()=>{
 trustSession.invalidate();$("pair").disabled=true;
 const verificationEpoch=trustSession.capture();
 const file=$("certificate-file").files?.[0],expected=hex($("expected-fingerprint").value);
 $("certificate-status").textContent="";
 const profile=$("profile-file").files?.[0];
 if(!file||expected.length!==64){$("certificate-status").textContent="Select the downloaded .cer certificate and enter the full 64-character SHA-256 fingerprint from the Windows dashboard.";return;}
 try{
  const checkedEndpoint=secureEndpoint();
  endpoint=checkedEndpoint;
  const certBytes=await file.arrayBuffer();
  const digest=await crypto.subtle.digest("SHA-256",certBytes);
  const actual=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  if(actual!==expected)throw new Error("Certificate fingerprint mismatch. Stop; do not pair.");
  let profileText;
  if(profile){profileText=await profile.text();}
  else{
   $("certificate-status").textContent="No profile file selected. Checking the desktop's profile over trusted HTTPS…";
   const response=await fetch(checkedEndpoint+"/desktop-trust.mobileconfig",{cache:"no-store",credentials:"omit",redirect:"error"});
   if(!response.ok)throw new Error("Could not retrieve the trust profile over trusted HTTPS (HTTP "+response.status+"). If this iPhone has not trusted the installed profile, stop and complete the iOS trust setup first.");
   profileText=await response.text();
  }
  await verifyProfile(profileText,certBytes);
  if(!trustSession.markCertificateVerified(verificationEpoch,actual)||hex($("expected-fingerprint").value)!==expected||$("certificate-file").files?.[0]!==file||$("profile-file").files?.[0]!==profile)throw new Error("Trust inputs changed during verification. Run the certificate check again.");
  $("pair").disabled=true;
  $("certificate-status").textContent=profile
   ?"Verified: the .cer fingerprint matches the Windows dashboard, and the selected profile embeds those exact certificate bytes."
   :"Verified over trusted HTTPS: the .cer fingerprint matches the Windows dashboard, and the desktop's live profile embeds those exact certificate bytes. The subsequent HTTPS identity check must also match before pairing.";
 }catch(e){trustSession.invalidate();$("pair").disabled=true;$("certificate-status").textContent=e.message||"Certificate verification failed.";}

});
$("inspect").addEventListener("click",async()=>{
 $("pair").disabled=true;$("fingerprint").textContent="Checking the desktop's HTTPS identity…";
 try{
  const checkedEndpoint=secureEndpoint();
  endpoint=checkedEndpoint;
  const expectedFingerprint=hex($("expected-fingerprint").value);
  const verificationEpoch=trustSession.capture();
  if(!trustSession.hasCertificate(expectedFingerprint))throw new Error("Verify the downloaded certificate and matching trust profile first.");
  const identity=await api("/v1/security/identity");
  if(identity.transport!=="https"||!/^sha256:[a-f0-9]{64}$/i.test(identity.certificateFingerprint||""))throw new Error("The desktop returned an invalid TLS identity.");
  if(hex(identity.certificateFingerprint)!==expectedFingerprint)throw new Error("The live desktop HTTPS certificate does not match the fingerprint verified from the desktop dashboard. Stop and check the endpoint.");
  if(!trustSession.markIdentityVerified(verificationEpoch,checkedEndpoint,expectedFingerprint)||secureEndpoint()!==checkedEndpoint||hex($("expected-fingerprint").value)!==expectedFingerprint)throw new Error("The endpoint or certificate fingerprint changed during identity verification. Run the check again.");
  $("fingerprint").textContent="Live HTTPS identity verified. Its SHA-256 fingerprint matches the Windows dashboard and the certificate/profile check.";
  $("pair").disabled=false;
 }catch(e){$("fingerprint").textContent=e.message+" If the browser reports a certificate error, stop and complete the iPhone certificate-trust setup first.";}
});
$("pair").addEventListener("click",async()=>{
 $("pair").disabled=true;$("pair-status").textContent="Submitting a limited device request…";
 try{
  endpoint=secureEndpoint();
  if(!trustSession.canPair(endpoint,hex($("expected-fingerprint").value)))throw new Error("Verify the certificate and live HTTPS identity for this exact desktop endpoint before pairing.");
  const sessionId=$("session").value.trim(),code=$("code").value.trim();
  if(!sessionId||!code)throw new Error("Enter the session ID and one-time code from the desktop dashboard.");
  const secretBytes=crypto.getRandomValues(new Uint8Array(32));deliverySecret=btoa(Array.from(secretBytes,b=>String.fromCharCode(b)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
  const request=await api("/v1/pairing/request",{sessionId,code,deviceName:"Project Freedom iPhone browser",deliverySecret});
  requestId=request.requestId;$("pair-status").textContent="Request submitted. Approve this device in the Windows desktop dashboard. Waiting for approval…";
  const started=Date.now();
  while(Date.now()-started<180000){
   await new Promise(r=>setTimeout(r,2500));
   const result=await api("/v1/pairing/claim",{requestId,deliverySecret});
   if(result.status==="approved"&&typeof result.token==="string"){
    deviceToken=result.token;deliverySecret="";$("setup").classList.add("hidden");$("connected").classList.remove("hidden");$("pair-status").textContent="";$("device-status").textContent="Paired successfully. Device token is memory-only.";loadModels().catch(e=>$("device-status").textContent="Paired, but model discovery failed: "+e.message);return;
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
$("disconnect").addEventListener("click",()=>{trustSession.invalidate();deviceToken="";deliverySecret="";requestId="";endpoint="";$("connected").classList.add("hidden");$("setup").classList.remove("hidden");$("pair").disabled=true;$("fingerprint").textContent="";$("pair-status").textContent="Disconnected. The device credential has been cleared from this page.";$("endpoint").value="";});

const isDesktopHostedPage=location.protocol==="https:"&&location.pathname==="/connect";
function consumeQrPairingFragment(){
 const fragment=location.hash;
 if(!fragment)return;
 history.replaceState(null,"",location.pathname+location.search);
 if(!fragment.startsWith("#pair=")){ $("pairing-source").textContent="Unrecognized QR details were discarded. Request a fresh QR code from the desktop."; return; }
 const parts=fragment.slice(6).split(".");
 if(parts.length!==3||! /^[A-Za-z0-9_-]{20,64}$/.test(parts[0])||! /^[A-Za-z0-9_-]{20,64}$/.test(parts[1])||! /^[a-f0-9]{64}$/.test(parts[2])){
  $("pairing-source").textContent="The QR pairing details are invalid or incomplete. Request a fresh QR code.";
  return;
 }
 $("endpoint").value=location.origin;
 $("endpoint").readOnly=true;
 $("manual-trust").hidden=true;
 $("session").value=parts[0];
 $("session").readOnly=true;
 $("code").value=parts[1];
 $("code").readOnly=true;
 $("expected-fingerprint").value=parts[2];
 endpoint=location.origin;
 $("pairing-source").textContent="QR pairing details loaded. The desktop address, session, and one-time code were filled automatically.";
}
async function verifyLocalDesktopTrust(){
 if(!isDesktopHostedPage)return;
 endpoint=location.origin;
 $("endpoint").value=endpoint;
 $("endpoint").readOnly=true;
 $("local-trust-status").hidden=false;
 $("local-trust-status").textContent="Verifying the desktop certificate and trust profile over this iPhone's already-trusted HTTPS connection…";
 $("pairing-guidance").textContent="The desktop's HTTPS certificate is being checked automatically. If Safari displayed a certificate warning before this page opened, stop and complete the iPhone trust setup first.";
 const epoch=trustSession.capture();
 const expectedQrFingerprint=hex($("expected-fingerprint").value);
 if(!/^[a-f0-9]{64}$/.test(expectedQrFingerprint))throw new Error("The QR code does not contain a valid desktop certificate pin.");
 const certificateResponse=await fetch(endpoint+"/desktop-certificate.cer",{cache:"no-store",credentials:"omit",redirect:"error"});
 if(!certificateResponse.ok)throw new Error("The desktop certificate could not be retrieved over trusted HTTPS.");
 const certificateBytes=await certificateResponse.arrayBuffer();
 const digest=await crypto.subtle.digest("SHA-256",certificateBytes);
 const actual=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
 const profileResponse=await fetch(endpoint+"/desktop-trust.mobileconfig",{cache:"no-store",credentials:"omit",redirect:"error"});
 if(!profileResponse.ok)throw new Error("The desktop trust profile could not be retrieved over trusted HTTPS.");
 await verifyProfile(await profileResponse.text(),certificateBytes);
 if(actual!==expectedQrFingerprint)throw new Error("The downloaded desktop certificate does not match the pin carried by the QR code. Stop and request a fresh QR code.");
 if(!trustSession.markCertificateVerified(epoch,actual))throw new Error("The desktop trust verification was interrupted. Reload and scan a fresh QR code.");
 const identity=await api("/v1/security/identity");
 if(identity.transport!=="https"||hex(identity.certificateFingerprint)!==actual||actual!==expectedQrFingerprint)throw new Error("The live HTTPS identity does not match the certificate pin carried by the locally generated QR code. Stop and check the desktop.");
 $("expected-fingerprint").value=actual;
 if(!trustSession.markIdentityVerified(epoch,endpoint,actual))throw new Error("The desktop identity verification was interrupted. Reload and scan a fresh QR code.");
 $("local-trust-status").textContent="Desktop HTTPS trust verified automatically. No certificate files, fingerprint typing, outside website, or QR service were needed.";
 $("fingerprint").textContent="Trusted desktop identity verified.";
 $("pair").disabled=false;
}
if(isDesktopHostedPage){
 consumeQrPairingFragment();
 verifyLocalDesktopTrust().catch(error=>{
  trustSession.invalidate();
  $("pair").disabled=true;
  $("local-trust-status").hidden=false;
  $("local-trust-status").textContent=(error.message||"Desktop trust verification failed.")+" Stop if Safari reports any certificate warning.";
 });
}
