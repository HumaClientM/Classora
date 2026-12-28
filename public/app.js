"use strict";

/* =========================================
   CLASSORA 2.0
========================================= */

const $ = id => document.getElementById(id);

const socket = io({
    transports: ["polling"],
    upgrade: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 60000
});


/* =========================================
   STATE
========================================= */

let currentUser = null;
let currentRoom = null;

let localStream = null;
let screenStream = null;

let isTeacher = false;
let isMicOn = false;
let isCamOn = false;
let isScreenSharing = false;

let handRaised = false;

const peers = new Map();
const remoteStreams = new Map();
const candidateQueues = new Map();

let toastTimer = null;


/* =========================================
   WEBRTC CONFIG
========================================= */

const RTC_CONFIG = {
    iceServers: [
        {
            urls: "stun:stun.l.google.com:19302"
        },
        {
            urls: "stun:stun.cloudflare.com:3478"
        }
    ]
};


/* =========================================
   SOCKET STATUS
========================================= */

function setConnectionStatus(status, message) {

    const dot = $("connectionDot");

    dot.className = "status-dot " + status;

    $("connectionText").textContent = message;
}

socket.on("connect", () => {

    console.log("Classora connected:", socket.id);

    setConnectionStatus("online", "متصل به سرور");

});

socket.on("disconnect", reason => {

    console.log("Socket disconnected:", reason);

    setConnectionStatus("offline", "اتصال قطع شد");

});

socket.on("connect_error", error => {

    console.error("Socket connection error:", error);

    setConnectionStatus("connecting", "در حال تلاش مجدد...");

});


/* =========================================
   UTILITIES
========================================= */

function showToast(message) {

    const toast = $("toast");

    toast.textContent = message;
    toast.classList.add("show");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        toast.classList.remove("show");
    }, 3000);
}


function showError(elementId, message) {

    $(elementId).textContent = message || "";
}


function setButtonLoading(button, loading, text) {

    button.disabled = loading;

    if (loading) {
        button.dataset.oldText = button.innerHTML;
        button.textContent = text || "لطفاً صبر کنید...";
    } else if (button.dataset.oldText) {
        button.innerHTML = button.dataset.oldText;
    }
}


function escapeHTML(value) {

    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}


function requestSocket(event, payload) {

    return new Promise(resolve => {

        if (!socket.connected) {
            resolve({
                ok: false,
                error: "اتصال به سرور برقرار نیست."
            });
            return;
        }

        socket.timeout(45000).emit(
            event,
            payload,
            (error, result) => {

                if (error) {

                    console.error(
                        "Socket acknowledgement timeout:",
                        event,
                        error
                    );

                    resolve({
                        ok: false,
                        error: "سرور پاسخ نداد. لطفاً دوباره تلاش کن."
                    });

                    return;
                }

                resolve(result || {
                    ok: false,
                    error: "پاسخ سرور نامعتبر بود."
                });

            }
        );

    });
}


/* =========================================
   HOME NAVIGATION
========================================= */

function openClassroom() {

    $("home").classList.add("hidden");
    $("classroom").classList.remove("hidden");

    window.scrollTo(0, 0);

}


function openHome() {

    $("classroom").classList.add("hidden");
    $("home").classList.remove("hidden");

    window.scrollTo(0, 0);

}


/* =========================================
   CREATE CLASS
========================================= */

$("createBtn").addEventListener("click", async () => {

    showError("createError", "");

    const name = $("teacherName").value.trim();
    const className = $("className").value.trim();
    const subject = $("subject").value.trim();

    if (!name || !className) {

        showError(
            "createError",
            "نام معلم و نام کلاس را وارد کن."
        );

        return;
    }

    const button = $("createBtn");

    setButtonLoading(button, true);

    try {

        const result = await requestSocket("create-class", {
            name,
            className,
            subject
        });

        if (!result.ok) {

            showError(
                "createError",
                result.error || "ساخت کلاس ناموفق بود."
            );

            return;
        }

        currentUser = {
            id: result.selfId,
            name,
            role: "teacher"
        };

        isTeacher = true;

        currentRoom = result.room;

        enterClass(result.room);

        await startLocalMedia(true);

        showToast("کلاس با موفقیت ساخته شد.");

    } catch (error) {

        console.error(error);

        showError(
            "createError",
            "خطایی هنگام ساخت کلاس رخ داد."
        );

    } finally {

        setButtonLoading(button, false);

    }

});


