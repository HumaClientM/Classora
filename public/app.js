"use strict";

const $ = id => document.getElementById(id);

const socket = io({
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 60000
});

const ICE_CONFIG = {
    iceServers: [
        { urls: "stun:stun.l.google.com:19302" }
    ]
};

let room = null;
let localStream = null;
let screenStream = null;
let audioContext = null;
let sidetoneGain = null;
let sidetoneSource = null;

let monitorEnabled = false;
let micEnabled = true;
let cameraEnabled = true;

let peers = new Map();
let peerNames = new Map();
let pendingCandidates = new Map();
let remoteStreams = new Map();
let videoTiles = new Map();

let toastTimer = null;

function toast(message) {
    const el = $("toast");

    el.textContent = message;
    el.classList.add("show");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        el.classList.remove("show");
    }, 3000);
}

function setConnection(online, message) {
    $("connectionDot").className = online
        ? "online"
        : "offline";

    $("connectionText").textContent = message;
}

socket.on("connect", () => {
    console.log("Classora connected:", socket.id);
    setConnection(true, "متصل به سرور");
});

socket.on("connect_error", error => {
    console.error("Classora connection error:", error);
    setConnection(false, "خطا در اتصال");
});

socket.on("disconnect", reason => {
    console.warn("Socket disconnected:", reason);

    setConnection(false, "اتصال قطع شد");

    if (room) {
        cleanupMedia();
        toast("ارتباط قطع شد. برای ادامه دوباره وارد کلاس شو.");
        showHome();
    }
});


function showHome() {
    $("home").classList.remove("hidden");
    $("classroom").classList.add("hidden");
}

function showClassroom() {
    $("home").classList.add("hidden");
    $("classroom").classList.remove("hidden");
}

function requestSocket(event, payload) {
    return new Promise(resolve => {
        if (!socket.connected) {
            resolve({
                ok: false,
                error: "هنوز اتصال به سرور برقرار نشده است."
            });
            return;
        }

        socket.timeout(15000).emit(
            event,
            payload,
            (error, result) => {
                if (error) {
                    resolve({
                        ok: false,
                        error: "سرور پاسخ نداد. دوباره امتحان کنید."
                    });
                } else {
                    resolve(result);
                }
            }
        );
    });
}


// -------------------- CREATE CLASS --------------------

$("createBtn").onclick = async () => {
    $("createError").textContent = "";

    const result = await requestSocket("create-class", {
        teacherName: $("teacherName").value,
        name: $("className").value,
        subject: $("subject").value
    });

    if (!result.ok) {
        $("createError").textContent = result.error;
        return;
    }

    await enterClass(result);
};


// -------------------- JOIN CLASS --------------------

$("joinBtn").onclick = async () => {
    $("joinError").textContent = "";

    const result = await requestSocket("join-class", {
        name: $("studentName").value,
        code: $("classCode").value
    });

    if (!result.ok) {
        $("joinError").textContent = result.error;
        return;
    }

    await enterClass(result);
};


// -------------------- ENTER CLASS --------------------

async function enterClass(data) {
    room = data;

    $("roomTitle").textContent = data.name;
    $("roomMeta").textContent = data.subject;
    $("visibleCode").textContent = data.code;

    $("endBtn").classList.toggle(
        "hidden",
        data.role !== "teacher"
    );

    showClassroom();

    $("videoGrid").innerHTML = "";
    $("peopleList").innerHTML = "";
    $("messages").innerHTML = "";

    peers.clear();
    peerNames.clear();
    pendingCandidates.clear();
    remoteStreams.clear();
    videoTiles.clear();

    renderPeople(data.people || []);

    for (const message of data.messages || []) {
        addMessage(message);
    }

    try {
        await startMedia();
    } catch (error) {
        console.error("Media error:", error);

        toast("دسترسی به میکروفون یا دوربین ممکن نشد.");

        // کلاس بدون رسانه هم قابل استفاده است.
        createLocalTile(null);
    }

    for (const person of data.people || []) {
        if (person.id === socket.id) continue;

        peerNames.set(person.id, person.name);

        createPeer(person.id, false);
    }

    updateButtons();
}


// -------------------- LOCAL MEDIA --------------------

async function startMedia() {
    localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
        },
        video: {
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 24, max: 30 }
        }
    });

    micEnabled = true;
    cameraEnabled = true;

    createLocalTile(localStream);
}

