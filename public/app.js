const $ = id => document.getElementById(id);

const state = {
    peer: null,
    localStream: null,
    screenStream: null,
    roomCode: null,
    roomId: null,
    name: null,
    teacher: false,
    joined: false,
    peers: {},
    connections: {},
    calls: {},
    members: {},
    handRaised: false,
    mic: true,
    camera: true
};

function toast(message) {
    const el = $("toast");
    el.textContent = message;
    el.classList.remove("hidden");

    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
        el.classList.add("hidden");
    }, 3500);
}

function setStatus(text, online = false) {
    $("statusText").textContent = text;
    $("statusDot").className = online ? "online" : "offline";
}

function showError(id, message) {
    $(id).textContent = message;
}

function makeCode() {
    return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function roomPeerId(code) {
    return "classora-room-" + code.toLowerCase();
}

function createPeer(id) {
    return new Promise((resolve, reject) => {
        if (!window.Peer) {
            reject(new Error("کتابخانه PeerJS بارگذاری نشده است."));
            return;
        }

        const peer = new Peer(id, {
            debug: 1
        });

        const timeout = setTimeout(() => {
            peer.destroy();
            reject(new Error("اتصال به سرویس ارتباطی طول کشید."));
        }, 20000);

        peer.on("open", () => {
            clearTimeout(timeout);
            resolve(peer);
        });

        peer.on("error", err => {
            clearTimeout(timeout);
            reject(err);
        });
    });
}

async function getMedia() {
    try {
        state.localStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: true
        });
    } catch (error) {
        console.warn("Camera/microphone unavailable:", error);

        try {
            state.localStream = await navigator.mediaDevices.getUserMedia({
                audio: true,
                video: false
            });
        } catch {
            state.localStream = new MediaStream();
            toast("بدون میکروفون و دوربین وارد کلاس می‌شوید.");
        }
    }

    addVideo("local", state.name, state.localStream, true);
}

function addVideo(id, name, stream, local = false) {
    let tile = document.getElementById("tile-" + id);

    if (!tile) {
        tile = document.createElement("div");
        tile.className = "video-tile";
        tile.id = "tile-" + id;

        const video = document.createElement("video");
        video.autoplay = true;
        video.playsInline = true;

        if (local) video.muted = true;

        const label = document.createElement("div");
        label.className = "video-name";
        label.textContent = name;

        tile.append(video, label);
        $("videoGrid").appendChild(tile);
    }

    const video = tile.querySelector("video");

    if (video.srcObject !== stream) {
        video.srcObject = stream;
    }

    video.play().catch(() => {});
}

function removeVideo(id) {
    const tile = document.getElementById("tile-" + id);
    if (tile) tile.remove();
}

function addMessage(name, message) {
    const box = $("messages");

    const div = document.createElement("div");
    div.className = "message";

    const strong = document.createElement("strong");
    strong.textContent = name;

    const content = document.createElement("div");
    content.textContent = message;

    div.append(strong, content);
    box.appendChild(div);

    box.scrollTop = box.scrollHeight;
}

function updatePeople() {
    const box = $("peopleList");
    box.innerHTML = "";

    Object.values(state.members).forEach(member => {
        const div = document.createElement("div");
        div.className = "person";

        const label = document.createElement("span");
        label.textContent = member.name +
            (member.hand ? " ✋" : "");

        const actions = document.createElement("div");

        if (state.teacher && member.id !== state.peer.id) {
            const button = document.createElement("button");
            button.textContent = "درخواست قطع صدا";

            button.onclick = () => {
                sendTo(member.id, {
                    type: "control",
                    action: "mute"
                });
            };

            actions.appendChild(button);
        }

        const role = document.createElement("small");
        role.textContent = member.teacher ? "معلم" : "دانش‌آموز";

        div.append(label, role, actions);
        box.appendChild(div);
    });

    $("peopleCount").textContent =
        Object.keys(state.members).length;
}

function broadcast(data) {
    Object.values(state.connections).forEach(conn => {
        if (conn.open) {
            conn.send(data);
        }
    });
}

