import Room from "../models/room.models.js";
import mongoose from "mongoose";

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
}