function createLocalTile(stream) {
    const tile = document.createElement("div");
    tile.className = "video-tile";

    const video = document.createElement("video");

    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;

    if (stream) {
        video.srcObject = stream;
    }

    const name = document.createElement("div");
    name.className = "video-name";
    name.textContent = "شما";

    tile.append(video, name);

    $("videoGrid").prepend(tile);

    videoTiles.set(socket.id, {
        tile,
        video,
        name
    });
}


// -------------------- WEBRTC --------------------

function createPeer(id, shouldOffer) {
    if (peers.has(id)) {
        return peers.get(id);
    }

    const pc = new RTCPeerConnection(ICE_CONFIG);

    peers.set(id, pc);

    if (localStream) {
        localStream.getTracks().forEach(track => {
            pc.addTrack(track, localStream);
        });
    }

    pc.onicecandidate = event => {
        if (!event.candidate) return;

        socket.emit("signal", {
            target: id,
            data: {
                candidate: event.candidate
            }
        });
    };

    pc.ontrack = event => {
        let stream = remoteStreams.get(id);

        if (!stream) {
            stream = event.streams[0] || new MediaStream();

            remoteStreams.set(id, stream);

            createRemoteTile(id, stream);
        }

        if (!event.streams[0] &&
            !stream.getTracks().some(t => t.id === event.track.id)) {
            stream.addTrack(event.track);
        }
    };

    pc.onconnectionstatechange = () => {
        console.log("Peer state:", id, pc.connectionState);

        if (
            pc.connectionState === "failed" ||
            pc.connectionState === "closed"
        ) {
            removePeer(id);
        }
    };

    pc.onicecandidateerror = event => {
        console.warn("ICE candidate error:", event);
    };

    if (shouldOffer) {
        createOffer(id, pc);
    }

    return pc;
}

async function createOffer(id, pc) {
    try {
        const offer = await pc.createOffer();

        await pc.setLocalDescription(offer);

        socket.emit("signal", {
            target: id,
            data: {
                description: pc.localDescription
            }
        });

    } catch (error) {
        console.error("Offer error:", error);
    }
}

async function handleSignal(from, data) {
    let pc = peers.get(from);

    if (!pc) {
        pc = createPeer(from, false);
    }

    try {
        if (data.description) {
            await pc.setRemoteDescription(data.description);

            await flushCandidates(from, pc);

            if (data.description.type === "offer") {
                const answer = await pc.createAnswer();

                await pc.setLocalDescription(answer);

                socket.emit("signal", {
                    target: from,
                    data: {
                        description: pc.localDescription
                    }
                });
            }
        }

        if (data.candidate) {
            await addCandidate(from, pc, data.candidate);
        }

    } catch (error) {
        console.error("Signal error:", error);
    }
}

async function addCandidate(id, pc, candidate) {
    if (!pc.remoteDescription) {
        if (!pendingCandidates.has(id)) {
            pendingCandidates.set(id, []);
        }

        pendingCandidates.get(id).push(candidate);
        return;
    }

    try {
        await pc.addIceCandidate(candidate);
    } catch (error) {
        console.warn("ICE candidate rejected:", error);
    }
}

async function flushCandidates(id, pc) {
    const candidates = pendingCandidates.get(id) || [];

    pendingCandidates.delete(id);

    for (const candidate of candidates) {
        await addCandidate(id, pc, candidate);
    }
}


// -------------------- PEER EVENTS --------------------

socket.on("peer-joined", person => {
    if (!room) return;

    peerNames.set(person.id, person.name);

    createPeer(person.id, true);
});

socket.on("signal", async data => {
    if (!room) return;

    await handleSignal(data.from, data.data);
});

socket.on("peer-left", id => {
    removePeer(id);
});

function removePeer(id) {
    const pc = peers.get(id);

    if (pc) {
        pc.close();
    }

    peers.delete(id);
    peerNames.delete(id);
    pendingCandidates.delete(id);
    remoteStreams.delete(id);

    const tile = videoTiles.get(id);

    if (tile) {
        tile.tile.remove();
        videoTiles.delete(id);
    }
}


// -------------------- REMOTE VIDEO --------------------

function createRemoteTile(id, stream) {
    if (videoTiles.has(id)) return;

    const tile = document.createElement("div");
    tile.className = "video-tile";

    const video = document.createElement("video");

    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = stream;

    const name = document.createElement("div");
    name.className = "video-name";
    name.textContent = peerNames.get(id) || "کاربر";

    tile.append(video, name);

    $("videoGrid").append(tile);

    videoTiles.set(id, {
        tile,
        video,
        name
    });

    video.play().catch(error => {
        console.warn("Remote video playback blocked:", error);
    });
}


// -------------------- AUDIO MONITOR --------------------

