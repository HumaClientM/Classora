?variant="standard" title="server.js — نسخه اصلاح‌شده Classora" id="73184"
```js
const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Server } = require("socket.io");

// ===============================
// SERVER CONFIGURATION
// ===============================

const app = express();
const server = http.createServer(app);

const io = new Server(server);

const PORT = process.env.PORT || 3001;
const MAX_PEOPLE = 5;

const PUBLIC_DIR = path.join(__dirname, "public");
const INDEX_FILE = path.join(PUBLIC_DIR, "index.html");

const rooms = new Map();

// ===============================
// STATIC FILES
// ===============================

console.log("Project directory:", __dirname);
console.log("Public directory:", PUBLIC_DIR);
console.log("Index file exists:", fs.existsSync(INDEX_FILE));

app.use(express.json());

app.use(express.static(PUBLIC_DIR));

// ===============================
// HEALTH CHECK
// ===============================

app.get("/api/health", (req, res) => {
    res.json({
        ok: true,
        service: "Classora",
        maxPeople: MAX_PEOPLE,
        publicDirectoryExists: fs.existsSync(PUBLIC_DIR),
        indexFileExists: fs.existsSync(INDEX_FILE)
    });
});

// ===============================
// HOME PAGE
// ===============================

app.get("/", (req, res) => {
    if (!fs.existsSync(INDEX_FILE)) {
        return res.status(500).send(
            "Classora Error: public/index.html was not found."
        );
    }

    res.sendFile(INDEX_FILE);
});

// ===============================
// FALLBACK 404
// ===============================

app.use((req, res) => {
    res.status(404).send("Classora: Page not found.");
});

// ===============================
// HELPER FUNCTIONS
// ===============================

function makeCode() {
    return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function cleanText(value, max = 80) {
    return String(value || "")
        .trim()
        .replace(/[<>]/g, "")
        .slice(0, max);
}

function roomSummary(room) {
    return [...room.people.values()].map(person => ({
        id: person.id,
        name: person.name,
        role: person.role,
        mic: person.mic,
        camera: person.camera,
        hand: person.hand
    }));
}

function sendRoster(code) {
    const room = rooms.get(code);

    if (room) {
        io.to(code).emit("roster", roomSummary(room));
    }
}

// ===============================
// SOCKET.IO
// ===============================

io.on("connection", socket => {

    console.log("User connected:", socket.id);

    // ---------------------------
    // JOIN ROOM HELPER
    // ---------------------------

    function joinRoom(room, name, role, callback) {

        if (room.people.size >= MAX_PEOPLE) {
            callback?.({
                ok: false,
                error: "ظرفیت کلاس تکمیل است."
            });
            return;
        }

        socket.join(room.code);

        const person = {
            id: socket.id,
            name,
            role,
            mic: false,
            camera: false,
            hand: false
        };

        room.people.set(socket.id, person);

        socket.data.roomCode = room.code;
        socket.data.role = role;

        callback?.({
            ok: true,
            code: room.code,
            name: room.name,
            subject: room.subject,
            role,
            selfId: socket.id,
            people: roomSummary(room),
            messages: room.messages.slice(-50)
        });

        sendRoster(room.code);

        socket.to(room.code).emit("peer-joined", {
            id: socket.id,
            name,
            role
        });
    }

    // ---------------------------
    // CREATE CLASS
    // ---------------------------

    socket.on("create-class", (payload = {}, callback) => {

        const name = cleanText(payload.className, 60) || "کلاس جدید";
        const subject = cleanText(payload.subject, 60);

        let code = makeCode();

        while (rooms.has(code)) {
            code = makeCode();
        }

        const room = {
            code,
            name,
            subject,
            teacherId: socket.id,
            people: new Map(),
            messages: []
        };

        rooms.set(code, room);

        joinRoom(room, "معلم", "teacher", callback);
    });

    // ---------------------------
    // JOIN CLASS
    // ---------------------------

    socket.on("join-class", (payload = {}, callback) => {

        const code = cleanText(payload.code, 12).toUpperCase();
        const room = rooms.get(code);

        if (!room) {
            callback?.({
                ok: false,
                error: "کلاس پیدا نشد یا پایان یافته است."
            });
            return;
        }

        if (room.people.size >= MAX_PEOPLE) {
            callback?.({
                ok: false,
                error: "ظرفیت کلاس تکمیل است (حداکثر ۵ نفر)."
            });
            return;
        }

        const name = cleanText(payload.name, 30) || "دانش‌آموز";

        joinRoom(room, name, "student", callback);
    });

    // ---------------------------
    // WEBRTC SIGNALING
    // ---------------------------

    socket.on("signal", payload => {

        const code = socket.data.roomCode;
        const room = rooms.get(code);

        if (!room || !payload) return;

        const targetId = payload.to;

        if (!room.people.has(targetId)) return;

        io.to(targetId).emit("signal", {
            from: socket.id,
            data: payload.data
        });
    });

    // ---------------------------
    // CHAT
    // ---------------------------

    socket.on("chat", text => {

        const room = rooms.get(socket.data.roomCode);
        const person = room?.people.get(socket.id);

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

    // ---------------------------
    // MICROPHONE / CAMERA STATUS
    // ---------------------------

    socket.on("presence", state => {

        const room = rooms.get(socket.data.roomCode);
        const person = room?.people.get(socket.id);

        if (!room || !person) return;

        person.mic = !!state?.mic;
        person.camera = !!state?.camera;

        sendRoster(room.code);
    });

    // ---------------------------
    // RAISE HAND
    // ---------------------------

    socket.on("raise-hand", value => {

        const room = rooms.get(socket.data.roomCode);
        const person = room?.people.get(socket.id);

        if (!room || !person) return;

        person.hand = !!value;

        sendRoster(room.code);

        if (person.hand) {
            io.to(room.teacherId).emit("hand-raised", {
                id: person.id,
                name: person.name
            });
        }
    });

    // ---------------------------
    // TEACHER CONTROL
    // ---------------------------

    socket.on("teacher-control", payload => {

        const room = rooms.get(socket.data.roomCode);

        if (!room) return;
        if (socket.data.role !== "teacher") return;
        if (!payload) return;

        const targetId = payload.targetId;
        const action = payload.action;

        if (!room.people.has(targetId)) return;

        if (!["mute", "camera-off"].includes(action)) return;

        io.to(targetId).emit("moderation", {
            action,
            by: "معلم"
        });
    });

    // ---------------------------
    // END CLASS
    // ---------------------------

    socket.on("end-class", () => {

        const code = socket.data.roomCode;
        const room = rooms.get(code);

        if (!room) return;
        if (socket.data.role !== "teacher") return;

        io.to(code).emit("class-ended");

        rooms.delete(code);
    });

    // ---------------------------
    // DISCONNECT
    // ---------------------------

    socket.on("disconnect", () => {

        console.log("User disconnected:", socket.id);

        const code = socket.data.roomCode;
        const room = rooms.get(code);

        if (!room) return;

        const wasTeacher = room.teacherId === socket.id;

        room.people.delete(socket.id);

        socket.to(code).emit("peer-left", {
            id: socket.id
        });

        if (wasTeacher) {

            io.to(code).emit("class-ended");

            rooms.delete(code);

        } else {

            sendRoster(code);

            if (room.people.size === 0) {
                rooms.delete(code);
            }
        }
    });

});

// ===============================
// START SERVER
// ===============================

server.listen(PORT, "0.0.0.0", () => {

    console.log("--------------------------------");
    console.log("       CLASSORA SERVER");
    console.log("--------------------------------");
    console.log("Port:", PORT);
    console.log("Public:", PUBLIC_DIR);
    console.log("Index exists:", fs.existsSync(INDEX_FILE));
    console.log("Server is running!");
});
```
