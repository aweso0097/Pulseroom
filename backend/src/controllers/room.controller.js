import mongoose from "mongoose";
import Room from "../models/room.models.js";
import Message from "../models/message.models.js";
import { getRecentMessages,cacheRecentMessages } from "../services/messageCache.services.js";

export const createRoom = async (req, res) => {
    const rawName = req.body?.name;

    if (!rawName || typeof rawName !== "string") {
        return res.status(400).json({ message: "Room name is required" });
    }

    const name = rawName.trim();

    if (!name) {
        return res.status(400).json({ message: "Room name is required" });
    }

    if (name.length > 100) {
        return res.status(400).json({ message: "Room name is too long" });
    }

    try {
        const room = await Room.create({
            name,
            createdBy: req.user.id,
            members: [req.user.id]
        });

        return res.status(201).json({ room });
    } catch (err) {
        console.error("createRoom error:", err);
        return res.status(500).json({ message: "Internal server error" });
    }
};

export const getMyRooms = async (req, res) => {
    try {
        const rooms = await Room.find({
            members: req.user.id
        }).sort({ createdAt: -1 });

        return res.status(200).json({ rooms });
    } catch (err) {
        console.error("getMyRooms error:", err);
        return res.status(500).json({ message: "Internal server error" });
    }
};

export const joinRoom = async (req, res) => {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ message: "Invalid Room Id" });
    }

    try {
        const room = await Room.findByIdAndUpdate(
            id,
            {
                $addToSet: {
                    members: req.user.id
                }
            },
            { returnDocument: "after" }
        );

        if (!room) {
            return res.status(404).json({ message: "Room not found" });
        }

        return res.status(200).json({ room });
    } catch (err) {
        console.error("joinRoom error:", err);
        return res.status(500).json({ message: "Internal server error" });
    }
};

export const getRoomMessages = async (req, res) => {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ message: "Invalid Room Id" });
    }

    try {
        const isMember = await Room.exists({ _id: id, members: req.user.id });
        if (!isMember) {
            return res.status(403).json({ message: "Not a member of this room" });
        }
        const cached = await getRecentMessages(id)
        if(cached !== null) {
            console.log(`[CACHE HIT] roomId:${id}`);
            return res.status(200)
                        .json ({
                            messages : cached
                        })
        }
        console.log(`[CACHE MISS] room: ${id}`)

        // Newest 50 first (uses the { roomId: 1, createdAt: -1 } index)
        const docs = await Message.find({ roomId: id })
            .sort({ createdAt: -1 })
            .limit(50)
            .populate("senderId", "username")
            .lean();

        // Reverse to chronological order (oldest -> newest) for the chat UI,
        // and match the exact shape of the live "message:new" event.
        const messages = docs.reverse().map((doc) => ({
            _id: doc._id,
            roomId: doc.roomId,
            sender: doc.senderId
                ? { id: doc.senderId._id, username: doc.senderId.username }
                : null,
            senderType: doc.senderType,
            content: doc.content,
            createdAt: doc.createdAt
        }));
        await cacheRecentMessages(id, messages);
        return res.status(200).json({ messages });
    } catch (err) {
        console.error("getRoomMessages error:", err);
        return res.status(500).json({ message: "Internal server error" });
    }
};
