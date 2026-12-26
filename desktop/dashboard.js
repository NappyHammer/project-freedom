(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  let token = "";
  const scopes = ["chat.use","models.list","capabilities.list","capabilities.run","memory.notes.read","memory.notes.write"];
  const esc = value => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const message = (text, error = false) => { $("global-message").textContent = text; $("global-message").style.color = error ? "#ffaaa8" : "#a9d1ff"; };
  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { authorization: "Bearer " + token, ...(options.body ? {"content-type":"application/json"} : {}), ...(options.headers || {}) },
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || ("Request failed: " + response.status));
    return data;
  }
  function setConnected(connected) {
    $("workspace").hidden = !connected;
    $("auth-panel").hidden = connected;
    $("connection").textContent = connected ? "Owner verified" : "Not connected";
  }
  $("login-form").addEventListener("submit", async event => {
    event.preventDefault();
    token = $("owner-token").value.trim();
    $("auth-message").textContent = "Checking owner access…";
    try {
      await api("/v1/pairing/requests");
      setConnected(true);
      $("owner-token").value = "";
      await refreshAll();
      message("Dashboard unlocked.");
    } catch (error) {
      token = "";
      $("auth-message").textContent = error.message;
    }
  });
  async function refreshPending() {
    const {requests} = await api("/v1/pairing/requests");
    const root = $("pending");
    if (!requests.length) { root.className = "empty"; root.textContent = "No pending requests."; return; }
    root.className = "";
    root.replaceChildren();
    for (const item of requests) {
      const card = document.createElement("article");
      card.className = "request";
      const title = document.createElement("h3"); title.textContent = item.name;
      const meta = document.createElement("p"); meta.className = "muted"; meta.textContent = "Request " + item.id + " · expires " + new Date(item.expiresAt).toLocaleTimeString();
      const choice = document.createElement("div"); choice.className = "scopes";
      const selected = [];
      for (const scope of scopes) {
        const label = document.createElement("label"), input = document.createElement("input");
        input.type = "checkbox"; input.value = scope; input.checked = ["chat.use","models.list"].includes(scope);
        input.addEventListener("change", () => { if (input.checked) selected.push(scope); else { const i=selected.indexOf(scope); if(i>=0)selected.splice(i,1); } });
        if(input.checked) selected.push(scope);
        label.append(input, document.createTextNode(scope)); choice.append(label);
      }
      const approve = document.createElement("button"); approve.textContent = "Approve selected permissions";
      approve.addEventListener("click", async () => {
        if (!selected.length) { message("Select at least one permission.", true); return; }
        approve.disabled = true;
        try { await api("/v1/pairing/requests/" + encodeURIComponent(item.id) + "/decision", {method:"POST",body:JSON.stringify({approved:true,scopes:selected})}); message("Device approved. Its iPhone can now claim its credential."); await refreshAll(); }
        catch(error){message(error.message,true);approve.disabled=false;}
      });
      const reject = document.createElement("button"); reject.className="danger"; reject.textContent="Reject";
      reject.addEventListener("click", async () => { reject.disabled=true; try { await api("/v1/pairing/requests/" + encodeURIComponent(item.id) + "/decision",{method:"POST",body:JSON.stringify({approved:false})}); await refreshAll(); } catch(error){message(error.message,true);reject.disabled=false;} });
      card.append(title,meta,choice,approve,document.createTextNode(" "),reject); root.append(card);
    }
  }
  async function refreshDevices() {
    const {devices} = await api("/v1/pairing/devices");
    const root=$("devices");
    if(!devices.length){root.className="empty";root.textContent="No paired devices.";return;}
    root.className="";root.replaceChildren();
    for(const item of devices){
      const card=document.createElement("article");card.className="device";
      const title=document.createElement("h3");title.textContent=item.name;
      const revoked = item.revokedAt !== null;
      const meta=document.createElement("p");meta.className="muted";meta.textContent="ID "+item.id+" · "+item.scopes.join(", ")+" · "+(revoked ? "Revoked" : "Active");
      card.append(title,meta);
      if (!revoked) {
        const revoke=document.createElement("button");revoke.className="danger";revoke.textContent="Revoke access";
        revoke.addEventListener("click",async()=>{if(!confirm("Revoke this device's access immediately?"))return;revoke.disabled=true;try{await api("/v1/pairing/devices/"+encodeURIComponent(item.id)+"/revoke",{method:"POST",body:"{}"});message("Device access revoked.");await refreshDevices();}catch(error){message(error.message,true);revoke.disabled=false;}});
        card.append(revoke);
      }
      root.append(card);
    }
  }
  async function refreshAll(){await Promise.all([refreshPending(),refreshDevices()]);}
  $("refresh").addEventListener("click",()=>refreshPending().catch(e=>message(e.message,true)));
  $("refresh-devices").addEventListener("click",()=>refreshDevices().catch(e=>message(e.message,true)));
  $("create-session").addEventListener("click",async()=>{
    try{
      const result=await api("/v1/pairing/session",{method:"POST",body:"{}"});
      $("fingerprint").textContent=window.freedomCertificateFingerprint || "See the desktop startup output for the SHA-256 certificate fingerprint.";
      $("session-id").textContent=result.sessionId;$("pairing-code").textContent=result.code;
      $("session-expiry").textContent="Expires "+new Date(result.expiresAt).toLocaleTimeString()+". Use this code once.";
      const addresses = Array.isArray(window.freedomDesktopConnectAddresses) ? window.freedomDesktopConnectAddresses : [];
      const ipv4 = addresses.filter(value => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value));
      const host = ipv4.find(value => /^192\.168\./.test(value) || /^10\./.test(value) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(value)) || ipv4[0] || addresses[0];
      const qrRoot = $("pairing-qr");
      qrRoot.replaceChildren();
      $("pairing-url").textContent = "";
      if (host && typeof QRCode === "function") {
        const target = new URL(location.origin);
        target.host = (host.includes(":") ? "[" + host + "]" : host) + (location.port ? ":" + location.port : "");
        target.pathname = "/connect";
        target.search = "";
        const certificateFingerprint = String(window.freedomCertificateFingerprint || "").toLowerCase().replace(/^sha256:/, "");
        if (!/^[a-f0-9]{64}$/.test(certificateFingerprint)) throw new Error("The desktop certificate fingerprint is unavailable; update the desktop before pairing.");
        target.hash = "pair=" + result.sessionId + "." + result.code + "." + certificateFingerprint;
        new QRCode(qrRoot, { text: target.toString(), width: 260, height: 260, colorDark: "#071321", colorLight: "#ffffff", correctLevel: QRCode.CorrectLevel.M });
        $("pairing-url").textContent = "Local desktop address: " + target.origin + "/connect";
        $("pairing-qr-help").textContent = "Scan with the iPhone camera. Both devices must be on the same reachable Wi-Fi network. Pairing details are in the URL fragment, are not sent in the page request, and expire with this one-time session.";
      } else {
        $("pairing-qr-help").textContent = "A LAN address or local QR generator is unavailable. Use the session ID and one-time code below as a manual fallback.";
        message("QR unavailable on this network; the manual pairing details remain available.", true);
      }
      $("session-result").hidden=false;message("One-time pairing session created.");
    }catch(error){message(error.message,true);}
  });
  window.setInterval(()=>{if(token&&!$("workspace").hidden)refreshPending().catch(()=>{});},5000);
  window.addEventListener("pagehide",()=>{token="";});
})();