async function toggleMonitor() {
    if (!localStream) {
        toast("ابتدا باید به میکروفون دسترسی داشته باشی.");
        return;
    }

    if (monitorEnabled) {
        if (sidetoneGain) {
            sidetoneGain.gain.value = 0;
        }

        monitorEnabled = false;

        $("monitorBtn").classList.remove("active");

        toast("شنیدن صدای خودت خاموش شد.");
        return;
    }

    try {
        if (!audioContext) {
            audioContext = new AudioContext();
        }

        if (audioContext.state === "suspended") {
            await audioContext.resume();
        }

        const audioTrack = localStream.getAudioTracks()[0];

        if (!audioTrack || !audioTrack.enabled) {
            toast("ابتدا میکروفون را روشن کن.");
            return;
        }

        if (!sidetoneSource) {
            sidetoneSource = audioContext.createMediaStreamSource(
                new MediaStream([audioTrack])
            );

            sidetoneGain = audioContext.createGain();

            sidetoneSource.connect(sidetoneGain);
            sidetoneGain.connect(audioContext.destination);
        }

        sidetoneGain.gain.value = 0.35;

        monitorEnabled = true;

        $("monitorBtn").classList.add("active");

        toast("شنیدن صدای خودت فعال شد.");

    } catch (error) {
        console.error("Monitor error:", error);
        toast("فعال‌سازی شنیدن صدای خودت ناموفق بود.");
    }
}

$("monitorBtn").onclick = toggleMonitor;


// -------------------- MICROPHONE --------------------

$("micBtn").onclick = () => {
    if (!localStream) {
        toast("میکروفون در دسترس نیست.");
        return;
    }

    micEnabled = !micEnabled;

    localStream.getAudioTracks().forEach(track => {
        track.enabled = micEnabled;
    });

    if (!micEnabled && monitorEnabled) {
        sidetoneGain.gain.value = 0;
    }

    socket.emit("update-media-status", {
        muted: !micEnabled,
        cameraOff: !cameraEnabled
    });

    updateButtons();
};


// -------------------- CAMERA --------------------

$("camBtn").onclick = () => {
    if (!localStream) {
        toast("دوربین در دسترس نیست.");
        return;
    }

    cameraEnabled = !cameraEnabled;

    localStream.getVideoTracks().forEach(track => {
        track.enabled = cameraEnabled;
    });

    socket.emit("update-media-status", {
        muted: !micEnabled,
        cameraOff: !cameraEnabled
    });

    updateButtons();
};

function updateButtons() {
    $("micBtn").textContent = micEnabled
        ? "🎙️ میکروفون روشن"
        : "🔇 میکروفون خاموش";

    $("camBtn").textContent = cameraEnabled
        ? "📷 دوربین روشن"
        : "🚫 دوربین خاموش";

    $("micBtn").classList.toggle("active", micEnabled);
    $("camBtn").classList.toggle("active", cameraEnabled);
}


// -------------------- SCREEN SHARING --------------------

let screenSenders = new Map();

$("screenBtn").onclick = async () => {
    if (screenStream) {
        await stopScreenShare();
        return;
    }

    try {
        screenStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false
        });

        const screenTrack = screenStream.getVideoTracks()[0];

        for (const [id, pc] of peers) {
            const sender = pc.getSenders().find(s =>
                s.track?.kind === "video"
            );

            if (sender) {
                screenSenders.set(id, sender);
                await sender.replaceTrack(screenTrack);
            }
        }

        const localVideo = videoTiles.get(socket.id)?.video;

        if (localVideo) {
            localVideo.srcObject = screenStream;
        }

        $("screenBtn").textContent = "⏹ توقف اشتراک";

        screenTrack.onended = stopScreenShare;

    } catch (error) {
        console.error("Screen sharing error:", error);
        toast("اشتراک صفحه شروع نشد.");
    }
};

async function stopScreenShare() {
    if (!screenStream) return;

    screenStream.getTracks().forEach(track => track.stop());

    screenStream = null;

    for (const [id, sender] of screenSenders) {
        const cameraTrack = localStream?.getVideoTracks()[0];

        try {
            await sender.replaceTrack(
                cameraTrack && cameraTrack.enabled
                    ? cameraTrack
                    : null
            );
        } catch (error) {
            console.warn(error);
        }
    }

    screenSenders.clear();

    const localVideo = videoTiles.get(socket.id)?.video;

    if (localVideo) {
        localVideo.srcObject = localStream;
    }

    $("screenBtn").textContent = "🖥️ اشتراک صفحه";
}


// -------------------- CHAT --------------------