/* =========================================
   JOIN CLASS
========================================= */

$("joinBtn").addEventListener("click", async () => {

    showError("joinError", "");

    const name = $("studentName").value.trim();

    const code = $("classCode").value
        .trim()
        .toUpperCase();

    if (!name || !code) {

        showError(
            "joinError",
            "نام و کد کلاس را وارد کن."
        );

        return;
    }

    const button = $("joinBtn");

    setButtonLoading(button, true);

    try {

        const result = await requestSocket("join-class", {
            name,
            code
        });

        if (!result.ok) {

            showError(
                "joinError",
                result.error || "ورود به کلاس ناموفق بود."
            );

            return;
        }

        currentUser = {
            id: result.selfId,
            name,
            role: "student"
        };

        isTeacher = false;

        currentRoom = result.room;

        enterClass(result.room);

        await startLocalMedia(false);

        showToast("با موفقیت وارد کلاس شدی.");

    } catch (error) {

        console.error(error);

        showError(
            "joinError",
            "خطایی هنگام ورود به کلاس رخ داد."
        );

    } finally {

        setButtonLoading(button, false);

    }

});


/* =========================================
   ENTER CLASS
========================================= */

function enterClass(room) {

    currentRoom = room;

    openClassroom();

    $("roomTitle").textContent = room.name;

    $("roomMeta").textContent =
        room.subject || "کلاس آنلاین";

    $("visibleCode").textContent = room.code;

    $("endBtn").classList.toggle(
        "hidden",
        !isTeacher
    );

    $("leaveBtn").textContent =
        isTeacher ? "خروج از کلاس" : "خروج از کلاس";

    renderRoster(room);

    refreshVideoGrid();

    updateControls();

    setupExistingPeers(room.people || []);

}


/* =========================================
   LOCAL MEDIA
========================================= */

async function startLocalMedia(teacher) {

    if (!navigator.mediaDevices?.getUserMedia) {

        showToast(
            "مرورگر از دریافت رسانه پشتیبانی نمی‌کند."
        );

        return;
    }

    try {

        localStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: true
        });

        isMicOn = true;
        isCamOn = true;

        addLocalVideo();

        updateControls();

        notifyMediaStatus();

        for (const [peerId, pc] of peers) {

            await addLocalTracks(pc);

            if (isInitiator(peerId)) {
                await createOffer(peerId);
            }

        }

    } catch (error) {

        console.warn("Media permission error:", error);

        localStream = new MediaStream();

        isMicOn = false;
        isCamOn = false;

        addLocalVideo();

        updateControls();

        showToast(
            "دسترسی دوربین یا میکروفون داده نشد. می‌توانی بعداً فعال کنی."
        );

    }

}


/* =========================================
   LOCAL VIDEO
========================================= */

function addLocalVideo() {

    const old = document.getElementById("local-video-tile");

    if (old) {
        old.remove();
    }

    const tile = document.createElement("div");

    tile.className = "video-tile";
    tile.id = "local-video-tile";

    const video = document.createElement("video");

    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.className = "mirror";

    video.srcObject = localStream;

    const name = document.createElement("div");

    name.className = "video-name";
    name.textContent =
        `${currentUser?.name || "شما"} (شما)`;

    const status = document.createElement("div");

    status.className = "video-status";
    status.id = "local-video-status";

    tile.append(video, name, status);

    $("videoGrid").prepend(tile);

    video.play().catch(() => {});

    updateLocalVideoStatus();

}


function updateLocalVideoStatus() {

    const status = $("local-video-status");

    if (!status) return;

    const parts = [];

    if (!isMicOn) parts.push("میکروفون خاموش");
    if (!isCamOn) parts.push("دوربین خاموش");

    status.textContent = parts.join(" • ");

}


/* =========================================
   WEBRTC PEERS
========================================= */