function sendTo(id, data) {
    const conn = state.connections[id];

    if (conn && conn.open) {
        conn.send(data);
    }
}

function handleData(conn, data) {
    if (!data || typeof data !== "object") return;

    switch (data.type) {
        case "join":
            if (state.teacher) {
                if (Object.keys(state.members).length >= 5) {
                    conn.send({ type: "full" });
                    conn.close();
                    return;
                }

                state.members[data.id] = {
                    id: data.id,
                    name: data.name,
                    teacher: false,
                    hand: false
                };

                broadcast({
                    type: "roster",
                    members: Object.values(state.members)
                });

                addMessage("سیستم", data.name + " وارد کلاس شد.");
            }
            break;

        case "roster":
            if (!state.teacher) {
                state.members = {};

                data.members.forEach(member => {
                    state.members[member.id] = member;
                });

                updatePeople();
                syncPeers();
            }
            break;

        case "chat":
            addMessage(data.name, data.message);
            break;

        case "hand":
            if (state.members[data.id]) {
                state.members[data.id].hand = data.raised;
                updatePeople();
            }
            break;

        case "control":
            if (data.action === "mute") {
                if (confirm("معلم درخواست کرده میکروفون خود را خاموش کنید. قبول می‌کنید؟")) {
                    state.localStream?.getAudioTracks().forEach(track => {
                        track.enabled = false;
                    });

                    state.mic = false;
                    updateButtons();

                    toast("میکروفون خاموش شد.");
                }
            }
            break;

        case "full":
            toast("ظرفیت کلاس تکمیل است.");
            leaveClass();
            break;

        case "leave":
            delete state.members[data.id];
            removeVideo(data.id);
            updatePeople();
            syncPeers();
            break;
    }
}

function setupConnection(conn) {
    const id = conn.peer;

    if (state.connections[id]) return;

    state.connections[id] = conn;

    conn.on("open", () => {
        conn.send({
            type: "hello",
            id: state.peer.id,
            name: state.name
        });
    });

    conn.on("data", data => handleData(conn, data));

    conn.on("close", () => {
        delete state.connections[id];
        delete state.members[id];
        removeVideo(id);
        delete state.calls[id];

        updatePeople();

        if (state.teacher) {
            broadcast({
                type: "roster",
                members: Object.values(state.members)
            });
        }
    });

    conn.on("error", console.error);
}

function setupCall(call) {
    const id = call.peer;

    if (state.calls[id]) {
        call.close();
        return;
    }

    state.calls[id] = call;

    call.answer(state.localStream);

    call.on("stream", stream => {
        const member = state.members[id];

        addVideo(
            id,
            member?.name || "کاربر",
            stream
        );
    });

    call.on("close", () => {
        removeVideo(id);
        delete state.calls[id];
    });

    call.on("error", console.error);
}

function connectToMember(member) {
    if (!member || member.id === state.peer.id) return;

    if (state.peer.id > member.id) return;

    if (state.connections[member.id] || state.calls[member.id]) return;

    const conn = state.peer.connect(member.id, {
        reliable: true
    });

    setupConnection(conn);

    if (state.localStream && state.localStream.getTracks().length) {
        const call = state.peer.call(
            member.id,
            state.localStream
        );

        if (call) {
            setupOutgoingCall(call, member);
        }
    }
}

function setupOutgoingCall(call, member) {
    const id = member.id;

    state.calls[id] = call;

    call.on("stream", stream => {
        addVideo(id, member.name, stream);
    });

    call.on("close", () => {
        removeVideo(id);
        delete state.calls[id];
    });

    call.on("error", console.error);
}

function syncPeers() {
    Object.values(state.members).forEach(member => {
        connectToMember(member);
    });
}

function setupPeerEvents() {
    state.peer.on("connection", conn => {
        setupConnection(conn);
    });

    state.peer.on("call", call => {
        setupCall(call);
    });

    state.peer.on("error", error => {
        console.error(error);
        toast("خطای ارتباطی: " + error.type);
    });

    state.peer.on("disconnected", () => {
        setStatus("ارتباط قطع شد", false);
    });

    state.peer.on("close", () => {
        setStatus("ارتباط بسته شد", false);
    });
}

