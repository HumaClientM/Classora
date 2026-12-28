// ==========================================
// SOCKET.IO
// ==========================================

const socket = io(window.location.origin, {
    transports: ["polling", "websocket"],
    upgrade: true,
    rememberUpgrade: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 60000
});

socket.on("connect", () => {
    console.log("Classora connected:", socket.id);
});

socket.on("connect_error", error => {
    console.error("Connection error:", error.message);
    toast("اتصال به سرور برقرار نشد.");
});

socket.on("disconnect", reason => {
    console.warn("Classora disconnected:", reason);

    if (room) {
        cleanup();
        show("home");
        toast("اتصال قطع شد. برای ورود دوباره به کلاس تلاش کنید.");
    }
});

// ==========================================
// GLOBAL STATE
// ==========================================

const $ = id => document.getElementById(id);

const panels = [
    "home",
    "createPanel",
    "joinPanel",
    "classroom"
];

let room = null;
let localStream = null;
let screenStream = null;

let micOn = false;
let camOn = false;
let handUp = false;

const peers = new Map();
const pendingCandidates = new Map();
const screenSenders = new Map();

const rtcConfig = {
    iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" }
    ]
};

// ==========================================
// UI HELPERS
// ==========================================

function show(id) {
    panels.forEach(panel => {
        $(panel).classList.toggle("hidden", panel !== id);
    });
}

function toast(text) {
    $("toast").textContent = text;
    $("toast").classList.add("show");

    setTimeout(() => {
        $("toast").classList.remove("show");
    }, 2600);
}

// ==========================================
// NAVIGATION
// ==========================================

$("showCreate").onclick = () => show("createPanel");
$("showJoin").onclick = () => show("joinPanel");

document.querySelectorAll("[data-back]").forEach(button => {
    button.onclick = () => show("home");
});

// ==========================================
// CREATE CLASS
// ==========================================

$("createBtn").onclick = () => {

    if (!socket.connected) {
        toast("اتصال به سرور برقرار نیست.");
        return;
    }

    socket.emit(
        "create-class",
        {
            className: $("className").value,
            subject: $("subject").value
        },
        handleJoinResult
    );
};

// ==========================================
// JOIN CLASS
// ==========================================

$("joinBtn").onclick = () => {

    if (!socket.connected) {
        toast("اتصال به سرور برقرار نیست.");
        return;
    }

    socket.emit(
        "join-class",
        {
            code: $("roomCode").value,
            name: $("studentName").value
        },
        handleJoinResult
    );
};

// ==========================================
// JOIN RESULT
// ==========================================

function handleJoinResult(result) {

    if (!result?.ok) {
        $("createError").textContent = result?.error || "";
        $("joinError").textContent = result?.error || "";
        return;
    }

    $("createError").textContent = "";
    $("joinError").textContent = "";

    room = result;

    $("roomTitle").textContent = result.name;
    $("roomMeta").textContent = result.subject || "کلاس آنلاین";
    $("visibleCode").textContent = result.code;

    $("endBtn").classList.toggle(
        "hidden",
        result.role !== "teacher"
    );

    $("videoGrid").innerHTML = "";
    $("messages").innerHTML = "";

    pendingCandidates.clear();

    result.people.forEach(addPersonTile);
    result.messages.forEach(addMessage);

    show("classroom");

    connectMedia().then(() => {

        if (!room) return;

        result.people
            .filter(person => person.id !== socket.id)
            .forEach(person => {
                createPeer(person.id, true);
            });

    });
}

// ==========================================
// MEDIA
// ==========================================

async function connectMedia() {

    try {

        if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error("Media devices unavailable");
        }

        localStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: true
        });

    } catch (error) {

        try {

            localStream = await navigator.mediaDevices.getUserMedia({
                audio: true,
                video: false
            });

            toast("دوربین در دسترس نیست؛ تماس صوتی فعال است.");

        } catch {

            localStream = null;

            toast(
                "مجوز میکروفون و دوربین داده نشد. می‌توانید از چت استفاده کنید."
            );
        }
    }

    if (!room) return;

    if (localStream) {

        micOn = localStream.getAudioTracks().some(track => track.enabled);
        camOn = localStream.getVideoTracks().some(track => track.enabled);

        addVideoTile(
            socket.id,
            "شما",
            localStream,
            true
        );

        // Attach tracks to peers that may have connected
        // before media permission was granted.

        for (const [id, pc] of peers) {

            const added = attachLocalTracks(pc);

            if (added) {
                renegotiatePeer(id, pc);
            }
        }
    }

    updateButtons();
    updatePresence();
}