function isInitiator(peerId) {

    return String(currentUser?.id || "") >
        String(peerId);

}


function setupExistingPeers(people) {

    for (const person of people) {

        if (!person.id) continue;

        if (person.id === currentUser.id) continue;

        ensurePeer(person.id);

    }

}


function ensurePeer(peerId) {

    if (!peerId || peerId === currentUser?.id) {
        return null;
    }

    if (peers.has(peerId)) {
        return peers.get(peerId);
    }

    console.log("Creating peer:", peerId);

    const pc = new RTCPeerConnection(RTC_CONFIG);

    peers.set(peerId, pc);

    remoteStreams.set(peerId, new MediaStream());

    candidateQueues.set(peerId, []);

    if (localStream) {
        addLocalTracks(pc);
    }

    pc.onicecandidate = event => {

        if (!event.candidate) return;

        socket.emit("signal", {
            target: peerId,
            signal: {
                type: "candidate",
                candidate: event.candidate
            }
        });

    };


    pc.ontrack = event => {

        const stream = remoteStreams.get(peerId);

        if (!stream) return;

        const exists = stream
            .getTracks()
            .some(track => track.id === event.track.id);

        if (!exists) {
            stream.addTrack(event.track);
        }

        addRemoteVideo(peerId, stream);

    };


    pc.onconnectionstatechange = () => {

        console.log(
            "Peer state:",
            peerId,
            pc.connectionState
        );

        if (
            pc.connectionState === "failed" ||
            pc.connectionState === "closed"
        ) {

            if (pc.connectionState === "failed") {
                showToast("ارتباط با یکی از اعضا برقرار نشد.");
            }

        }

    };


    pc.oniceconnectionstatechange = () => {

        console.log(
            "ICE state:",
            peerId,
            pc.iceConnectionState
        );

    };


    if (isInitiator(peerId)) {
        createOffer(peerId);
    }

    return pc;

}


async function addLocalTracks(pc) {

    if (!localStream || !pc) return;

    for (const track of localStream.getTracks()) {

        const exists = pc
            .getSenders()
            .some(sender =>
                sender.track &&
                sender.track.id === track.id
            );

        if (!exists) {
            pc.addTrack(track, localStream);
        }

    }

}


async function createOffer(peerId) {

    const pc = peers.get(peerId);

    if (!pc || pc.signalingState !== "stable") {
        return;
    }

    try {

        await addLocalTracks(pc);

        const offer = await pc.createOffer();

        await pc.setLocalDescription(offer);

        socket.emit("signal", {
            target: peerId,
            signal: {
                type: "description",
                description: pc.localDescription
            }
        });

    } catch (error) {

        console.error("Offer error:", error);

    }

}


/* =========================================
   SIGNAL HANDLER
========================================= */

socket.on("signal", async data => {

    if (!data || !data.sender || !data.signal) {
        return;
    }

    const peerId = data.sender;

    let pc = peers.get(peerId);

    if (!pc) {
        pc = ensurePeer(peerId);
    }

    if (!pc) return;

    try {

        const signal = data.signal;

        if (signal.type === "candidate") {

            if (pc.remoteDescription) {

                await pc.addIceCandidate(
                    new RTCIceCandidate(signal.candidate)
                );

            } else {

                const queue = candidateQueues.get(peerId) || [];

                queue.push(signal.candidate);

                candidateQueues.set(peerId, queue);

            }

            return;
        }


        if (signal.type === "description") {

            const description = signal.description;

            if (!description) return;

            await pc.setRemoteDescription(
                new RTCSessionDescription(description)
            );

            const queue = candidateQueues.get(peerId) || [];

            for (const candidate of queue) {

                try {

                    await pc.addIceCandidate(
                        new RTCIceCandidate(candidate)
                    );

                } catch (error) {

                    console.warn(
                        "Queued ICE candidate error:",
                        error
                    );

                }

            }

            candidateQueues.set(peerId, []);


            if (description.type === "offer") {

                await addLocalTracks(pc);

                const answer = await pc.createAnswer();

                await pc.setLocalDescription(answer);

                socket.emit("signal", {
                    target: peerId,
                    signal: {
                        type: "description",
                        description: pc.localDescription
                    }
                });

            }

        }

    } catch (error) {

        console.error("Signal processing error:", error);

    }

});


