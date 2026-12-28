const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    pingInterval: 25000,
    pingTimeout: 20000
});

const PORT = process.env.PORT || 3001;
const MAX_PEOPLE = 5;

const PUBLIC_DIR = path.join(__dirname, "public");
const INDEX_FILE = path.join(PUBLIC_DIR, "index.html");

const rooms = new Map();

// ==========================================
// EXPRESS
// ==========================================

app.use(express.json());
app.use(express.static(PUBLIC_DIR));

app.get("/api/health", (req, res) => {
    res.json({
        ok: true,
        service: "Classora",
        maxPeople: MAX_PEOPLE,
        activeRooms: rooms.size,
        publicDirectoryExists: fs.existsSync(PUBLIC_DIR),
        indexFileExists: fs.existsSync(INDEX_FILE)
    });
});

app.get("/", (req, res) => {
    if (!fs.existsSync(INDEX_FILE)) {
        return res.status(500).send("Classora: index.html not found.");
    }

    res.sendFile(INDEX_FILE);
});

// ==========================================
// HELPERS
// ==========================================

function generateCode() {
    return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function cleanText(value, maxLength = 100) {
    return String(value || "")
        .trim()
        .replace(/[<>]/g, "")
        .slice(0, maxLength);
}

function getRoom(code) {
    return rooms.get(code);
}

function getPerson(room, id) {
    return room ? room.people.get(id) : null;
}

function getRoster(room) {
    return [...room.people.values()].map(person => ({
        id: person.id,
        name: person.name,
        role: person.role,
        mic: person.mic,
        camera: person.camera,
        hand: person.hand
    }));
}

function updateRoster(room) {
    io.to(room.code).emit("roster", getRoster(room));
}

// ==========================================
// END ROOM
// ==========================================

function endRoom(room) {
    if (!room) return;

    io.to(room.code).emit("class-ended");

    for (const id of room.people.keys()) {
        const member = io.sockets.sockets.get(id);

        if (member) {
            member.leave(room.code);
            member.data.roomCode = null;
            member.data.role = null;
        }
    }

    rooms.delete(room.code);

    console.log("Class ended:", room.code);
}

// ==========================================
// LEAVE ROOM
// ==========================================

function leaveRoom(socket) {
    const code = socket.data.roomCode;

    if (!code) return;

    const room = getRoom(code);

    if (!room) {
        socket.data.roomCode = null;
        socket.data.role = null;
        socket.leave(code);
        return;
    }

    const wasTeacher = room.teacherId === socket.id;

    room.people.delete(socket.id);

    socket.leave(code);

    socket.data.roomCode = null;
    socket.data.role = null;

    console.log(
        "Leaving room:",
        socket.id,
        "Role:",
        wasTeacher ? "teacher" : "student",
        "Room:",
        code
    );

    if (wasTeacher) {
        endRoom(room);
        return;
    }

    io.to(code).emit("peer-left", {
        id: socket.id
    });

    if (room.people.size === 0) {
        rooms.delete(code);
    } else {
        updateRoster(room);
    }
}

// ==========================================
// SOCKET.IO
// ==========================================

io.on("connection", socket => {

    console.log("Connected:", socket.id);

    // ======================================
    // CREATE CLASS
    // ======================================

    socket.on("create-class", (payload = {}, callback) => {

        if (socket.data.roomCode) {
            leaveRoom(socket);
        }

        const className =
            cleanText(payload.className, 60) || "کلاس جدید";

        const subject =
            cleanText(payload.subject, 60);

        let code = generateCode();

        while (rooms.has(code)) {
            code = generateCode();
        }

        const room = {
            code,
            name: className,
            subject,
            teacherId: socket.id,
            people: new Map(),
            messages: []
        };

        const teacher = {
            id: socket.id,
            name: cleanText(payload.name, 30) || "معلم",
            role: "teacher",
            mic: false,
            camera: false,
            hand: false
        };

        room.people.set(socket.id, teacher);
        rooms.set(code, room);

        socket.join(code);

        socket.data.roomCode = code;
        socket.data.role = "teacher";

        callback?.({
            ok: true,
            code,
            name: className,
            subject,
            role: "teacher",
            selfId: socket.id,
            people: getRoster(room),
            messages: []
        });

        console.log("Class created:", code);
    });

    // ======================================
    // JOIN CLASS
    // ======================================

    socket.on("join-class", (payload = {}, callback) => {

        if (socket.data.roomCode) {
            leaveRoom(socket);
        }

        const code = cleanText(payload.code, 12).toUpperCase();
        const room = getRoom(code);

        if (!room) {
            callback?.({
                ok: false,
                error: "کلاس پیدا نشد."
            });
            return;
        }

        if (room.people.size >= MAX_PEOPLE) {
            callback?.({
                ok: false,
                error: "ظرفیت کلاس تکمیل است."
            });
            return;
        }

        const student = {
            id: socket.id,
            name: cleanText(payload.name, 30) || "دانش‌آموز",
            role: "student",
            mic: false,
            camera: false,
            hand: false
        };

        room.people.set(socket.id, student);

        socket.join(code);

        socket.data.roomCode = code;
        socket.data.role = "student";

        callback?.({
            ok: true,
            code,
            name: room.name,
            subject: room.subject,
            role: "student",
            selfId: socket.id,
            people: getRoster(room),
            messages: room.messages.slice(-50)
        });

        socket.to(code).emit("peer-joined", {
            id: socket.id,
            name: student.name,
            role: "student"
        });

        updateRoster(room);

        console.log("Student joined:", student.name, code);
    });

    // ======================================
    // LEAVE CLASS
    // ======================================

    socket.on("leave-class", callback => {

        leaveRoom(socket);

        callback?.({
            ok: true
        });
    });

    // ======================================
    // WEBRTC SIGNALING
    // ======================================

    socket.on("signal", payload => {

        const room = getRoom(socket.data.roomCode);

        if (!room || !payload) return;

        const targetId = payload.to;

        if (!room.people.has(targetId)) return;

        io.to(targetId).emit("signal", {
            from: socket.id,
            data: payload.data
        });
    });

    // ======================================
    // CHAT
    // ======================================

    socket.on("chat", text => {

        const room = getRoom(socket.data.roomCode);
        const person = getPerson(room, socket.id);

        if (!room || !person) return;

        const messageText = cleanText(text, 500);

        if (!messageText) return;

        const message = {
            id: crypto.randomUUID(),
            name: person.name,
            role: person.role,
            text: messageText,
            time: new Date().toISOString()
        };

        room.messages.push(message);

        if (room.messages.length > 100) {
            room.messages.shift();
        }

        io.to(room.code).emit("chat-message", message);
    });

    // ======================================
    // PRESENCE
    // ======================================

    socket.on("presence", state => {

        const room = getRoom(socket.data.roomCode);
        const person = getPerson(room, socket.id);

        if (!room || !person) return;

        person.mic = !!state?.mic;
        person.camera = !!state?.camera;

        updateRoster(room);
    });

    // ======================================
    // RAISE HAND
    // ======================================

    socket.on("raise-hand", value => {

        const room = getRoom(socket.data.roomCode);
        const person = getPerson(room, socket.id);

        if (!room || !person) return;

        person.hand = !!value;

        updateRoster(room);

        if (person.hand) {
            io.to(room.teacherId).emit("hand-raised", {
                id: person.id,
                name: person.name
            });
        }
    });

    // ======================================
    // TEACHER CONTROL
    // ======================================

    socket.on("teacher-control", payload => {

        const room = getRoom(socket.data.roomCode);

        if (!room) return;
        if (socket.data.role !== "teacher") return;
        if (!payload) return;

        const targetId = payload.targetId;
        const action = payload.action;

        if (!room.people.has(targetId)) return;

        if (!["mute", "camera-off"].includes(action)) {
            return;
        }

        io.to(targetId).emit("moderation", {
            action,
            by: "teacher"
        });
    });

    // ======================================
    // END CLASS
    // ======================================

    socket.on("end-class", () => {

        const room = getRoom(socket.data.roomCode);

        if (!room) return;
        if (socket.data.role !== "teacher") return;

        endRoom(room);
    });

    // ======================================
    // DISCONNECT
    // ======================================

    socket.on("disconnect", reason => {

        console.log(
            "Disconnected:",
            socket.id,
            "Reason:",
            reason,
            "Role:",
            socket.data.role || "none",
            "Room:",
            socket.data.roomCode || "none"
        );

        leaveRoom(socket);
    });

});

// ==========================================
// SERVER START
// ==========================================

server.listen(PORT, "0.0.0.0", () => {

    console.log("================================");
    console.log("       CLASSORA SERVER");
    console.log("================================");

    console.log("Port:", PORT);
    console.log("Project:", __dirname);
    console.log("Public folder:", PUBLIC_DIR);
    console.log("Index exists:", fs.existsSync(INDEX_FILE));
    console.log("Max people:", MAX_PEOPLE);

    console.log("Server started successfully!");
});
