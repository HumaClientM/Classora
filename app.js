"use strict";

const $ = id => document.getElementById(id);

const state = {
  peer: null,
  role: null,
  roomId: null,
  roomCode: null,
  name: null,
  subject: null,
  localStream: null,
  screenStream: null,
  members: {},
  connections: {},
  calls: {},
  seenMessages: new Set(),
  isLeaving: false,
  micEnabled: true,
  cameraEnabled: true,
  handRaised: false
};

const MAX_PEOPLE = 5;

function toast(message) {
  const box = $("toast");
  box.textContent = message;
  box.classList.remove("hidden");

  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => box.classList.add("hidden"), 3000);
}

function showHomeMessage(message) {
  const box = $("homeMessage");
  box.textContent = message;
  box.classList.remove("hidden");
}

function setConnectionStatus(message) {
  $("connectionStatus").textContent = message;
}

function showPage(name) {
  document.querySelectorAll(".page").forEach(page => {
    page.classList.remove("active");
  });

  $(name + "Page").classList.add("active");

  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.toggle("active", button.dataset.page === name);
  });
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = label;
  } else {
    button.textContent = button.dataset.originalText || label;
  }
}

function randomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let result = "";

  for (let i = 0; i < 6; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }

  return result;
}

function teacherPeerId(code) {
  return "classora-room-" + code.toLowerCase();
}

function userPeerId() {
  return "classora-user-" +
    Math.random().toString(36).slice(2, 12) +
    "-" + Date.now().toString(36);
}

function cleanName(value) {
  return String(value || "").trim().slice(0, 30);
}

async function getMedia() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("مرورگر یا اتصال امن از دوربین پشتیبانی نمی‌کند.");
  }

  return navigator.mediaDevices.getUserMedia({
    audio: true,
    video: {
      width: { ideal: 640 },
      height: { ideal: 360 },
      frameRate: { ideal: 20, max: 24 }
    }
  });
}

function createPeer(id) {
  return new Promise((resolve, reject) => {
    if (!window.Peer) {
      reject(new Error("کتابخانه ارتباطی بارگذاری نشده است."));
      return;
    }

    const peer = new Peer(id, {
      debug: 0
    });

    const timeout = setTimeout(() => {
      peer.destroy();
      reject(new Error("اتصال به سرویس ارتباطی زمان‌بر شد."));
    }, 20000);

    peer.on("open", () => {
      clearTimeout(timeout);
      resolve(peer);
    });

    peer.on("error", error => {
      clearTimeout(timeout);
      reject(error);
    });

    peer.on("disconnected", () => {
      setConnectionStatus("ارتباط با سرویس سیگنالینگ قطع شد");
    });

    peer.on("close", () => {
      setConnectionStatus("ارتباط بسته شد");
    });
  });
}

function createLocalVideo() {
  addVideoTile(state.peer.id, state.name, state.localStream, true);
}

function addVideoTile(id, name, stream, muted = false) {
  let tile = document.querySelector(`[data-peer="${id}"]`);

  if (!tile) {
    $("emptyVideo")?.remove();

    tile = document.createElement("div");
    tile.className = "video-tile";
    tile.dataset.peer = id;

    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = muted;

    const label = document.createElement("div");
    label.className = "video-name";

    tile.append(video, label);
    $("videoGrid").appendChild(tile);
  }

  tile.querySelector("video").srcObject = stream;
  tile.querySelector(".video-name").textContent = name;
}

function removeVideo(id) {
  document.querySelector(`[data-peer="${id}"]`)?.remove();

  if (!$("videoGrid").querySelector(".video-tile")) {
    const empty = document.createElement("div");
    empty.id = "emptyVideo";
    empty.className = "video-placeholder";
    empty.innerHTML = `
      <div class="placeholder-icon">▣</div>
      <h3>در انتظار اتصال</h3>
      <p>با ورود افراد، تصویر آن‌ها اینجا نمایش داده می‌شود.</p>
    `;
    $("videoGrid").appendChild(empty);
  }
}

function setupConnection(conn) {
  const id = conn.peer;

  if (state.connections[id] === conn) return;

  if (state.connections[id]) {
    try {
      state.connections[id].close();
    } catch {}
  }

  state.connections[id] = conn;

  conn.on("open", () => {
    if (state.role === "student") {
      sendToTeacher({
        type: "join",
        id: state.peer.id,
        name: state.name
      });
    }
  });

  conn.on("data", data => handleData(data, id));

  conn.on("close", () => {
    if (state.connections[id] === conn) {
      delete state.connections[id];
    }

    if (state.role === "teacher") {
      delete state.members[id];
      delete state.calls[id];
      removeVideo(id);
      updatePeople();
      publishRoster();
      syncPeers();
    }
  });

  conn.on("error", () => {
    toast("ارتباط با یکی از شرکت‌کنندگان دچار مشکل شد.");
  });
}