/* =========================================
   REMOTE VIDEO
========================================= */

function addRemoteVideo(peerId, stream) {

    const id = "video-" + peerId;

    let tile = document.getElementById(id);

    if (!tile) {

        tile = document.createElement("div");

        tile.className = "video-tile";
        tile.id = id;

        const video = document.createElement("video");

        video.autoplay = true;
        video.playsInline = true;

        video.srcObject = stream;

        const name = document.createElement("div");

        name.className = "video-name";
        name.id = id + "-name";
        name.textContent = "شرکت‌کننده";

        tile.append(video, name);

        $("videoGrid").append(tile);

        video.play().catch(error => {
            console.warn("Autoplay blocked:", error);
        });

    } else {

        const video = tile.querySelector("video");

        if (video.srcObject !== stream) {
            video.srcObject = stream;
        }

    }

    const person = currentRoom?.people?.find(
        p => p.id === peerId
    );

    if (person) {
        const name = document.getElementById(id + "-name");

        if (name) {
            name.textContent = person.name;
        }
    }

}


function refreshVideoGrid() {

    if ($("videoGrid").children.length === 0) {

        $("videoGrid").innerHTML = `
            <div class="empty-video">
                <div class="empty-icon">◉</div>
                <p>در انتظار اتصال اعضای کلاس...</p>
            </div>
        `;

    }

}


/* =========================================
   PEER EVENTS
========================================= */

socket.on("peer-joined", person => {

    if (!person?.id || person.id === currentUser?.id) {
        return;
    }

    showToast(`${person.name} وارد کلاس شد.`);

    ensurePeer(person.id);

});


socket.on("peer-left", data => {

    if (!data?.id) return;

    closePeer(data.id);

    showToast("یکی از اعضای کلاس خارج شد.");

});


function closePeer(peerId) {

    const pc = peers.get(peerId);

    if (pc) {
        pc.close();
    }

    peers.delete(peerId);
    remoteStreams.delete(peerId);
    candidateQueues.delete(peerId);

    const tile = document.getElementById(
        "video-" + peerId
    );

    if (tile) {
        tile.remove();
    }

}


/* =========================================
   ROSTER
========================================= */

socket.on("roster", room => {

    if (!room) return;

    currentRoom = room;

    renderRoster(room);

    for (const person of room.people || []) {

        if (person.id === currentUser?.id) continue;

        const tile = document.getElementById(
            "video-" + person.id
        );

        const name = document.getElementById(
            "video-" + person.id + "-name"
        );

        if (tile && name) {
            name.textContent = person.name;
        }

    }

});


function renderRoster(room) {

    const people = room.people || [];

    $("peopleCount").textContent = people.length;

    const list = $("peopleList");

    list.innerHTML = "";

    for (const person of people) {

        const row = document.createElement("div");

        row.className = "person";

        const avatar = document.createElement("div");

        avatar.className = "person-avatar";

        avatar.textContent =
            person.name.trim().charAt(0) || "?";

        const info = document.createElement("div");

        info.className = "person-info";

        const strong = document.createElement("strong");

        strong.textContent =
            person.name +
            (person.id === currentUser?.id ? " (شما)" : "");

        const small = document.createElement("small");

        small.textContent =
            person.role === "teacher" ? "معلم" : "دانش‌آموز";

        info.append(strong, small);

        const icons = document.createElement("div");

        icons.className = "person-icons";

        icons.textContent =
            `${person.mic ? "🎙" : "🔇"} ${person.cam ? "📷" : "🚫"}` +
            (person.hand ? " ✋" : "");

        row.append(avatar, info, icons);


        if (
            isTeacher &&
            person.role !== "teacher" &&
            person.id !== currentUser.id
        ) {

            const tools = document.createElement("div");

            tools.className = "person-tools";

            const mute = document.createElement("button");

            mute.textContent = "درخواست قطع صدا";

            mute.addEventListener("click", () => {

                socket.emit("teacher-control", {
                    target: person.id,
                    action: "mute"
                });

                showToast("درخواست برای دانش‌آموز ارسال شد.");

            });


            const camera = document.createElement("button");

            camera.textContent = "درخواست خاموشی تصویر";

            camera.addEventListener("click", () => {

                socket.emit("teacher-control", {
                    target: person.id,
                    action: "camera-off"
                });

                showToast("درخواست برای دانش‌آموز ارسال شد.");

            });

            tools.append(mute, camera);

            row.append(tools);

        }

        list.append(row);

    }

}