async function createClass() {
    showError("createError", "");

    const name = $("teacherName").value.trim();
    const title = $("className").value.trim();
    const subject = $("subject").value.trim();

    if (!name || !title) {
        showError("createError", "نام معلم و کلاس الزامی است.");
        return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
        showError("createError", "برای استفاده از دوربین به HTTPS نیاز دارید.");
        return;
    }

    $("createBtn").disabled = true;

    try {
        state.name = name;
        state.teacher = true;
        state.roomCode = makeCode();
        state.roomId = roomPeerId(state.roomCode);

        await getMedia();

        state.peer = await createPeer(state.roomId);

        setupPeerEvents();

        state.members[state.peer.id] = {
            id: state.peer.id,
            name: state.name,
            teacher: true,
            hand: false
        };

        openRoom(title, subject);

        toast("کلاس ساخته شد.");

    } catch (error) {
        console.error(error);
        showError("createError", "ساخت کلاس ناموفق بود: " + error.message);
        cleanupMedia();
    } finally {
        $("createBtn").disabled = false;
    }
}

async function joinClass() {
    showError("joinError", "");

    const name = $("studentName").value.trim();
    const code = $("classCode").value.trim().toUpperCase();

    if (!name || !code) {
        showError("joinError", "نام و کد کلاس را وارد کنید.");
        return;
    }

    if (!/^[A-Z0-9]{6}$/.test(code)) {
        showError("joinError", "کد کلاس معتبر نیست.");
        return;
    }

    $("joinBtn").disabled = true;

    try {
        state.name = name;
        state.teacher = false;
        state.roomCode = code;
        state.roomId = roomPeerId(code);

        await getMedia();

        const id = "classora-user-" +
            Math.random().toString(36).slice(2, 12);

        state.peer = await createPeer(id);

        setupPeerEvents();

        const teacherConn = state.peer.connect(
            state.roomId,
            { reliable: true }
        );

        setupConnection(teacherConn);

        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error("معلم پاسخ نمی‌دهد یا کلاس وجود ندارد."));
            }, 15000);

            teacherConn.on("open", () => {
                teacherConn.send({
                    type: "join",
                    id: state.peer.id,
                    name: state.name
                });
            });

            teacherConn.on("data", data => {
                if (data.type === "full") {
                    clearTimeout(timeout);
                    reject(new Error("ظرفیت کلاس تکمیل است."));
                }

                if (data.type === "roster") {
                    clearTimeout(timeout);

                    data.members.forEach(member => {
                        state.members[member.id] = member;
                    });

                    resolve();
                }
            });
        });

        openRoom("کلاس " + code, "کلاس آنلاین");

        syncPeers();

        toast("با موفقیت وارد کلاس شدید.");

    } catch (error) {
        console.error(error);
        showError("joinError", error.message);
        cleanupMedia();
    } finally {
        $("joinBtn").disabled = false;
    }
}

function openRoom(title, subject) {
    state.joined = true;

    $("home").classList.add("hidden");
    $("classroom").classList.remove("hidden");

    $("roomTitle").textContent = title;
    $("roomInfo").textContent = subject;
    $("visibleCode").textContent = state.roomCode;

    $("endBtn").classList.toggle("hidden", !state.teacher);

    $("roomMeta").textContent = subject;

    setStatus("متصل", true);

    updatePeople();
    updateButtons();
}

function updateButtons() {
    $("micBtn").classList.toggle("off", !state.mic);
    $("camBtn").classList.toggle("off", !state.camera);

    $("micBtn").textContent =
        state.mic ? "🎙️ میکروفون روشن" : "🔇 میکروفون خاموش";

    $("camBtn").textContent =
        state.camera ? "📷 دوربین روشن" : "🚫 دوربین خاموش";
}

function toggleMic() {
    state.mic = !state.mic;

    state.localStream?.getAudioTracks().forEach(track => {
        track.enabled = state.mic;
    });

    updateButtons();
}