// ==========================================
// VIDEO TILES
// ==========================================

function addVideoTile(id, name, stream, isSelf = false) {

    let card = document.querySelector(`[data-peer="${id}"]`);

    if (!card) {

        card = document.createElement("div");
        card.className = "video-card";
        card.dataset.peer = id;

        card.innerHTML = `
            <div class="avatar">●</div>
            <span class="name"></span>
        `;

        $("videoGrid").append(card);
    }

    card.querySelector(".name").textContent =
        name + (isSelf ? " (شما)" : "");

    let video = card.querySelector("video");

    if (stream) {

        if (!video) {

            video = document.createElement("video");

            video.autoplay = true;
            video.playsInline = true;
            video.muted = isSelf;

            card.append(video);
        }

        video.srcObject = stream;
        video.play().catch(() => {});

        card.querySelector(".avatar").classList.add("hidden");
    }
}

function removeTile(id) {
    document.querySelector(`[data-peer="${id}"]`)?.remove();
}

// ==========================================
// WEBRTC HELPERS
// ==========================================

function attachLocalTracks(pc) {

    if (!localStream) return false;

    let added = false;

    for (const track of localStream.getTracks()) {

        const exists = pc.getSenders().some(
            sender => sender.track?.kind === track.kind
        );

        if (!exists) {
            pc.addTrack(track, localStream);
            added = true;
        }
    }

    return added;
}

function createPeer(id, initiator) {

    if (!room || id === socket.id) return null;

    if (peers.has(id)) {
        return peers.get(id);
    }

    const pc = new RTCPeerConnection(rtcConfig);

    peers.set(id, pc);

    attachLocalTracks(pc);

    pc.onicecandidate = event => {

        if (event.candidate && room) {

            socket.emit("signal", {
                to: id,
                data: {
                    candidate: event.candidate
                }
            });
        }
    };

    pc.ontrack = event => {

        const stream = event.streams[0];

        if (stream) {
            addVideoTile(id, peerName(id), stream);
        }
    };

    pc.onconnectionstatechange = () => {

        console.log(
            "Peer connection:",
            id,
            pc.connectionState
        );

        if (pc.connectionState === "failed") {

            pc.close();

            peers.delete(id);
            pendingCandidates.delete(id);

            removeTile(id);
        }
    };

    pc.oniceconnectionstatechange = () => {

        console.log(
            "ICE connection:",
            id,
            pc.iceConnectionState
        );
    };

    if (initiator) {
        createOffer(id, pc);
    }

    return pc;
}

// ==========================================
// CREATE OFFER
// ==========================================

async function createOffer(id, pc) {

    try {

        const offer = await pc.createOffer();

        await pc.setLocalDescription(offer);

        socket.emit("signal", {
            to: id,
            data: {
                description: pc.localDescription
            }
        });

    } catch (error) {

        console.error("Offer error:", error);
    }
}

// ==========================================
// RENEGOTIATION
// ==========================================

async function renegotiatePeer(id, pc) {

    try {

        if (pc.signalingState !== "stable") {
            return;
        }

        const offer = await pc.createOffer();

        await pc.setLocalDescription(offer);

        socket.emit("signal", {
            to: id,
            data: {
                description: pc.localDescription
            }
        });

    } catch (error) {

        console.error("Renegotiation error:", error);
    }
}

// ==========================================
// ICE CANDIDATE QUEUE
// ==========================================

async function addCandidate(id, pc, candidate) {

    try {

        if (!pc.remoteDescription) {

            if (!pendingCandidates.has(id)) {
                pendingCandidates.set(id, []);
            }

            pendingCandidates.get(id).push(candidate);

            return;
        }

        await pc.addIceCandidate(candidate);

    } catch (error) {

        console.error("ICE candidate error:", error);
    }
}

async function flushCandidates(id, pc) {

    const candidates = pendingCandidates.get(id) || [];

    pendingCandidates.delete(id);

    for (const candidate of candidates) {

        try {
            await pc.addIceCandidate(candidate);
        } catch (error) {
            console.error("Queued ICE error:", error);
        }
    }
}

// ==========================================
// SIGNALING
// ==========================================