/* =========================================
   MODERATION REQUESTS
========================================= */

socket.on("moderation-request", data => {

    if (!data) return;

    let message = "";

    if (data.action === "mute") {
        message = "معلم درخواست کرده میکروفونت خاموش شود.";
    }

    if (data.action === "camera-off") {
        message = "معلم درخواست کرده دوربینت خاموش شود.";
    }

    if (!message) return;

    const accepted = confirm(message + "\n\nآیا موافق هستی؟");

    if (!accepted) {
        showToast("درخواست رد شد.");
        return;
    }

    if (data.action === "mute") {
        setMicrophone(false);
    }

    if (data.action === "camera-off") {
        setCamera(false);
    }

    showToast("درخواست اجرا شد.");

});


/* =========================================
   MICROPHONE
========================================= */

async function setMicrophone(enabled) {

    if (!localStream) {
        localStream = new MediaStream();
    }

    if (enabled) {

        try {

            let track = localStream.getAudioTracks()[0];

            if (!track || track.readyState === "ended") {

                const stream =
                    await navigator.mediaDevices.getUserMedia({
                        audio: true
                    });

                track = stream.getAudioTracks()[0];

                localStream.addTrack(track);

                for (const pc of peers.values()) {

                    const sender = pc
                        .getSenders()
                        .find(s =>
                            s.track?.kind === "audio"
                        );

                    if (sender) {
                        await sender.replaceTrack(track);
                    } else {
                        pc.addTrack(track, localStream);
                    }

                }

            }

            track.enabled = true;

            isMicOn = true;

        } catch (error) {

            console.error(error);

            showToast("دسترسی میکروفون امکان‌پذیر نیست.");

        }

    } else {

        const track = localStream.getAudioTracks()[0];

        if (track) {
            track.enabled = false;
        }

        isMicOn = false;

    }

    updateControls();
    notifyMediaStatus();

}


$("micBtn").addEventListener("click", () => {

    setMicrophone(!isMicOn);

});


/* =========================================
   CAMERA
========================================= */

async function setCamera(enabled) {

    if (!localStream) {
        localStream = new MediaStream();
    }

    if (enabled) {

        try {

            let track = localStream.getVideoTracks()[0];

            if (!track || track.readyState === "ended") {

                const stream =
                    await navigator.mediaDevices.getUserMedia({
                        video: true
                    });

                track = stream.getVideoTracks()[0];

                localStream.addTrack(track);

                for (const pc of peers.values()) {

                    const sender = pc
                        .getSenders()
                        .find(s =>
                            s.track?.kind === "video"
                        );

                    if (sender) {
                        await sender.replaceTrack(track);
                    } else {
                        pc.addTrack(track, localStream);
                    }

                }

            }

            track.enabled = true;

            isCamOn = true;

            if (isScreenSharing) {
                await stopScreenShare();
            }

        } catch (error) {

            console.error(error);

            showToast("دسترسی دوربین امکان‌پذیر نیست.");

        }

    } else {

        const track = localStream.getVideoTracks()[0];

        if (track) {
            track.enabled = false;
        }

        isCamOn = false;

    }

    updateControls();
    notifyMediaStatus();

}


$("camBtn").addEventListener("click", () => {

    setCamera(!isCamOn);

});


/* =========================================
   SCREEN SHARING
========================================= */

$("screenBtn").addEventListener("click", async () => {

    if (isScreenSharing) {
        await stopScreenShare();
        return;
    }

    await startScreenShare();

});


