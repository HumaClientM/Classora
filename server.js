const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });
const PORT = process.env.PORT || 3001;
const MAX_PEOPLE = 5;
const rooms = new Map();

app.use(express.static("public"));
app.get("/api/health", (_req, res) => res.json({ ok: true, service: "Classora", maxPeople: MAX_PEOPLE }));

function makeCode() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}
function cleanText(value, max = 80) {
  return String(value || "").trim().replace(/[<>]/g, "").slice(0, max);
}
function roomSummary(room) {
  return [...room.people.values()].map(p => ({
    id: p.id, name: p.name, role: p.role, mic: p.mic, camera: p.camera, hand: p.hand
  }));
}
function sendRoster(code) {
  const room = rooms.get(code);
  if (room) io.to(code).emit("roster", roomSummary(room));
}

io.on("connection", socket => {
  socket.on("create-class", (payload, callback) => {
    const name = cleanText(payload?.className, 60) || "کلاس جدید";
    const subject = cleanText(payload?.subject, 60);
    let code = makeCode();
    while (rooms.has(code)) code = makeCode();
    const room = { code, name, subject, teacherId: socket.id, people: new Map(), messages: [] };
    rooms.set(code, room);
    joinRoom(socket, room, "معلم", "teacher", callback);
  });

  socket.on("join-class", (payload, callback) => {
    const code = cleanText(payload?.code, 12).toUpperCase();
    const room = rooms.get(code);
    if (!room) return callback?.({ ok: false, error: "کلاس پیدا نشد یا پایان یافته است." });
    if (room.people.size >= MAX_PEOPLE) return callback?.({ ok: false, error: "ظرفیت کلاس تکمیل است (حداکثر ۵ نفر با احتساب معلم)." });
    const name = cleanText(payload?.name, 30) || "دانش‌آموز";
    joinRoom(socket, room, name, "student", callback);
  });

  function joinRoom(sock, room, name, role, callback) {
    if (room.people.size >= MAX_PEOPLE) return callback?.({ ok: false, error: "ظرفیت کلاس تکمیل است." });
    sock.join(room.code);
    room.people.set(sock.id, { id: sock.id, name, role, mic: false, camera: false, hand: false });
    sock.data.roomCode = room.code;
    sock.data.role = role;
    callback?.({ ok: true, code: room.code, name: room.name, subject: room.subject, role, selfId: sock.id, people: roomSummary(room), messages: room.messages.slice(-50) });
    sendRoster(room.code);
    sock.to(room.code).emit("peer-joined", { id: sock.id, name, role });
  }

  socket.on("signal", ({ to, data }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !room.people.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, data });
  });

  socket.on("chat", text => {
    const room = rooms.get(socket.data.roomCode);
    const person = room?.people.get(socket.id);
    if (!room || !person) return;
    const message = { id: crypto.randomUUID(), name: person.name, role: person.role, text: cleanText(text, 500), time: new Date().toISOString() };
    if (!message.text) return;
    room.messages.push(message);
    if (room.messages.length > 100) room.messages.shift();
    io.to(room.code).emit("chat-message", message);
  });

  socket.on("presence", state => {
    const room = rooms.get(socket.data.roomCode);
    const person = room?.people.get(socket.id);
    if (!person) return;
    person.mic = !!state?.mic; person.camera = !!state?.camera;
    sendRoster(room.code);
  });

  socket.on("raise-hand", value => {
    const room = rooms.get(socket.data.roomCode);
    const person = room?.people.get(socket.id);
    if (!person) return;
    person.hand = !!value;
    sendRoster(room.code);
  });

  socket.on("teacher-control", ({ targetId, action }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.role !== "teacher" || !room.people.has(targetId)) return;
    if (!["mute", "camera-off"].includes(action)) return;
    io.to(targetId).emit("moderation", { action, by: "معلم" });
  });

  socket.on("end-class", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || socket.data.role !== "teacher") return;
    io.to(code).emit("class-ended");
    rooms.delete(code);
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    const wasTeacher = room.teacherId === socket.id;
    room.people.delete(socket.id);
    socket.to(code).emit("peer-left", { id: socket.id });
    if (wasTeacher) {
      io.to(code).emit("class-ended");
      rooms.delete(code);
    } else {
      sendRoster(code);
      if (room.people.size === 0) rooms.delete(code);
    }
  });
});

server.listen(PORT, () => console.log(`Classora running at http://localhost:${PORT}`));