socket.on("signal", async ({ from, data }) => {

    if (!room) return;

    const pc = createPeer(from, false);

    if (!pc) return;

    try {

        if (data.description) {

            await pc.setRemoteDescription(data.description);

            await flushCandidates(from, pc);

            if (data.description.type === "offer") {

                const answer = await pc.createAnswer();

                await pc.setLocalDescription(answer);

                socket.emit("signal", {
                    to: from,
                    data: {
                        description: pc.localDescription
                    }
                });
            }
        }

        if (data.candidate) {

            await addCandidate(
                from,
                pc,
                data.candidate
            );
        }

    } catch (error) {

        console.error("Signaling error:", error);
    }
});

// ==========================================
// PEER EVENTS
// ==========================================

function peerName(id) {

    return room?.people?.find(person => person.id === id)?.name
        || "شرکت‌کننده";
}

socket.on("peer-joined", person => {

    if (!room) return;

    const exists = room.people.some(
        item => item.id === person.id
    );

    if (!exists) {
        room.people.push(person);
    }

    addPersonTile(person);

    createPeer(person.id, false);

    toast(`${person.name} وارد کلاس شد.`);
});

socket.on("peer-left", ({ id }) => {

    if (!room) return;

    peers.get(id)?.close();

    peers.delete(id);
    pendingCandidates.delete(id);

    removeTile(id);

    room.people = room.people.filter(
        person => person.id !== id
    );

    renderPeople();

    toast("یک نفر از کلاس خارج شد.");
});

socket.on("roster", list => {

    if (!room) return;

    room.people = list;

    renderPeople();
});

// ==========================================
// CHAT
// ==========================================

socket.on("chat-message", addMessage);

function addMessage(message) {

    const element = document.createElement("div");

    element.className = "message";

    const name = document.createElement("b");

    name.textContent =
        message.name +
        (message.role === "teacher" ? " · معلم" : "");

    const text = document.createElement("span");

    text.textContent = message.text;

    element.append(name, text);

    $("messages").append(element);

    $("messages").scrollTop =
        $("messages").scrollHeight;
}

$("chatForm").onsubmit = event => {

    event.preventDefault();

    const text = $("chatInput").value.trim();

    if (!text) return;

    socket.emit("chat", text);

    $("chatInput").value = "";
};

// ==========================================
// PRESENCE
// ==========================================

function updatePresence() {

    if (!room) return;

    socket.emit("presence", {
        mic: micOn,
        camera: camOn
    });
}

function updateButtons() {

    $("micBtn").classList.toggle("active", micOn);
    $("camBtn").classList.toggle("active", camOn);

    $("micBtn").textContent =
        micOn ? "🎙️ میکروفون روشن" : "🔇 میکروفون خاموش";

    $("camBtn").textContent =
        camOn ? "📷 دوربین روشن" : "🚫 دوربین خاموش";
}

// ==========================================
// MICROPHONE
// ==========================================

$("micBtn").onclick = () => {

    if (!localStream) {
        return toast("میکروفون در دسترس نیست.");
    }

    micOn = !micOn;

    localStream.getAudioTracks().forEach(track => {
        track.enabled = micOn;
    });

    updateButtons();
    updatePresence();
};

// ==========================================
// CAMERA
// ==========================================

$("camBtn").onclick = () => {

    if (!localStream) {
        return toast("دوربین در دسترس نیست.");
    }

    camOn = !camOn;

    localStream.getVideoTracks().forEach(track => {
        track.enabled = camOn;
    });

    updateButtons();
    updatePresence();
};

// ==========================================
// RAISE HAND
// ==========================================

$("handBtn").onclick = () => {

    handUp = !handUp;

    socket.emit("raise-hand", handUp);

    $("handBtn").classList.toggle("active", handUp);

    $("handBtn").textContent =
        handUp
            ? "✋ دست بالا است"
            : "✋ بالا بردن دست";
};

socket.on("hand-raised", person => {

    toast(`${person.name} دست خود را بالا برده است.`);
});

// ==========================================
// MODERATION
// ==========================================

socket.on("moderation", ({ action }) => {

    if (!localStream) return;

    if (action === "mute") {

        localStream.getAudioTracks().forEach(track => {
            track.enabled = false;
        });

        micOn = false;

        updateButtons();
        updatePresence();

        toast("میکروفون شما توسط معلم قطع شد.");
    }

    if (action === "camera-off") {

        localStream.getVideoTracks().forEach(track => {
            track.enabled = false;
        });

        camOn = false;

        updateButtons();
        updatePresence();

        toast("دوربین شما توسط معلم خاموش شد.");
    }
});

// ==========================================
// PEOPLE LIST
// ==========================================

function addPersonTile(person) {

    addVideoTile(
        person.id,
        person.name,
        person.id === socket.id ? localStream : null,
        person.id === socket.id
    );

    renderPeople();
}