async function startScreenShare() {

    if (!navigator.mediaDevices?.getDisplayMedia) {

        showToast(
            "مرورگر از اشتراک‌گذاری صفحه پشتیبانی نمی‌کند."
        );

        return;
    }

    try {

        screenStream =
            await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio: false
            });

        const screenTrack =
            screenStream.getVideoTracks()[0];

        if (!screenTrack) return;

        for (const pc of peers.values()) {

            const sender = pc
                .getSenders()
                .find(s => s.track?.kind === "video");

            if (sender) {

                await sender.replaceTrack(screenTrack);

            } else {

                pc.addTrack(screenTrack, screenStream);

            }

        }

        const localVideo = $("local-video-tile")
            ?.querySelector("video");

        if (localVideo) {
            localVideo.srcObject = screenStream;
            localVideo.classList.remove("mirror");
        }

        isScreenSharing = true;

        screenTrack.onended = () => {
            stopScreenShare();
        };

        updateControls();

        showToast("اشتراک‌گذاری صفحه شروع شد.");

    } catch (error) {

        console.error("Screen sharing error:", error);

        showToast("اشتراک‌گذاری صفحه لغو شد یا امکان‌پذیر نیست.");

    }

}


async function stopScreenShare() {

    if (!isScreenSharing) return;

    if (screenStream) {

        screenStream.getTracks().forEach(track => {
            track.stop();
        });

    }

    screenStream = null;

    const cameraTrack = localStream
        ?.getVideoTracks()
        .find(track => track.readyState === "live");

    for (const pc of peers.values()) {

        const sender = pc
            .getSenders()
            .find(s => s.track?.kind === "video");

        if (sender) {

            await sender.replaceTrack(
                cameraTrack || null
            );

        }

    }

    const localVideo = $("local-video-tile")
        ?.querySelector("video");

    if (localVideo) {

        localVideo.srcObject = localStream;
        localVideo.classList.add("mirror");

    }

    isScreenSharing = false;

    updateControls();

    showToast("اشتراک‌گذاری صفحه متوقف شد.");

}


/* =========================================
   RAISE HAND
========================================= */

$("handBtn").addEventListener("click", () => {

    handRaised = !handRaised;

    socket.emit("raise-hand");

    updateControls();

    showToast(
        handRaised
            ? "دستت را بالا بردی."
            : "دستت را پایین آوردی."
    );

});


/* =========================================
   MEDIA STATUS
========================================= */

function notifyMediaStatus() {

    if (!socket.connected || !currentRoom) return;

    socket.emit("update-media-status", {
        mic: isMicOn,
        cam: isCamOn
    });

}


function updateControls() {

    $("micBtn").classList.toggle("active", isMicOn);
    $("micBtn").classList.toggle("off", !isMicOn);

    $("camBtn").classList.toggle("active", isCamOn);
    $("camBtn").classList.toggle("off", !isCamOn);

    $("screenBtn").classList.toggle(
        "active",
        isScreenSharing
    );

    $("handBtn").classList.toggle(
        "active",
        handRaised
    );

    $("micBtn").querySelector(".control-label")
        .textContent = isMicOn
            ? "میکروفون روشن"
            : "میکروفون خاموش";

    $("camBtn").querySelector(".control-label")
        .textContent = isCamOn
            ? "دوربین روشن"
            : "دوربین خاموش";

    $("screenBtn").querySelector(".control-label")
        .textContent = isScreenSharing
            ? "توقف اشتراک"
            : "اشتراک صفحه";

    $("handBtn").querySelector(".control-label")
        .textContent = handRaised
            ? "پایین آوردن دست"
            : "بالا بردن دست";

    updateLocalVideoStatus();

}


/* =========================================
   CHAT
========================================= */

$("chatForm").addEventListener("submit", event => {

    event.preventDefault();

    const input = $("chatInput");

    const message = input.value.trim();

    if (!message) return;

    if (!socket.connected) {

        showToast("اتصال به سرور برقرار نیست.");

        return;
    }

    socket.emit("chat-message", {
        message
    });

    input.value = "";

});


