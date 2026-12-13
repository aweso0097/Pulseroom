import express from "express"
import cors from "cors"
import http from "node:http"
import { Server } from "socket.io"
import { connectDB } from "./config/db.js"
import authRoutes from "./routes/auth.routes.js"
import roomRoutes from "./routes/room.routes.js"
import { socketAuth } from "./middleware/socketAuth.middleware.js"
import { registerRoomHandlers } from "./sockets/room.socket.js"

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

const PORT = process.env.PORT || 3001;

async function startServer() {
    try {
        await connectDB();
        httpServer.listen(PORT, () => {
            console.log("Server is listening on port", PORT);
        });
    } catch (err) {
        console.error("Failed to start server:", err.message);
        process.exit(1);
    }
}

startServer();