function renderPeople() {

    if (!room) return;

    $("peopleCount").textContent =
        `${room.people.length}/5`;

    $("peopleList").innerHTML = "";

    room.people.forEach(person => {

        const row = document.createElement("div");

        row.className = "person";

        const label = document.createElement("span");

        label.textContent =
            `${person.name}` +
            (person.role === "teacher" ? " · معلم" : "") +
            (person.hand ? " · ✋" : "");

        const status = document.createElement("small");

        status.textContent =
            `${person.mic ? "🎙️" : "🔇"} ` +
            `${person.camera ? "📷" : "◼"}`;

        row.append(label, status);

        if (
            room.role === "teacher" &&
            person.role !== "teacher"
        ) {

            const mute = document.createElement("button");

            mute.textContent = "قطع صدا";

            mute.onclick = () => {

                socket.emit("teacher-control", {
                    targetId: person.id,
                    action: "mute"
                });
            };

            const camera = document.createElement("button");

            camera.textContent = "قطع تصویر";

            camera.onclick = () => {

                socket.emit("teacher-control", {
                    targetId: person.id,
                    action: "camera-off"
                });
            };

            row.append(mute, camera);
        }

        $("peopleList").append(row);
    });
}

// ==========================================
// SCREEN SHARING
// ==========================================

$("screenBtn").onclick = async () => {

    try {

        if (screenStream) {

            stopScreenShare();

            return;
        }

        screenStream =
            await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio: false
            });

        const track = screenStream.getVideoTracks()[0];

        for (const [id, pc] of peers) {

            const sender = pc.getSenders().find(
                item => item.track?.kind === "video"
            );

            if (sender) {

                await sender.replaceTrack(track);

                screenSenders.set(id, sender);

            } else {

                const newSender = pc.addTrack(
                    track,
                    screenStream
                );

                screenSenders.set(id, newSender);

                renegotiatePeer(id, pc);
            }
        }

        addVideoTile(
            socket.id,
            "اشتراک صفحه شما",
            screenStream,
            true
        );

        track.onended = stopScreenShare;

        toast("اشتراک صفحه فعال شد.");

    } catch (error) {

        toast("اشتراک صفحه شروع نشد: " + error.message);
    }
};

async function stopScreenShare() {

    if (!screenStream) return;

    screenStream.getTracks().forEach(track => {
        track.stop();
    });

    screenStream = null;

    for (const [id, sender] of screenSenders) {

        const cameraTrack =
            localStream?.getVideoTracks()[0] || null;

        try {
            await sender.replaceTrack(cameraTrack);
        } catch (error) {
            console.error("Screen restore error:", error);
        }
    }

    screenSenders.clear();

    if (localStream) {
        addVideoTile(
            socket.id,
            "شما",
            localStream,
            true
        );
    }

    toast("اشتراک صفحه پایان یافت.");
}

// ==========================================
// COPY CODE
// ==========================================

$("copyCode").onclick = () => {

    if (!room) return;

    navigator.clipboard.writeText(room.code)
        .then(() => toast("کد کلاس کپی شد."))
        .catch(() => toast("کپی کد انجام نشد."));
};

// ==========================================
// LEAVE CLASS
// ==========================================

$("leaveBtn").onclick = () => {

    if (room && socket.connected) {
        socket.emit("leave-class");
    }

    cleanup();

    show("home");
};

// ==========================================
// END CLASS
// ==========================================

$("endBtn").onclick = () => {

    if (!room) return;

    if (confirm("کلاس برای همه پایان یابد؟")) {
        socket.emit("end-class");
    }
};

socket.on("class-ended", () => {

    toast("کلاس توسط معلم پایان یافت.");

    cleanup();

    show("home");
});

// ==========================================
// CLEANUP
// ==========================================

function cleanup() {

    peers.forEach(pc => {
        pc.close();
    });

    peers.clear();

    pendingCandidates.clear();
    screenSenders.clear();

    localStream?.getTracks().forEach(track => {
        track.stop();
    });

    screenStream?.getTracks().forEach(track => {
        track.stop();
    });

    localStream = null;
    screenStream = null;

    room = null;

    micOn = false;
    camOn = false;
    handUp = false;

    $("videoGrid").innerHTML = "";
    $("peopleList").innerHTML = "";
    $("messages").innerHTML = "";

    $("peopleCount").textContent = "0/5";
}

// ==========================================
// PAGE EXIT
// ==========================================

window.addEventListener("beforeunload", () => {

    cleanup();
});
