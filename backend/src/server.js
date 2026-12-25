import express from "express"
import cors from "cors"
import http from "node:http"
import { Server } from "socket.io"
import { connectDB } from "./config/db.js"
import authRoutes from "./routes/auth.routes.js"
import roomRoutes from "./routes/room.routes.js"
import { socketAuth } from "./middleware/socketAuth.middleware.js"
import { registerRoomHandlers } from "./sockets/room.socket.js"
import { createAdapter } from "@socket.io/redis-adapter"
import {connectRedis, closeRedis} from "./config/redis.js"
import mongoose from "mongoose";
import { abortLocalAiStream } from "./services/ai.services.js"

const app = express()

app.use(express.json({limit : '16kb'}));

app.use(cors({
    origin: process.env.CLIENT_ORIGIN
}))

app.use("/api/auth", authRoutes)

app.use("/api/rooms",roomRoutes)

app.get("/health" , (req,res) => {
    res.json({ok : true});
})

const httpServer = http.createServer(app);

const io = new Server(httpServer, {
    cors : {
        origin : process.env.CLIENT_ORIGIN
    }
})
io.use(socketAuth)

io.on("connection",(socket) => {

    console.log((socket.id), "connected successfully")
    console.log(socket.user.username, ":",socket.user.id)
    registerRoomHandlers(io, socket)
    
    socket.on("disconnect", (reason) => {
        console.log((socket.id),"is disconnected",(reason));
    })
})
io.on("ai:cancel",(roomId) => {
    abortLocalAiStream(roomId);
});

const PORT = process.env.PORT || 3001;

async function startServer() {
    try {
        await connectDB();
        
        const {pubClient , subClient} = await connectRedis()
        io.adapter(createAdapter(pubClient,subClient))
        httpServer.listen(PORT, () => {
            console.log("Server is listening on port", PORT);
        });
    } catch (err) {
        console.error("Failed to start server:", err.message);
        process.exit(1);
    }
}

startServer();

let isShuttingDown = false;

async function shutdown(signal) {
    if (isShuttingDown) return; // ignore a second Ctrl+C while already closing
    isShuttingDown = true;
    console.log(`\nReceived ${signal}. Shutting down cleanly...`);

    try {
        await io.close();          // closes sockets + stops httpServer
        await closeRedis();        // closes app, pub, and sub Redis clients
        await mongoose.disconnect();
        process.exit(0);           // 0 = clean exit
    } catch (err) {
        console.error("Error during shutdown:", err);
        process.exit(1);           // 1 = exited with error
    }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
