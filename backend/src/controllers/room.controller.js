import mongoose from "mongoose";
import Room from "../models/room.models.js";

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
