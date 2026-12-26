import Room from "../models/room.models.js";
import mongoose from "mongoose";
import Message from "../models/message.models.js"
import { appendRecentMessage } from "../services/messageCache.services.js";
import { getOnlineUsers, markUserOnline, markUserOffline, setUserTyping,
     clearUserTyping } from "../services/presence.services.js"
import { extractAiPrompt, runAiStream, abortLocalAiStream } from "../services/ai.services.js";
import { checkMessageRateLimit, checkAiRateLimit } from "../services/rateLimiter.services.js";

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
            const alreadyInRoom = socket.rooms.has(roomId);
            if (!alreadyInRoom) {
                await socket.join(roomId);
                console.log(`${socket.user.username}`, "joined room", roomId);
                const { changed, users } = await markUserOnline(roomId, socket.user);
                if (changed) {
                    io.to(roomId).emit("presence:update", { roomId, users });
                }
                return reply({
                    ok: true,
                    roomId,
                    onlineUsers: users
                });
            }

            const users = await getOnlineUsers(roomId);
            return reply({
                ok: true,
                roomId,
                onlineUsers: users
            });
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
                if(await clearUserTyping(roomId,socket.user)) {
                    socket.to(roomId).emit("typing:update",{
                        roomId,
                        user:socket.user,
                        isTyping:false
                    })
                }
                const { changed, users } = await markUserOffline(roomId, socket.user);
                if (changed) {
                    io.to(roomId).emit("presence:update", {
                        roomId,
                        users
                    });
                }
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
        const msgLimit = await checkMessageRateLimit(socket.user.id);
        if (!msgLimit.allowed) {
            return reply({
                ok: false,
                error: `Slow down! Try again in ${msgLimit.retryAfterSec}s.`
            });
        }
        const aiPrompt = extractAiPrompt(trimmedContent);
        if (aiPrompt) {
            const aiLimit = await checkAiRateLimit(socket.user.id);
            if (!aiLimit.allowed) {
                return reply({
                    ok: false,
                    error: `@ai limit reached (4/min). Try again in ${aiLimit.retryAfterSec}s.`
                });
            }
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
        io.to(roomId).emit("message:new", broadcastMessage);
        await appendRecentMessage(roomId, broadcastMessage);
        if (await clearUserTyping(roomId, socket.user)) {
            socket.to(roomId).emit("typing:update", {
                roomId,
                user: socket.user,
                isTyping: false
            });
        }
        if(aiPrompt) {
            runAiStream({io,roomId,prompt:aiPrompt,triggeredBy:socket.user})
            .catch((err)=>{
                console.error("runAiStream unhandeled: ",err)
            })
        }
        return reply({
            ok: true,
            message: broadcastMessage
        });
        } catch(err) {
            console.error("message:send error:", err);
            return reply ({
                ok : false,
                error : "Internal server error"
            })   
        }
    })
    socket.on("typing:start", async (payload) => {
        const { roomId } = payload || {};
        if (
            typeof roomId !== "string" ||
            !mongoose.Types.ObjectId.isValid(roomId) ||
            !socket.rooms.has(roomId)
        ) {
            return;
        }
        try {
            await setUserTyping(roomId, socket.user);
            socket.to(roomId).emit("typing:update", {
                roomId,
                user: socket.user,
                isTyping: true
            });
        } catch (err) {
            console.error("typing:start error:", err);
        }
    });

    socket.on("typing:stop", async (payload) => {
        const { roomId } = payload || {};
        if (
            typeof roomId !== "string" ||
            !mongoose.Types.ObjectId.isValid(roomId) ||
            !socket.rooms.has(roomId)
        ) {
            return;
        }
        try {
            await clearUserTyping(roomId, socket.user);
            socket.to(roomId).emit("typing:update", {
                roomId,
                user: socket.user,
                isTyping: false
            });
        } catch (err) {
            console.error("typing:stop error:", err);
        }
    });

    socket.on("disconnecting", async () => {
        const joinedRooms = [...socket.rooms].filter((r) => r !== socket.id);
        try {
            for (const roomId of joinedRooms) {
                if (await clearUserTyping(roomId, socket.user)) {
                    socket.to(roomId).emit("typing:update", {
                        roomId,
                        user: socket.user,
                        isTyping: false
                    });
                }
                const { changed, users } = await markUserOffline(roomId, socket.user);
                if (changed) {
                    io.to(roomId).emit("presence:update", { roomId, users });
                }
            }
        } catch (err) {
            console.error("disconnecting error:", err);
        }
    });
    socket.on("ai:cancel",(payload,ack)=> {
        const reply = (res) => {
            if(typeof ack === "function")
                ack(res);
        }
        const { roomId } = payload || {};
        if (
            typeof roomId !== "string" ||
            !mongoose.Types.ObjectId.isValid(roomId) ||
            !socket.rooms.has(roomId)
        ) {
            return reply ({
                ok  :false,
                error : "error"
            });
        }
        const abortedLocally = abortLocalAiStream(roomId);
        if(!abortedLocally) {
            io.serverSideEmit("ai:cancel",roomId)
        }
            return reply ({
                ok : true,
                roomId
            })
    });
}