function sendTo(id, data) {
  const conn = state.connections[id];

  if (conn?.open) {
    conn.send(data);
    return true;
  }

  return false;
}

function sendToTeacher(data) {
  return sendTo(state.roomId, data);
}

function broadcast(data, exceptId = null) {
  for (const [id, conn] of Object.entries(state.connections)) {
    if (id !== exceptId && conn.open) {
      conn.send(data);
    }
  }
}

function relay(data, senderId) {
  if (state.role === "teacher") {
    broadcast(data, senderId);
  } else {
    sendToTeacher({
      type: "relay",
      payload: data,
      senderId
    });
  }
}

function publishRoster() {
  if (state.role !== "teacher") return;

  broadcast({
    type: "roster",
    members: Object.values(state.members)
  });
}

function setupCall(call) {
  const id = call.peer;

  if (state.calls[id] === call) return;

  state.calls[id] = call;

  if (state.localStream) {
    call.answer(state.localStream);
  } else {
    call.answer();
  }

  call.on("stream", stream => {
    const member = state.members[id];

    addVideoTile(
      id,
      member?.name || "شرکت‌کننده",
      stream
    );
  });

  call.on("close", () => {
    if (state.calls[id] === call) {
      delete state.calls[id];
    }
    removeVideo(id);
  });

  call.on("error", () => {
    toast("خطا در دریافت تصویر یکی از کاربران.");
  });
}

function connectToMember(member) {
  if (!member || member.id === state.peer.id) return;
  if (state.calls[member.id]) return;

  // انتخاب یک طرف برای جلوگیری از تماس‌های تکراری
  if (state.peer.id.localeCompare(member.id) > 0) return;

  const conn = state.connections[member.id];

  if (!conn) {
    const dataConn = state.peer.connect(member.id, {
      reliable: true
    });
    setupConnection(dataConn);
  }

  if (!state.localStream) return;

  const call = state.peer.call(member.id, state.localStream);
  if (call) setupCall(call);
}

function syncPeers() {
  Object.values(state.members).forEach(connectToMember);
}

function addChatMessage(name, message, system = false) {
  const box = $("chatMessages");

  box.querySelector(".empty-state")?.remove();

  const item = document.createElement("div");
  item.className = "chat-message";

  if (!system) {
    const title = document.createElement("strong");
    title.textContent = name;
    item.appendChild(title);
  }

  const content = document.createElement("div");
  content.textContent = message;

  item.appendChild(content);
  box.appendChild(item);
  box.scrollTop = box.scrollHeight;
}

function updatePeople() {
  const list = $("peopleList");
  list.replaceChildren();

  const members = Object.values(state.members);

  $("peopleCount").textContent = `${members.length} / ${MAX_PEOPLE}`;

  if (!members.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "هنوز کسی وارد نشده است.";
    list.appendChild(empty);
    return;
  }

  members.forEach(member => {
    const row = document.createElement("div");
    row.className = "person-row";

    const info = document.createElement("div");
    info.className = "person-name";

    const avatar = document.createElement("div");
    avatar.className = "person-avatar";
    avatar.textContent = member.name.charAt(0) || "?";

    const name = document.createElement("span");
    name.textContent = member.name +
      (member.id === state.peer.id ? " (شما)" : "");

    info.append(avatar, name);
    row.appendChild(info);

    if (member.id === state.roomId) {
      const badge = document.createElement("span");
      badge.textContent = "معلم";
      badge.style.color = "#60a5fa";
      row.appendChild(badge);
    } else if (state.role === "teacher") {
      const actions = document.createElement("div");
      actions.className = "person-actions";

      const mute = document.createElement("button");
      mute.textContent = "درخواست قطع صدا";
      mute.addEventListener("click", () => {
        sendTo(member.id, { type: "control", action: "mute" });
        toast("درخواست برای کاربر ارسال شد.");
      });

      actions.appendChild(mute);
      row.appendChild(actions);
    }

    list.appendChild(row);
  });
}

function openRoom(subject, code) {
  $("classTitle").textContent = subject;
  $("classCodeDisplay").textContent = "کد کلاس: " + code;

  $("teacherControls").classList.toggle(
    "hidden",
    state.role !== "teacher"
  );

  ["micBtn", "cameraBtn", "screenBtn", "handBtn"].forEach(id => {
    $(id).disabled = false;
  });

  showPage("class");
  updatePeople();
  setConnectionStatus("متصل به کلاس");
}