$("chatForm").onsubmit = event => {
    event.preventDefault();

    const message = $("chatInput").value.trim();

    if (!message || !room) return;

    socket.emit("chat-message", { message });

    $("chatInput").value = "";
};

socket.on("chat-message", addMessage);

function addMessage(message) {
    const item = document.createElement("div");
    item.className = "message";

    const sender = document.createElement("strong");
    sender.textContent = message.sender;

    const text = document.createElement("div");
    text.textContent = message.message;

    item.append(sender, text);

    $("messages").append(item);

    $("messages").scrollTop = $("messages").scrollHeight;
}


// -------------------- PEOPLE --------------------

socket.on("roster", people => {
    renderPeople(people);
});

function renderPeople(people) {
    $("peopleList").innerHTML = "";

    $("peopleCount").textContent =
        `${people.length} نفر از ۵ نفر`;

    for (const person of people) {
        const item = document.createElement("div");
        item.className = "person";

        const label = document.createElement("span");

        label.textContent =
            `${person.name} ${person.role === "teacher" ? "👑" : ""}`;

        const status = document.createElement("span");

        status.textContent =
            `${person.muted ? "🔇" : "🎙️"} ${person.cameraOff ? "🚫" : "📷"} ${person.handRaised ? "✋" : ""}`;

        item.append(label, status);

        if (
            room?.role === "teacher" &&
            person.role === "student"
        ) {
            const actions = document.createElement("div");

            const mute = document.createElement("button");
            mute.textContent = "درخواست قطع صدا";

            mute.onclick = () => {
                socket.emit("teacher-control", {
                    target: person.id,
                    action: "mute"
                });
            };

            const camera = document.createElement("button");
            camera.textContent = "درخواست دوربین";

            camera.onclick = () => {
                socket.emit("teacher-control", {
                    target: person.id,
                    action: "camera"
                });
            };

            actions.append(mute, camera);
            item.append(actions);
        }

        $("peopleList").append(item);
    }
}


// -------------------- HAND RAISE --------------------

$("handBtn").onclick = () => {
    if (room) {
        socket.emit("raise-hand");
    }
};

socket.on("hand-update", data => {
    toast(data.raised ? "یک نفر دستش را بالا برد." : "دست پایین آورده شد.");
});


// -------------------- TEACHER CONTROL REQUESTS --------------------

socket.on("control-request", data => {
    const action = data.action;

    const accepted = confirm(
        action === "mute"
            ? "معلم درخواست کرده میکروفونت خاموش شود. قبول می‌کنی؟"
            : "معلم درخواست کرده دوربینت خاموش شود. قبول می‌کنی؟"
    );

    if (!accepted) return;

    if (action === "mute" && micEnabled) {
        $("micBtn").click();
    }

    if (action === "camera" && cameraEnabled) {
        $("camBtn").click();
    }
});


// -------------------- COPY CLASS CODE --------------------

$("copyCode").onclick = async () => {
    try {
        await navigator.clipboard.writeText(room.code);
        toast("کد کلاس کپی شد.");
    } catch {
        toast("کپی کد انجام نشد.");
    }
};


// -------------------- LEAVE CLASS --------------------

$("leaveBtn").onclick = async () => {
    if (!room) return;

    await requestSocket("leave-class", {});

    cleanupMedia();
    showHome();

    toast("از کلاس خارج شدی.");
};


// -------------------- END CLASS --------------------

$("endBtn").onclick = () => {
    if (!room || room.role !== "teacher") return;

    if (!confirm("آیا مطمئنی می‌خواهی کلاس را پایان بدهی؟")) {
        return;
    }

    socket.emit("end-class");
};

socket.on("class-ended", () => {
    cleanupMedia();
    showHome();

    toast("کلاس توسط معلم پایان یافت.");
});


// -------------------- CLEANUP --------------------

function cleanupMedia() {
    for (const id of [...peers.keys()]) {
        removePeer(id);
    }

    if (screenStream) {
        screenStream.getTracks().forEach(track => track.stop());
        screenStream = null;
    }

    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }

    if (audioContext) {
        audioContext.close().catch(console.error);
        audioContext = null;
    }

    sidetoneSource = null;
    sidetoneGain = null;

    monitorEnabled = false;
    micEnabled = true;
    cameraEnabled = true;

    peers.clear();
    peerNames.clear();
    pendingCandidates.clear();
    remoteStreams.clear();
    videoTiles.clear();
    screenSenders.clear();

    $("videoGrid").innerHTML = "";
    $("peopleList").innerHTML = "";

    room = null;
}

window.addEventListener("beforeunload", () => {
    cleanupMedia();
});