socket.on("chat-message", data => {

    if (!data) return;

    const welcome = document.querySelector(".chat-welcome");

    if (welcome) {
        welcome.remove();
    }

    const message = document.createElement("div");

    message.className = "message";

    if (data.senderId === currentUser?.id) {
        message.classList.add("mine");
    }

    const header = document.createElement("div");

    header.className = "message-header";

    const sender = document.createElement("strong");

    sender.textContent = data.sender || "کاربر";

    const time = document.createElement("span");

    time.textContent = new Date(data.time)
        .toLocaleTimeString("fa-IR", {
            hour: "2-digit",
            minute: "2-digit"
        });

    header.append(sender, time);

    const body = document.createElement("div");

    body.className = "message-body";

    body.textContent = data.message;

    message.append(header, body);

    $("messages").append(message);

    $("messages").scrollTop =
        $("messages").scrollHeight;

});


/* =========================================
   SIDEBAR TABS
========================================= */

document.querySelectorAll(".sidebar-tab")
    .forEach(button => {

        button.addEventListener("click", () => {

            const tab = button.dataset.tab;

            document.querySelectorAll(".sidebar-tab")
                .forEach(item => {
                    item.classList.remove("active");
                });

            button.classList.add("active");

            $("peoplePanel").classList.toggle(
                "hidden",
                tab !== "people"
            );

            $("chatPanel").classList.toggle(
                "hidden",
                tab !== "chat"
            );

        });

    });


/* =========================================
   COPY CLASS CODE
========================================= */

$("copyCode").addEventListener("click", async () => {

    const code = $("visibleCode").textContent;

    try {

        await navigator.clipboard.writeText(code);

        showToast("کد کلاس کپی شد.");

    } catch (error) {

        showToast("کپی کد امکان‌پذیر نبود.");

    }

});


/* =========================================
   LEAVE CLASS
========================================= */

$("leaveBtn").addEventListener("click", () => {

    if (!confirm("آیا مطمئنی که می‌خواهی از کلاس خارج شوی؟")) {
        return;
    }

    cleanupClass();

    socket.emit("leave-class");

    openHome();

    showToast("از کلاس خارج شدی.");

});


/* =========================================
   END CLASS
========================================= */

$("endBtn").addEventListener("click", () => {

    if (!isTeacher) return;

    if (!confirm("آیا مطمئنی که می‌خواهی کلاس را پایان بدهی؟")) {
        return;
    }

    socket.emit("end-class");

    cleanupClass();

    openHome();

    showToast("کلاس پایان یافت.");

});


socket.on("class-ended", data => {

    cleanupClass();

    openHome();

    showToast(
        data?.reason === "teacher-ended"
            ? "معلم کلاس را پایان داد."
            : "کلاس پایان یافت."
    );

});


/* =========================================
   CLEANUP
========================================= */

function cleanupClass() {

    if (isScreenSharing) {
        stopScreenShare();
    }

    for (const peerId of [...peers.keys()]) {
        closePeer(peerId);
    }

    peers.clear();
    remoteStreams.clear();
    candidateQueues.clear();

    if (localStream) {

        localStream.getTracks().forEach(track => {
            track.stop();
        });

        localStream = null;

    }

    if (screenStream) {

        screenStream.getTracks().forEach(track => {
            track.stop();
        });

        screenStream = null;

    }

    $("videoGrid").innerHTML = "";

    $("peopleList").innerHTML = "";

    $("messages").innerHTML = `
        <div class="chat-welcome">
            <div>💬</div>
            <p>به گفتگوی کلاس خوش آمدید.</p>
        </div>
    `;

    currentRoom = null;
    currentUser = null;

    isTeacher = false;

    isMicOn = false;
    isCamOn = false;

    isScreenSharing = false;
    handRaised = false;

    updateControls();

}


/* =========================================
   RECONNECTION NOTICE
========================================= */

socket.on("reconnect", () => {

    showToast(
        "اتصال به سرور دوباره برقرار شد."
    );

});


/* =========================================
   INITIALIZATION
========================================= */

document.addEventListener("DOMContentLoaded", () => {

    console.log("Classora 2.0 initialized.");

    setConnectionStatus(
        socket.connected ? "online" : "connecting",
        socket.connected ? "متصل به سرور" : "در حال اتصال..."
    );

});