function handleData(data, senderId) {
  if (!data || typeof data !== "object") return;

  switch (data.type) {
    case "join": {
      if (state.role !== "teacher") return;

      if (
        Object.keys(state.members).length >= MAX_PEOPLE ||
        state.members[data.id]
      ) {
        sendTo(data.id, { type: "room-full" });
        return;
      }

      state.members[data.id] = {
        id: data.id,
        name: cleanName(data.name) || "دانش‌آموز"
      };

      addChatMessage(
        "Classora",
        `${state.members[data.id].name} وارد کلاس شد.`,
        true
      );

      updatePeople();
      publishRoster();
      syncPeers();
      break;
    }

    case "roster": {
      if (state.role !== "student") return;

      state.members = {};

      data.members.forEach(member => {
        state.members[member.id] = member;
      });

      updatePeople();
      syncPeers();
      break;
    }

    case "relay": {
      if (state.role !== "teacher") return;

      const payload = data.payload;
      if (!payload?.id || state.seenMessages.has(payload.id)) return;

      state.seenMessages.add(payload.id);

      if (payload.type === "chat") {
        addChatMessage(payload.name, payload.message);
      }

      if (payload.type === "hand") {
        addChatMessage("Classora", `${payload.name} دست خود را بالا برد.`, true);
      }

      broadcast(payload, senderId);
      break;
    }

    case "chat": {
      if (!data.id || state.seenMessages.has(data.id)) return;

      state.seenMessages.add(data.id);
      addChatMessage(data.name, data.message);
      relay(data, senderId);
      break;
    }

    case "hand": {
      if (!data.id || state.seenMessages.has(data.id)) return;

      state.seenMessages.add(data.id);
      addChatMessage("Classora", `${data.name} دست خود را بالا برد.`, true);
      relay(data, senderId);
      break;
    }

    case "leave": {
      if (state.role !== "teacher") return;

      const member = state.members[data.id];
      delete state.members[data.id];

      removeVideo(data.id);

      if (member) {
        addChatMessage("Classora", `${member.name} از کلاس خارج شد.`, true);
      }

      updatePeople();
      publishRoster();
      syncPeers();
      break;
    }

    case "control": {
      if (data.action === "mute" && state.localStream) {
        const track = state.localStream.getAudioTracks()[0];

        if (track) {
          track.enabled = false;
          state.micEnabled = false;
          $("micBtn").textContent = "🔇 میکروفون خاموش";
          toast("معلم درخواست قطع میکروفون داده است.");
        }
      }
      break;
    }

    case "room-full":
      toast("ظرفیت کلاس تکمیل است.");
      leaveClass(false);
      break;

    case "end":
      toast("معلم کلاس را به پایان رساند.");
      leaveClass(false);
      break;
  }
}

async function createRoom() {
  const button = $("createRoomBtn");
  const name = cleanName($("teacherName").value);
  const subject = $("classSubject").value.trim().slice(0, 50);

  if (!name || !subject) {
    showHomeMessage("نام معلم و موضوع کلاس را وارد کن.");
    return;
  }

  setBusy(button, true, "در حال ساخت کلاس...");

  try {
    state.role = "teacher";
    state.name = name;
    state.subject = subject;

    state.localStream = await getMedia();

    createPeerId:
    {
      const code = randomCode();
      state.roomCode = code;
      state.roomId = teacherPeerId(code);
    }

    state.peer = await createPeer(state.roomId);

    state.members = {
      [state.peer.id]: {
        id: state.peer.id,
        name,
        role: "teacher"
      }
    };

    state.peer.on("connection", setupConnection);
    state.peer.on("call", setupCall);

    createLocalVideo();
    openRoom(subject, state.roomCode);

    addChatMessage("Classora", "کلاس با موفقیت ایجاد شد.", true);
    toast("کلاس ساخته شد.");

  } catch (error) {
    console.error(error);
    await leaveClass(false);
    showHomeMessage("ساخت کلاس ناموفق بود: " + error.message);
  } finally {
    setBusy(button, false, "ساخت کلاس");
  }
}

