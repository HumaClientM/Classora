const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    pingInterval: 25000,
    pingTimeout: 20000,
    cors: {
        origin: true,
        methods: ["GET", "POST"]
    }
});

const PORT = process.env.PORT || 3001;
const MAX_PEOPLE = 5;
const rooms = new Map();

app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
    res.json({
        ok: true,
        service: "Classora",
        version: "2.0.0",
        maxPeople: MAX_PEOPLE,
        activeRooms: rooms.size
    });
});

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

function generateCode() {
    return "CL-" + crypto.randomBytes(3).toString("hex").toUpperCase();
}

function getPublicPeople(room) {
    return Array.from(room.people.values()).map(person => ({
        id: person.id,
        name: person.name,
        role: person.role,
        muted: person.muted,
        cameraOff: person.cameraOff,
        handRaised: person.handRaised
    }));
}

function updateRoster(room) {
    io.to(room.code).emit("roster", getPublicPeople(room));
}

function endRoom(room) {
    if (!room) return;

    io.to(room.code).emit("class-ended");

    for (const person of room.people.values()) {
        const memberSocket = io.sockets.sockets.get(person.id);

        if (memberSocket) {
            memberSocket.leave(room.code);
            memberSocket.data.roomCode = null;
            memberSocket.data.role = null;
        }
    }

    rooms.delete(room.code);
}

function leaveRoom(socket) {
    const code = socket.data.roomCode;
    if (!code) return;

    const room = rooms.get(code);

    socket.data.roomCode = null;
    socket.data.role = null;

    if (!room) return;

    const person = room.people.get(socket.id);
    if (!person) return;

    room.people.delete(socket.id);
    socket.leave(code);

    if (person.role === "teacher") {
        endRoom(room);
        return;
    }

    io.to(code).emit("peer-left", socket.id);

    if (room.people.size === 0) {
        rooms.delete(code);
    } else {
        updateRoster(room);
    }
}

io.on("connection", socket => {

    console.log("Connected:", socket.id);

    socket.data.roomCode = null;
    socket.data.role = null;

    socket.on("create-class", (data, callback) => {
        try {
            if (socket.data.roomCode) {
                leaveRoom(socket);
            }

            const name = String(data?.name || "").trim().slice(0, 40);
            const subject = String(data?.subject || "").trim().slice(0, 60);

            if (!name || !subject) {
                return callback?.({
                    ok: false,
                    error: "نام کلاس و موضوع درس الزامی است."
                });
            }

            let code = generateCode();

            while (rooms.has(code)) {
                code = generateCode();
            }

            const room = {
                code,
                name,
                subject,
                teacherId: socket.id,
                people: new Map(),
                messages: []
            };

            room.people.set(socket.id, {
                id: socket.id,
                name: String(data.teacherName || "معلم").trim().slice(0, 30),
                role: "teacher",
                muted: false,
                cameraOff: false,
                handRaised: false
            });

            rooms.set(code, room);

            socket.join(code);
            socket.data.roomCode = code;
            socket.data.role = "teacher";

            callback?.({
                ok: true,
                code,
                name,
                subject,
                role: "teacher",
                selfId: socket.id,
                people: getPublicPeople(room),
                messages: []
            });

            console.log("Class created:", code);

        } catch (error) {
            console.error(error);

            callback?.({
                ok: false,
                error: "ساخت کلاس ناموفق بود."
            });
        }
    });

    socket.on("join-class", (data, callback) => {
        try {
            if (socket.data.roomCode) {
                leaveRoom(socket);
            }

            const code = String(data?.code || "")
                .trim()
                .toUpperCase();

            const name = String(data?.name || "")
                .trim()
                .slice(0, 30);

            const room = rooms.get(code);

            if (!room) {
                return callback?.({
                    ok: false,
                    error: "کلاس پیدا نشد یا پایان یافته است."
                });
            }

            if (!name) {
                return callback?.({
                    ok: false,
                    error: "نام خود را وارد کنید."
                });
            }

            if (room.people.size >= MAX_PEOPLE) {
                return callback?.({
                    ok: false,
                    error: "ظرفیت کلاس تکمیل است."
                });
            }

            room.people.set(socket.id, {
                id: socket.id,
                name,
                role: "student",
                muted: false,
                cameraOff: false,
                handRaised: false
            });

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
                people: getPublicPeople(room),
                messages: room.messages
            });

            socket.to(code).emit("peer-joined", {
                id: socket.id,
                name,
                role: "student"
            });

            updateRoster(room);

            console.log(name, "joined:", code);

        } catch (error) {
            console.error(error);

            callback?.({
                ok: false,
                error: "ورود به کلاس ناموفق بود."
            });
        }
    });

    socket.on("signal", data => {
        const code = socket.data.roomCode;
        if (!code || !data?.target || !data?.data) return;

        const room = rooms.get(code);
        if (!room || !room.people.has(data.target)) return;

        io.to(data.target).emit("signal", {
            from: socket.id,
            data: data.data
        });
    });

    socket.on("chat-message", data => {
        const code = socket.data.roomCode;
        const room = rooms.get(code);

        if (!room) return;

        const message = String(data?.message || "")
            .trim()
            .slice(0, 1000);

        if (!message) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        const item = {
            id: crypto.randomUUID(),
            sender: person.name,
            senderId: socket.id,
            message,
            time: new Date().toISOString()
        };

        room.messages.push(item);

        if (room.messages.length > 100) {
            room.messages.shift();
        }

        io.to(code).emit("chat-message", item);
    });

    socket.on("raise-hand", () => {
        const room = rooms.get(socket.data.roomCode);
        if (!room) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        person.handRaised = !person.handRaised;

        io.to(room.code).emit("hand-update", {
            id: socket.id,
            raised: person.handRaised
        });

        updateRoster(room);
    });

    socket.on("update-media-status", data => {
        const room = rooms.get(socket.data.roomCode);
        if (!room) return;

        const person = room.people.get(socket.id);
        if (!person) return;

        person.muted = !!data?.muted;
        person.cameraOff = !!data?.cameraOff;

        updateRoster(room);
    });

    socket.on("teacher-control", data => {
        const room = rooms.get(socket.data.roomCode);

        if (!room || room.teacherId !== socket.id) return;

        const target = room.people.get(data?.target);
        if (!target || target.role !== "student") return;

        if (!["mute", "camera"].includes(data.action)) return;

        io.to(target.id).emit("control-request", {
            action: data.action
        });
    });

    socket.on("leave-class", callback => {
        leaveRoom(socket);
        callback?.({ ok: true });
    });

    socket.on("end-class", () => {
        const room = rooms.get(socket.data.roomCode);

        if (room && room.teacherId === socket.id) {
            endRoom(room);
        }
    });

    socket.on("disconnect", reason => {
        console.log("Disconnected:", socket.id, reason);
        leaveRoom(socket);
    });
});

server.listen(PORT, "0.0.0.0", () => {
    console.log("Classora v2 running on port", PORT);
});
