const socket = io({
  transports: ["websocket"],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  timeout: 20000
});

socket.on("connect", () => {
  console.log("Classora connected:", socket.id);
});

socket.on("connect_error", (error) => {
  console.error("Classora connection error:", error.message);
  toast("اتصال به سرور برقرار نشد.");
});

socket.on("disconnect", (reason) => {
  console.warn("Classora disconnected:", reason);
});
const $ = id => document.getElementById(id);
const panels = ["home","createPanel","joinPanel","classroom"];
let room = null, localStream = null, screenStream = null, micOn = false, camOn = false, handUp = false;
const peers = new Map();
const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };

function show(id){ panels.forEach(p => $(p).classList.toggle("hidden",p!==id)); }
function toast(text){ $("toast").textContent=text; $("toast").classList.add("show"); setTimeout(()=>$("toast").classList.remove("show"),2600); }
$("showCreate").onclick=()=>show("createPanel"); $("showJoin").onclick=()=>show("joinPanel");
document.querySelectorAll("[data-back]").forEach(b=>b.onclick=()=>show("home"));

$("createBtn").onclick=()=>socket.emit("create-class",{className:$("className").value,subject:$("subject").value},handleJoinResult);
$("joinBtn").onclick=()=>socket.emit("join-class",{code:$("roomCode").value,name:$("studentName").value},handleJoinResult);
function handleJoinResult(result){
  if(!result?.ok){ $("createError").textContent=result?.error||""; $("joinError").textContent=result?.error||""; return; }
  $("createError").textContent=$("joinError").textContent="";
  room=result; $("roomTitle").textContent=result.name; $("roomMeta").textContent=result.subject||"کلاس آنلاین";
  $("visibleCode").textContent=result.code; $("endBtn").classList.toggle("hidden",result.role!=="teacher");
  $("videoGrid").innerHTML=""; $("messages").innerHTML="";
  result.people.forEach(addPersonTile); result.messages.forEach(addMessage);
  show("classroom"); connectMedia().then(()=>{ result.people.filter(p=>p.id!==socket.id).forEach(p=>createPeer(p.id,true)); }).catch(e=>toast(e.message||"دسترسی رسانه برقرار نشد"));
}
async function connectMedia(){
  try{localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:true});}
  catch{try{localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});toast("دوربین در دسترس نیست؛ تماس صوتی فعال است.");}
    catch{localStream=null;toast("مجوز میکروفون/دوربین داده نشد. می‌توانید از چت استفاده کنید.");}}
  if(localStream){micOn=localStream.getAudioTracks().some(t=>t.enabled);camOn=localStream.getVideoTracks().some(t=>t.enabled);addVideoTile(socket.id,room.name||"شما",localStream,true);}
  updateButtons(); updatePresence();
}
function addVideoTile(id,name,stream,isSelf=false){
  let card=document.querySelector(`[data-peer="${id}"]`);
  if(!card){card=document.createElement("div");card.className="video-card";card.dataset.peer=id;card.innerHTML=`<div class="avatar">●</div><span class="name"></span>`;$("videoGrid").append(card);}
  card.querySelector(".name").textContent=name+(isSelf?" (شما)":"");
  let video=card.querySelector("video");
  if(stream){if(!video){video=document.createElement("video");video.autoplay=true;video.playsInline=true;video.muted=isSelf;card.append(video);}video.srcObject=stream;card.querySelector(".avatar").classList.add("hidden");}
}
function removeTile(id){document.querySelector(`[data-peer="${id}"]`)?.remove();}
function createPeer(id,initiator){
  if(peers.has(id))return peers.get(id);
  const pc=new RTCPeerConnection(rtcConfig); peers.set(id,pc);
  if(localStream)localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));
  pc.onicecandidate=e=>{if(e.candidate)socket.emit("signal",{to:id,data:{candidate:e.candidate}});};
  pc.ontrack=e=>addVideoTile(id,peerName(id),e.streams[0]);
  pc.onconnectionstatechange=()=>{if(["failed","closed"].includes(pc.connectionState)){pc.close();peers.delete(id);removeTile(id);}};
  if(initiator)pc.createOffer().then(o=>pc.setLocalDescription(o)).then(()=>socket.emit("signal",{to:id,data:{description:pc.localDescription}})).catch(console.error);
  return pc;
}
function peerName(id){return room?.people?.find(p=>p.id===id)?.name||"شرکت‌کننده";}
socket.on("peer-joined",p=>{room.people.push(p);addPersonTile(p);createPeer(p.id,false);toast(`${p.name} وارد کلاس شد.`);});
socket.on("signal",async({from,data})=>{
  const pc=createPeer(from,false);
  try{
    if(data.description){await pc.setRemoteDescription(data.description);if(data.description.type==="offer"){const answer=await pc.createAnswer();await pc.setLocalDescription(answer);socket.emit("signal",{to:from,data:{description:pc.localDescription}});}}
    if(data.candidate)await pc.addIceCandidate(data.candidate);
  }catch(e){console.error("Signaling error",e);}
});
socket.on("peer-left",({id})=>{peers.get(id)?.close();peers.delete(id);removeTile(id);room.people=room.people.filter(p=>p.id!==id);renderPeople();toast("یک نفر از کلاس خارج شد.");});
socket.on("roster",list=>{room.people=list;renderPeople();});
socket.on("chat-message",addMessage);
socket.on("moderation",async({action})=>{
  if(action==="mute"&&localStream){localStream.getAudioTracks().forEach(t=>t.enabled=false);micOn=false;updateButtons();updatePresence();toast("معلم درخواست قطع میکروفون داد.");}
  if(action==="camera-off"&&localStream){localStream.getVideoTracks().forEach(t=>t.enabled=false);camOn=false;updateButtons();updatePresence();toast("معلم درخواست خاموش‌کردن دوربین داد.");}
});
socket.on("class-ended",()=>{toast("کلاس توسط معلم پایان یافت.");cleanup();show("home");});