async function joinRoom() {
  const button = $("joinRoomBtn");
  const name = cleanName($("studentName").value);
  const code = $("roomCodeInput").value.trim().toUpperCase();

  if (!name || !/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    showHomeMessage("نام و کد معتبر شش‌رقمی کلاس را وارد کن.");
    return;
  }

  setBusy(button, true, "در حال ورود...");

  try {
    state.role = "student";
    state.name = name;
    state.roomCode = code;
    state.roomId = teacherPeerId(code);

    state.localStream = await getMedia();

    state.peer = await createPeer(userPeerId());

    state.peer.on("connection", setupConnection);
    state.peer.on("call", setupCall);

    createLocalVideo();

    const conn = state.peer.connect(state.roomId, {
      reliable: true
    });

    setupConnection(conn);

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("پاسخی از کلاس دریافت نشد."));
      }, 15000);

      conn.on("data", data => {
        if (data?.type === "roster") {
          clearTimeout(timeout);
          state.members = {};

          data.members.forEach(member => {
            state.members[member.id] = member;
          });

          resolve();
        }

        if (data?.type === "room-full") {
          clearTimeout(timeout);
          reject(new Error("ظرفیت کلاس تکمیل است."));
        }
      });
    });

    openRoom("کلاس آنلاین", code);
    addChatMessage("Classora", "به کلاس خوش آمدی.", true);
    toast("با موفقیت وارد کلاس شد.");

    syncPeers();

  } catch (error) {
    console.error(error);
    await leaveClass(false);
    showHomeMessage("ورود به کلاس ناموفق بود: " + error.message);
  } finally {
    setBusy(button, false, "ورود به کلاس");
  }
}

function messageId() {
  return state.peer.id + "-" + Date.now() + "-" +
    Math.random().toString(36).slice(2, 7);
}

function sendChat(event) {
  event.preventDefault();

  const input = $("chatInput");
  const message = input.value.trim();

  if (!message || !state.peer) return;

  const data = {
    type: "chat",
    id: messageId(),
    name: state.name,
    message
  };

  input.value = "";

  state.seenMessages.add(data.id);
  addChatMessage(data.name, data.message);
  relay(data, state.peer.id);
}

function toggleMic() {
  if (!state.localStream) return;

  state.micEnabled = !state.micEnabled;

  state.localStream.getAudioTracks().forEach(track => {
    track.enabled = state.micEnabled;
  });

  $("micBtn").textContent = state.micEnabled
    ? "🎙️ میکروفون"
    : "🔇 میکروفون خاموش";
}

function toggleCamera() {
  if (!state.localStream) return;

  state.cameraEnabled = !state.cameraEnabled;

  state.localStream.getVideoTracks().forEach(track => {
    track.enabled = state.cameraEnabled;
  });

  $("cameraBtn").textContent = state.cameraEnabled
    ? "📷 دوربین"
    : "🚫 دوربین خاموش";
}

async function toggleScreen() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    toast("اشتراک صفحه در این مرورگر پشتیبانی نمی‌شود.");
    return;
  }

  try {
    if (state.screenStream) {
      stopScreen();
      return;
    }

    state.screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false
    });

    const screenTrack = state.screenStream.getVideoTracks()[0];

    for (const call of Object.values(state.calls)) {
      const sender = call.peerConnection
        ?.getSenders()
        .find(item => item.track?.kind === "video");

      if (sender) await sender.replaceTrack(screenTrack);
    }

    addVideoTile(
      state.peer.id,
      state.name + " (اشتراک صفحه)",
      state.screenStream,
      true
    );

    screenTrack.onended = stopScreen;

    $("screenBtn").textContent = "⏹ توقف اشتراک";
  } catch (error) {
    console.error(error);
    toast("اشتراک صفحه شروع نشد.");
  }
}

async function stopScreen() {
  if (!state.screenStream) return;

  const old = state.screenStream;
  state.screenStream = null;

  old.getTracks().forEach(track => track.stop());

  const cameraTrack = state.localStream?.getVideoTracks()[0];

  for (const call of Object.values(state.calls)) {
    const sender = call.peerConnection
      ?.getSenders()
      .find(item => item.track?.kind === "video");

    if (sender && cameraTrack) {
      await sender.replaceTrack(cameraTrack);
    }
  }

  if (state.localStream) {
    addVideoTile(state.peer.id, state.name, state.localStream, true);
  }

  $("screenBtn").textContent = "🖥️ اشتراک صفحه";
}

function toggleHand() {
  state.handRaised = !state.handRaised;

  $("handBtn").textContent = state.handRaised
    ? "✋ دست بالا است"
    : "✋ بالا بردن دست";

  if (!state.handRaised) return;

  const data = {
    type: "hand",
    id: messageId(),
    name: state.name
  };

  state.seenMessages.add(data.id);

  addChatMessage("Classora", "دست خود را بالا بردی.", true);
  relay(data, state.peer.id);
}

