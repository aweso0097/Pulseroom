import Room from "../models/room.models.js";
import mongoose from "mongoose";
import Message from "../models/message.models.js"
import { appendRecentMessage } from "../services/messageCache.services.js";

export function registerRoomHandlers(io,socket) {

    socket.on("room:join", async (payload, ack) => {
        const reply = (res) => {
            if (typeof ack === "function") ack(res);
        };
        const { roomId } = payload || {};
        if (typeof roomId !== "string" ||
             !mongoose.Types.ObjectId.isValid(roomId)) {
                return reply ({
                    ok : false,
                    error: "Invalid room id"
                })
        }
        try {
            const isMember = await Room.exists({
                _id : roomId,
                members: socket.user.id
            })
            if(!isMember) {
                return reply ({
                    ok : false,
                    error: "Not a member of this room"
                })
            }
            await socket.join(roomId);
            console.log(`${socket.user.username}`, "joined room", roomId);
            return reply ({
                ok : true,
                roomId
            })
        }
        catch(err) {
            console.error("room:join error:", err);
            return reply({ ok: false, error: "Internal server error" });
        }
    });

    socket.on("room:leave", async(payload,ack) => {
        const reply = (res) => {
            if (typeof ack === "function") ack(res);
        }
        const {roomId} = payload || {};
        if(typeof roomId !== "string" || !mongoose.Types.ObjectId.isValid(roomId)) {
            return reply ({
                ok : false,
                error : "Invalid room Id"

            })
        } 
        try {
            const wasInRoom = socket.rooms.has(roomId);
            if (wasInRoom) {
                await socket.leave(roomId);
                console.log(`${socket.user.username}`, "left room", roomId);
            }
            return reply({
                ok: true,
                roomId
            });
        }
        catch (err) {
            console.error("room:leave error:", err);
            return reply({
                ok: false,
                error: "Internal server error"
            });
        }
    });

    socket.on("message:send",async(payload,ack) => {
        const reply = (res) => {
            if(typeof ack === "function") ack(res);
        };
        const {roomId,content} = payload || {}
        if(typeof roomId !== "string" || !mongoose.Types.ObjectId.isValid(roomId)) {
            return reply ({
                ok : false,
                error : "Invalid Room Id"
            })
        }
        if(typeof content !== "string") {
            return reply ({
                ok : false,
                error : "Invalid content type"
            })
        }
        const trimmedContent = content.trim()
        if(!trimmedContent) {
            return reply ({
                ok  :false,
                error : "Message cannot be empty"
            })
        }
        if(trimmedContent.length > 4000) {
            return reply ({
                ok : false,
                error : "At max 4000 characters are allowed"
            })
        }
        if(!socket.rooms.has(roomId)) {
            return reply ({
                ok : false,
                error : "Join the room first"
            })
        }
        try {
            const saved = await Message.create ({
            roomId : roomId,
            senderId : socket.user.id,
            senderType : "user",
            content : trimmedContent,        
        })
        const broadcastMessage = {
            _id : saved._id,
            roomId : saved.roomId,
            sender : {
                id : socket.user.id,
                username : socket.user.username
            },
            senderType : saved.senderType,
            content : saved.content,
            createdAt : saved.createdAt
        };
        io.to(roomId).emit("message:new",broadcastMessage)
        await appendRecentMessage(roomId,broadcastMessage)
        return reply ({
            ok : true,
            message:broadcastMessage
        })
        } catch(err) {
            console.error("message:send error:", err);
            return reply ({
                ok : false,
                error : "Internal server error"
            })   
        }
    })
}