function addPersonTile(p){addVideoTile(p.id,p.name,p.id===socket.id?localStream:null,p.id===socket.id);renderPeople();}
function renderPeople(){
  $("peopleCount").textContent=`${room.people.length}/5`; $("peopleList").innerHTML="";
  room.people.forEach(p=>{
    const row=document.createElement("div");row.className="person";
    const label=document.createElement("span");label.textContent=`${p.name}${p.role==="teacher"?" · معلم":""}${p.hand?" · ✋":""}`;
    const status=document.createElement("small");status.textContent=`${p.mic?"🎙️":"🔇"} ${p.camera?"📷":"◼"}`;
    row.append(label,status);
    if(room.role==="teacher"&&p.role!=="teacher"){
      const mute=document.createElement("button");mute.textContent="قطع صدا";mute.onclick=()=>socket.emit("teacher-control",{targetId:p.id,action:"mute"});
      const cam=document.createElement("button");cam.textContent="قطع تصویر";cam.onclick=()=>socket.emit("teacher-control",{targetId:p.id,action:"camera-off"});
      row.append(mute,cam);
    }
    $("peopleList").append(row);
  });
}
function addMessage(m){
  const el=document.createElement("div");el.className="message";
  const b=document.createElement("b");b.textContent=m.name+(m.role==="teacher"?" · معلم":"");
  const t=document.createElement("span");t.textContent=m.text;el.append(b,t);$("messages").append(el);$("messages").scrollTop=$("messages").scrollHeight;
}
$("chatForm").onsubmit=e=>{e.preventDefault();const text=$("chatInput").value.trim();if(text){socket.emit("chat",text);$("chatInput").value="";}};
function updateButtons(){
  $("micBtn").classList.toggle("active",micOn);$("camBtn").classList.toggle("active",camOn);
  $("micBtn").textContent=micOn?"🎙️ میکروفون روشن":"🔇 میکروفون خاموش";
  $("camBtn").textContent=camOn?"📷 دوربین روشن":"🚫 دوربین خاموش";
}
function updatePresence(){socket.emit("presence",{mic:micOn,camera:camOn});}
$("micBtn").onclick=()=>{if(!localStream)return toast("میکروفون در دسترس نیست.");micOn=!micOn;localStream.getAudioTracks().forEach(t=>t.enabled=micOn);updateButtons();updatePresence();};
$("camBtn").onclick=()=>{if(!localStream)return toast("دوربین در دسترس نیست.");camOn=!camOn;localStream.getVideoTracks().forEach(t=>t.enabled=camOn);updateButtons();updatePresence();};
$("handBtn").onclick=()=>{handUp=!handUp;socket.emit("raise-hand",handUp);$("handBtn").classList.toggle("active",handUp);$("handBtn").textContent=handUp?"✋ دست بالا است":"✋ بالا بردن دست";};
$("screenBtn").onclick=async()=>{
  try{
    if(screenStream){screenStream.getTracks().forEach(t=>t.stop());screenStream=null;return;}
    screenStream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
    const track=screenStream.getVideoTracks()[0];
    for(const pc of peers.values()){const sender=pc.getSenders().find(s=>s.track?.kind==="video");if(sender)await sender.replaceTrack(track);else pc.addTrack(track,screenStream);}
    addVideoTile(socket.id,"اشتراک صفحه شما",screenStream,true);
    track.onended=()=>{screenStream=null;for(const pc of peers.values()){const sender=pc.getSenders().find(s=>s.track?.kind==="video");const cam=localStream?.getVideoTracks()[0];if(sender&&cam)sender.replaceTrack(cam);}toast("اشتراک صفحه پایان یافت.");};
  }catch(e){toast("اشتراک صفحه شروع نشد: "+e.message);}
};
$("copyCode").onclick=()=>navigator.clipboard?.writeText(room.code).then(()=>toast("کد کلاس کپی شد."));
$("leaveBtn").onclick=()=>{cleanup();show("home");};
$("endBtn").onclick=()=>{if(confirm("کلاس برای همه پایان یابد؟"))socket.emit("end-class");};
function cleanup(){
  peers.forEach(pc=>pc.close());peers.clear();
  localStream?.getTracks().forEach(t=>t.stop());screenStream?.getTracks().forEach(t=>t.stop());
  localStream=null;screenStream=null;room=null;micOn=camOn=false;
  $("videoGrid").innerHTML="";$("peopleList").innerHTML="";$("messages").innerHTML="";
}
window.addEventListener("beforeunload",cleanup);