async function leaveClass(notify = true) {
  if (state.isLeaving) return;
  state.isLeaving = true;

  try {
    if (notify && state.role === "student") {
      sendToTeacher({
        type: "leave",
        id: state.peer?.id
      });
    }

    if (notify && state.role === "teacher") {
      broadcast({ type: "end" });
    }

    if (state.screenStream) {
      state.screenStream.getTracks().forEach(track => track.stop());
    }

    Object.values(state.calls).forEach(call => {
      try { call.close(); } catch {}
    });

    Object.values(state.connections).forEach(conn => {
      try { conn.close(); } catch {}
    });

    if (state.localStream) {
      state.localStream.getTracks().forEach(track => track.stop());
    }

    if (state.peer && !state.peer.destroyed) {
      state.peer.destroy();
    }
  } catch (error) {
    console.error(error);
  }

  Object.assign(state, {
    peer: null,
    role: null,
    roomId: null,
    roomCode: null,
    name: null,
    subject: null,
    localStream: null,
    screenStream: null,
    members: {},
    connections: {},
    calls: {},
    seenMessages: new Set(),
    micEnabled: true,
    cameraEnabled: true,
    handRaised: false
  });

  $("videoGrid").replaceChildren();
  $("chatMessages").replaceChildren();
  $("peopleList").replaceChildren();

  $("peopleCount").textContent = "۰ / ۵";
  $("teacherControls").classList.add("hidden");

  ["micBtn", "cameraBtn", "screenBtn", "handBtn"].forEach(id => {
    $(id).disabled = true;
  });

  $("micBtn").textContent = "🎙️ میکروفون";
  $("cameraBtn").textContent = "📷 دوربین";
  $("screenBtn").textContent = "🖥️ اشتراک صفحه";
  $("handBtn").textContent = "✋ بالا بردن دست";

  setConnectionStatus("آماده اتصال");
  showPage("home");

  state.isLeaving = false;
}

function endClass() {
  if (state.role !== "teacher") return;

  if (!confirm("آیا مطمئنی می‌خواهی کلاس را برای همه تمام کنی؟")) {
    return;
  }

  leaveClass(true);
  toast("کلاس پایان یافت.");
}

async function copyCode() {
  if (!state.roomCode) return;

  try {
    await navigator.clipboard.writeText(state.roomCode);
    toast("کد کلاس کپی شد.");
  } catch {
    toast("کپی خودکار ممکن نیست؛ کد را دستی کپی کن.");
  }
}

/* Navigation */
document.querySelectorAll(".nav-item").forEach(button => {
  button.addEventListener("click", () => {
    if (button.dataset.page === "class" && !state.peer) {
      toast("ابتدا وارد یک کلاس شو.");
      return;
    }

    showPage(button.dataset.page);
  });
});

/* Tabs */
document.querySelectorAll(".panel-tab").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".panel-tab").forEach(tab => {
      tab.classList.remove("active");
    });

    button.classList.add("active");

    $("peoplePanel").classList.toggle(
      "active",
      button.dataset.tab === "people"
    );

    $("chatPanel").classList.toggle(
      "active",
      button.dataset.tab === "chat"
    );
  });
});

/* Main events */
$("createRoomBtn").addEventListener("click", createRoom);
$("joinRoomBtn").addEventListener("click", joinRoom);
$("copyCodeBtn").addEventListener("click", copyCode);
$("chatForm").addEventListener("submit", sendChat);

$("micBtn").addEventListener("click", toggleMic);
$("cameraBtn").addEventListener("click", toggleCamera);
$("screenBtn").addEventListener("click", toggleScreen);
$("handBtn").addEventListener("click", toggleHand);

$("leaveBtn").addEventListener("click", () => leaveClass(true));
$("endClassBtn").addEventListener("click", endClass);

$("roomCodeInput").addEventListener("input", event => {
  event.target.value = event.target.value
    .toUpperCase()
    .replace(/[^A-HJ-NP-Z2-9]/g, "")
    .slice(0, 6);
});

window.addEventListener("beforeunload", () => {
  try {
    if (state.role === "student") {
      sendToTeacher({
        type: "leave",
        id: state.peer?.id
      });
    }

    state.localStream?.getTracks().forEach(track => track.stop());
    state.screenStream?.getTracks().forEach(track => track.stop());
    state.peer?.destroy();
  } catch {}
});

setConnectionStatus("آماده اتصال");
