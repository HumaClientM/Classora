"use strict";

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3001;
const MAX_PEOPLE = 5;

const PUBLIC_DIR = path.join(__dirname, "public");

const io = new Server(server, {
    transports: ["polling"],
    pingInterval: 25000,
    pingTimeout: 60000,
    connectTimeout: 45000,
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

app.use(express.json({ limit: "1mb" }));
app.use(express.static(PUBLIC_DIR));

const rooms = new Map();

function makeCode() {
    return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function cleanText(value, maxLength = 100) {
    return String(value || "")
        .trim()
        .replace(/[<>]/g, "")
        .slice(0, maxLength);
}

function getRoomInfo(room) {
    return {
        code: room.code,
        name: room.name,
        subject: room.subject,
        people: [...room.people.values()].map(person => ({
            id: person.id,
            name: person.name,
            role: person.role,
            mic: person.mic,
            cam: person.cam,
            hand: person.hand
        }))
    };
}

function sendRoster(room) {
    io.to(room.code).emit("roster", getRoomInfo(room));
}

function reply(callback, result) {
    if (typeof callback === "function") {
        callback(result);
    }
}

function leaveRoom(socket, reason = "left") {
    const code = socket.data.roomCode;

    if (!code) return;

    const room = rooms.get(code);

    socket.leave(code);
    socket.data.roomCode = null;
    socket.data.role = null;

    if (!room) return;

    const person = room.people.get(socket.id);

    if (!person) return;

    room.people.delete(socket.id);

    if (person.role === "teacher") {
        endRoom(room, "teacher-left");
        return;
    }

    io.to(code).emit("peer-left", {
        id: socket.id,
        reason
    });

    sendRoster(room);

    console.log("Person left:", person.name, code);
}

function endRoom(room, reason = "ended") {
    if (!room || !rooms.has(room.code)) return;

    io.to(room.code).emit("class-ended", {
        reason
    });

    const sockets = io.sockets.adapter.rooms.get(room.code);

    if (sockets) {
        for (const id of [...sockets]) {
            const member = io.sockets.sockets.get(id);

            if (member) {
                member.leave(room.code);
                member.data.roomCode = null;
                member.data.role = null;
            }
        }
    }

    rooms.delete(room.code);

    console.log("Class ended:", room.code, reason);
}

app.get("/", (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

app.get("/api/health", (req, res) => {
    res.json({
        ok: true,
        service: "Classora",
        version: "2.0.0",
        maxPeople: MAX_PEOPLE,
        activeRooms: rooms.size,
        socketTransport: "polling",
        publicDirectoryExists: require("fs").existsSync(PUBLIC_DIR),
        indexFileExists: require("fs").existsSync(
            path.join(PUBLIC_DIR, "index.html")
        )
    });
});

io.on("connection", socket => {
    console.log("Client connected:", socket.id);

    socket.emit("connection-status", {
        connected: true
    });

    socket.on("create-class", (payload, callback) => {
        try {
            console.log("Received create-class:", socket.id);

            if (socket.data.roomCode) {
                leaveRoom(socket);
            }

            const name = cleanText(payload?.name, 40);
            const className = cleanText(payload?.className, 60);
            const subject = cleanText(payload?.subject, 60);

            if (!name || !className) {
                return reply(callback, {
                    ok: false,
                    error: "نام معلم و نام کلاس الزامی است."
                });
            }

            let code;

            do {
                code = makeCode();
            } while (rooms.has(code));

            const room = {
                code,
                name: className,
                subject,
                teacherId: socket.id,
                people: new Map()
            };

            room.people.set(socket.id, {
                id: socket.id,
                name,
                role: "teacher",
                mic: true,
                cam: true,
                hand: false
            });

            rooms.set(code, room);

            socket.join(code);
            socket.data.roomCode = code;
            socket.data.role = "teacher";

            console.log("Class created:", code);

            reply(callback, {
                ok: true,
                room: getRoomInfo(room),
                role: "teacher",
                selfId: socket.id
            });

            sendRoster(room);

        } catch (error) {
            console.error("Create class error:", error);

            reply(callback, {
                ok: false,
                error: "ساخت کلاس با خطا مواجه شد."
            });
        }
    });

    socket.on("join-class", (payload, callback) => {
        try {
            console.log("Received join-class:", socket.id);

            const code = cleanText(payload?.code, 10).toUpperCase();
            const name = cleanText(payload?.name, 40);

            if (!code || !name) {
                return reply(callback, {
                    ok: false,
                    error: "کد کلاس و نام شما الزامی است."
                });
            }

            const room = rooms.get(code);

            if (!room) {
                return reply(callback, {
                    ok: false,
                    error: "کلاس پیدا نشد یا قبلاً پایان یافته است."
                });
            }

            if (room.people.size >= MAX_PEOPLE) {
                return reply(callback, {
                    ok: false,
                    error: "ظرفیت کلاس تکمیل است."
                });
            }

            if (socket.data.roomCode) {
                leaveRoom(socket);
            }

            room.people.set(socket.id, {
                id: socket.id,
                name,
                role: "student",
                mic: false,
                cam: false,
                hand: false
            });

            socket.join(code);
            socket.data.roomCode = code;
            socket.data.role = "student";

            console.log("Student joined:", name, code);

            socket.to(code).emit("peer-joined", {
                id: socket.id,
                name,
                role: "student"
            });

            reply(callback, {
                ok: true,
                room: getRoomInfo(room),
                role: "student",
                selfId: socket.id
            });

            sendRoster(room);

        } catch (error) {
            console.error("Join class error:", error);

            reply(callback, {
                ok: false,
                error: "ورود به کلاس با خطا مواجه شد."
            });
        }
    });

    socket.on("signal", payload => {
        try {
            const code = socket.data.roomCode;
            if (!code) return;

            const room = rooms.get(code);
            if (!room) return;

            const target = String(payload?.target || "");

            if (!room.people.has(target)) return;
            if (!payload?.signal) return;

            io.to(target).emit("signal", {
                sender: socket.id,
                signal: payload.signal
            });

        } catch (error) {
            console.error("Signal error:", error);
        }
    });

    socket.on("chat-message", payload => {
        try {
            const code = socket.data.roomCode;
            if (!code) return;

            const room = rooms.get(code);
            if (!room) return;

            const person = room.people.get(socket.id);
            if (!person) return;

            const message = cleanText(payload?.message, 1000);

            if (!message) return;

            io.to(code).emit("chat-message", {
                id: crypto.randomUUID(),
                senderId: socket.id,
                sender: person.name,
                role: person.role,
                message,
                time: new Date().toISOString()
            });

        } catch (error) {
            console.error("Chat error:", error);
        }
    });

    socket.on("raise-hand", () => {
        const code = socket.data.roomCode;
        if (!code) return;

        const room = rooms.get(code);
        if (!room) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        person.hand = !person.hand;

        sendRoster(room);
    });

    socket.on("update-media-status", payload => {
        const code = socket.data.roomCode;
        if (!code) return;

        const room = rooms.get(code);
        if (!room) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        person.mic = Boolean(payload?.mic);
        person.cam = Boolean(payload?.cam);

        sendRoster(room);
    });

    socket.on("teacher-control", payload => {
        const code = socket.data.roomCode;
        if (!code) return;

        const room = rooms.get(code);
        if (!room) return;

        if (room.teacherId !== socket.id) return;

        const target = String(payload?.target || "");

        if (!room.people.has(target)) return;
        if (target === socket.id) return;

        const action = payload?.action;

        if (!["mute", "camera-off"].includes(action)) return;

        io.to(target).emit("moderation-request", {
            action,
            teacher: room.people.get(socket.id).name
        });
    });

    socket.on("leave-class", () => {
        leaveRoom(socket);
    });

    socket.on("end-class", () => {
        const code = socket.data.roomCode;
        if (!code) return;

        const room = rooms.get(code);
        if (!room) return;

        if (room.teacherId !== socket.id) return;

        endRoom(room, "teacher-ended");
    });

    socket.on("disconnect", reason => {
        console.log("Client disconnected:", socket.id, reason);
        leaveRoom(socket, "disconnected");
    });
});

server.listen(PORT, "0.0.0.0", () => {
    console.log("--------------------------------");
    console.log("Classora Server Started");
    console.log("Port:", PORT);
    console.log("Max People:", MAX_PEOPLE);
    console.log("Transport: polling");
    console.log("--------------------------------");
});

process.on("uncaughtException", error => {
    console.error("Uncaught exception:", error);
});

process.on("unhandledRejection", error => {
    console.error("Unhandled rejection:", error);
});