function toggleCamera() {
    state.camera = !state.camera;

    state.localStream?.getVideoTracks().forEach(track => {
        track.enabled = state.camera;
    });

    updateButtons();
}

async function toggleScreen() {
    if (state.screenStream) {
        stopScreen();
        return;
    }

    try {
        state.screenStream =
            await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio: false
            });

        const track = state.screenStream.getVideoTracks()[0];

        Object.values(state.calls).forEach(call => {
            const sender = call.peerConnection
                ?.getSenders()
                .find(s => s.track?.kind === "video");

            if (sender) sender.replaceTrack(track);
        });

        $("screenBtn").textContent = "توقف اشتراک صفحه";

        track.onended = stopScreen;

        const video = document.querySelector("#tile-local video");

        if (video) {
            video.srcObject = state.screenStream;
        }

    } catch (error) {
        toast("اشتراک صفحه لغو شد.");
    }
}

function stopScreen() {
    if (!state.screenStream) return;

    state.screenStream.getTracks().forEach(track => track.stop());
    state.screenStream = null;

    const cameraTrack = state.localStream?.getVideoTracks()[0];

    if (cameraTrack) {
        Object.values(state.calls).forEach(call => {
            const sender = call.peerConnection
                ?.getSenders()
                .find(s => s.track?.kind === "video");

            if (sender) sender.replaceTrack(cameraTrack);
        });
    }

    const video = document.querySelector("#tile-local video");

    if (video && state.localStream) {
        video.srcObject = state.localStream;
    }

    $("screenBtn").textContent = "🖥️ اشتراک صفحه";
}

function toggleHand() {
    state.handRaised = !state.handRaised;

    broadcast({
        type: "hand",
        id: state.peer.id,
        raised: state.handRaised
    });

    if (state.members[state.peer.id]) {
        state.members[state.peer.id].hand = state.handRaised;
    }

    updatePeople();

    $("handBtn").textContent =
        state.handRaised ? "✋ پایین آوردن دست" : "✋ بالا بردن دست";
}

function sendChat(event) {
    event.preventDefault();

    const message = $("chatInput").value.trim();

    if (!message) return;

    const data = {
        type: "chat",
        name: state.name,
        message
    };

    addMessage(state.name, message);
    broadcast(data);

    $("chatInput").value = "";
}

function cleanupMedia() {
    stopScreen();

    if (state.localStream) {
        state.localStream.getTracks().forEach(track => track.stop());
        state.localStream = null;
    }
}

function leaveClass() {
    if (!state.joined) return;

    if (!state.teacher) {
        sendTo(state.roomId, {
            type: "leave",
            id: state.peer.id
        });
    }

    Object.values(state.connections).forEach(conn => conn.close());
    Object.values(state.calls).forEach(call => call.close());

    cleanupMedia();

    if (state.peer) {
        state.peer.destroy();
    }

    state.peer = null;
    state.connections = {};
    state.calls = {};
    state.members = {};
    state.joined = false;

    $("videoGrid").innerHTML = "";
    $("peopleList").innerHTML = "";
    $("messages").innerHTML = "";

    $("classroom").classList.add("hidden");
    $("home").classList.remove("hidden");

    setStatus("آماده اتصال", false);
}

function endClass() {
    if (!state.teacher) return;

    if (!confirm("آیا می‌خواهید کلاس را برای همه پایان دهید؟")) {
        return;
    }

    broadcast({
        type: "chat",
        name: "سیستم",
        message: "معلم کلاس را پایان داد."
    });

    broadcast({
        type: "end"
    });

    leaveClass();
}

$("createBtn").onclick = createClass;
$("joinBtn").onclick = joinClass;

$("micBtn").onclick = toggleMic;
$("camBtn").onclick = toggleCamera;
$("screenBtn").onclick = toggleScreen;
$("handBtn").onclick = toggleHand;

$("leaveBtn").onclick = leaveClass;
$("endBtn").onclick = endClass;

$("chatForm").onsubmit = sendChat;

$("copyCode").onclick = async () => {
    await navigator.clipboard.writeText(state.roomCode);
    toast("کد کلاس کپی شد.");
};

setStatus("آماده اتصال", false);
