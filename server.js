"use strict";

const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: true,
        methods: ["GET", "POST"]
    },
    transports: ["polling"],
    pingInterval: 25000,
    pingTimeout: 60000,
    connectTimeout: 45000
});

const PORT = process.env.PORT || 3001;
const MAX_PEOPLE = 5;

const PUBLIC_DIR = path.join(__dirname, "public");

app.use(express.static(PUBLIC_DIR));

app.get("/api/health", (req, res) => {
    res.json({
        ok: true,
        service: "Classora",
        maxPeople: MAX_PEOPLE,
        activeRooms: rooms.size,
        publicDirectoryExists: require("fs").existsSync(PUBLIC_DIR),
        indexFileExists: require("fs").existsSync(
            path.join(PUBLIC_DIR, "index.html")
        )
    });
});

app.get("/", (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

const rooms = new Map();

function generateCode() {
    let code;

    do {
        code = "CR-" + Math.random()
            .toString(36)
            .substring(2, 7)
            .toUpperCase();
    } while (rooms.has(code));

    return code;
}

function getPeople(room) {
    return [...room.people.values()].map(person => ({
        id: person.id,
        name: person.name,
        role: person.role,
        muted: person.muted,
        cameraOff: person.cameraOff,
        handRaised: person.handRaised
    }));
}

function sendRoster(code) {
    const room = rooms.get(code);
    if (!room) return;

    io.to(code).emit("roster", getPeople(room));
}

function leaveRoom(socket) {
    const code = socket.data.roomCode;
    if (!code) return;

    const room = rooms.get(code);

    socket.leave(code);
    socket.data.roomCode = null;
    socket.data.role = null;

    if (!room) return;

    room.people.delete(socket.id);

    io.to(code).emit("peer-left", socket.id);

    if (room.people.size === 0) {
        rooms.delete(code);
        return;
    }

    sendRoster(code);
}

function endRoom(code) {
    const room = rooms.get(code);
    if (!room) return;

    io.to(code).emit("class-ended");

    for (const id of room.people.keys()) {
        const member = io.sockets.sockets.get(id);

        if (member) {
            member.leave(code);
            member.data.roomCode = null;
            member.data.role = null;
        }
    }

    rooms.delete(code);
}

io.on("connection", socket => {
    console.log("Connected:", socket.id);

    socket.on("create-class", (payload, callback) => {
        try {
            const teacherName = String(payload?.teacherName || "").trim();
            const name = String(payload?.name || "").trim();
            const subject = String(payload?.subject || "").trim();

            if (!teacherName || !name || !subject) {
                return callback({
                    ok: false,
                    error: "لطفاً تمام اطلاعات کلاس را وارد کن."
                });
            }

            leaveRoom(socket);

            const code = generateCode();

            const room = {
                code,
                name,
                subject,
                teacherId: socket.id,
                messages: [],
                people: new Map()
            };

            room.people.set(socket.id, {
                id: socket.id,
                name: teacherName,
                role: "teacher",
                muted: false,
                cameraOff: false,
                handRaised: false
            });

            rooms.set(code, room);

            socket.join(code);
            socket.data.roomCode = code;
            socket.data.role = "teacher";

            console.log("Class created:", code);

            callback({
                ok: true,
                code,
                name,
                subject,
                role: "teacher",
                people: getPeople(room),
                messages: []
            });

        } catch (error) {
            console.error("Create class error:", error);

            callback({
                ok: false,
                error: "ساخت کلاس ناموفق بود."
            });
        }
    });

    socket.on("join-class", (payload, callback) => {
        try {
            const name = String(payload?.name || "").trim();
            const code = String(payload?.code || "")
                .trim()
                .toUpperCase();

            if (!name || !code) {
                return callback({
                    ok: false,
                    error: "نام و کد کلاس را وارد کن."
                });
            }

            const room = rooms.get(code);

            if (!room) {
                return callback({
                    ok: false,
                    error: "کلاس پیدا نشد یا پایان یافته است."
                });
            }

            if (room.people.size >= MAX_PEOPLE) {
                return callback({
                    ok: false,
                    error: "ظرفیت کلاس تکمیل است."
                });
            }

            leaveRoom(socket);

            const person = {
                id: socket.id,
                name,
                role: "student",
                muted: false,
                cameraOff: false,
                handRaised: false
            };

            const existingPeople = getPeople(room);

            room.people.set(socket.id, person);

            socket.join(code);
            socket.data.roomCode = code;
            socket.data.role = "student";

            socket.to(code).emit("peer-joined", person);

            sendRoster(code);

            console.log("Joined:", name, code);

            callback({
                ok: true,
                code,
                name: room.name,
                subject: room.subject,
                role: "student",
                people: getPeople(room),
                messages: room.messages,
                previousPeople: existingPeople
            });

        } catch (error) {
            console.error("Join class error:", error);

            callback({
                ok: false,
                error: "ورود به کلاس ناموفق بود."
            });
        }
    });

    socket.on("signal", payload => {
        const code = socket.data.roomCode;
        if (!code || !payload?.target || !payload?.data) return;

        const room = rooms.get(code);

        if (!room || !room.people.has(payload.target)) return;

        io.to(payload.target).emit("signal", {
            from: socket.id,
            data: payload.data
        });
    });

    socket.on("chat-message", payload => {
        const code = socket.data.roomCode;
        if (!code) return;

        const room = rooms.get(code);
        if (!room) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        const message = String(payload?.message || "")
            .trim()
            .slice(0, 500);

        if (!message) return;

        const item = {
            sender: person.name,
            message,
            time: Date.now()
        };

        room.messages.push(item);

        if (room.messages.length > 100) {
            room.messages.shift();
        }

        io.to(code).emit("chat-message", item);
    });

    socket.on("raise-hand", () => {
        const code = socket.data.roomCode;
        if (!code) return;

        const room = rooms.get(code);
        if (!room) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        person.handRaised = !person.handRaised;

        io.to(code).emit("hand-update", {
            id: socket.id,
            name: person.name,
            raised: person.handRaised
        });

        sendRoster(code);
    });

    socket.on("update-media-status", payload => {
        const code = socket.data.roomCode;
        if (!code) return;

        const room = rooms.get(code);
        if (!room) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        person.muted = Boolean(payload?.muted);
        person.cameraOff = Boolean(payload?.cameraOff);

        sendRoster(code);
    });

    socket.on("teacher-control", payload => {
        const code = socket.data.roomCode;

        if (!code || socket.data.role !== "teacher") return;

        const room = rooms.get(code);
        if (!room) return;

        const target = room.people.get(payload?.target);

        if (!target || target.role !== "student") return;

        if (!["mute", "camera"].includes(payload?.action)) return;

        io.to(target.id).emit("control-request", {
            action: payload.action
        });
    });

    socket.on("leave-class", () => {
        if (socket.data.role === "teacher") {
            endRoom(socket.data.roomCode);
        } else {
            leaveRoom(socket);
        }
    });

    socket.on("end-class", () => {
        if (socket.data.role !== "teacher") return;

        endRoom(socket.data.roomCode);
    });

    socket.on("disconnect", reason => {
        console.log("Disconnected:", socket.id, reason);

        if (socket.data.role === "teacher") {
            endRoom(socket.data.roomCode);
        } else {
            leaveRoom(socket);
        }
    });
});

server.listen(PORT, "0.0.0.0", () => {
    console.log(`Classora running on port ${PORT}`);
});
