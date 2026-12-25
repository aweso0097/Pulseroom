import { redis, isRedisReady } from "../config/redis.js";
import Message from "../models/message.models.js";
import { getRecentMessages, appendRecentMessage } from "./messageCache.services.js";
import { GoogleGenAI } from "@google/genai";
import mongoose from "mongoose";

const LOCK_TTL_SECONDS = 45;
const CONTEXT_LIMIT = 20;
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
const MAX_CONTENT_LENGTH = 4000;
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 30000


const aiLockKey = (roomId) => {
    return `room:${roomId}:ai:lock`;
}

const activeRooms = new Map();

export const extractAiPrompt = (content) => {
    if(typeof content !== "string") {
        return null;
    }
    const trimmed = content.trim();
    if(!/^@ai\s+/i.test(trimmed)) return null;

    const prompt = trimmed.slice(3).trim();
    return prompt || null;
}
export const acquireAiLock = async(roomId,streamId) => {
    if(activeRooms.has(roomId)) return false;
    activeRooms.set(roomId,{
        streamId,
        controller : null,
        abortReason : null
    });
    try {
        if(isRedisReady()) {
        const res = await redis.set(aiLockKey(roomId),streamId,"EX",LOCK_TTL_SECONDS,"NX")
        if(res !== "OK") {
            activeRooms.delete(roomId)
            return false;
        }
    }
    }catch(err) {
        console.error("Error ",err)
    }
    return true;
}
export const releaseAiLock = async(roomId,streamId) => {
    if(activeRooms.get(roomId)?.streamId === streamId) {
        activeRooms.delete(roomId)
    }
    try {
        if(isRedisReady()) {
            const RELEASE_LUA = `
                if redis.call("get", KEYS[1]) == ARGV[1] then
                    return redis.call("del", KEYS[1])
                end
                return 0`;

        await redis.eval(RELEASE_LUA, 1, aiLockKey(roomId), streamId);
                }
    }catch(err) {
        console.error("error ",err);
    }
}
export const buildRoomContext = async (roomId) => {
    try {
        const cached = await getRecentMessages(roomId);
        if (cached !== null) {
            return cached
                .slice(-CONTEXT_LIMIT)
                .map((m) => `[${m.senderType === "ai" ? "AI" : (m.sender?.username || "User")}]: ${m.content}`)
                .join("\n");
        }

        const docs = await Message.find({ roomId })
            .sort({ createdAt: -1 })
            .limit(CONTEXT_LIMIT)
            .populate("senderId", "username")
            .lean();

        return docs
            .reverse()
            .map((doc) => `[${doc.senderType === "ai" ? "AI" : (doc.senderId?.username || "User")}]: ${doc.content}`)
            .join("\n");
    } catch (err) {
        console.warn("buildRoomContext error:", err.message);
        return "";
    }
};
export const runAiStream = async ({ io, roomId, prompt, triggeredBy }) => {
    const streamObjectId = new mongoose.Types.ObjectId();
    const streamId = streamObjectId.toString();
    const locked = await acquireAiLock(roomId, streamId);
    if (!locked) {
        io.to(roomId).emit("ai:error", {
            roomId,
            streamId,
            reason: "busy"
        });
        return;
    }

    const controller = new AbortController();
    const entry = { streamId,controller, abortReason: null };
    activeRooms.set(roomId, entry);
    const timer = setTimeout(() => {
        entry.abortReason = "timeout";
        controller.abort();
    }, AI_TIMEOUT_MS);

    try {
        io.to(roomId).emit("ai:start", {
            roomId,
            streamId,
            triggeredBy
        });

        const context = await buildRoomContext(roomId);
        const stream = await ai.models.generateContentStream({
            model: MODEL,
            contents: `Recent chat:\n${context}\n\nUser question: ${prompt}`,
            config: {
                systemInstruction:
                    "You are PulseRoom's concise, helpful @ai co-pilot in a group chat. Keep answers brief and under 3500 characters.",
                abortSignal: controller.signal
            }
        });

        let fullText = "";
        for await (const chunk of stream) {
            const text = chunk.text || "";
            if (!text) continue;
            fullText += text;
            io.to(roomId).emit("ai:chunk", {
                roomId,
                streamId,
                text
            });
        }

        const finalContent = fullText.trim().slice(0, MAX_CONTENT_LENGTH);
        if (!finalContent) {
            io.to(roomId).emit("ai:error", {
                roomId,
                streamId,
                reason: "empty"
            });
            return;
        }

        const saved = await Message.create({
            _id: streamObjectId,
            roomId,
            senderId: null,
            senderType: "ai",
            content: finalContent
        });

        const aiMessage = {
            _id: saved._id,
            roomId: saved.roomId,
            sender: null,
            senderType: saved.senderType,
            content: saved.content,
            createdAt: saved.createdAt
        };

        await appendRecentMessage(roomId, aiMessage);
        io.to(roomId).emit("ai:done", {
            roomId,
            streamId,
            message: aiMessage
        });
    } catch (err) {
        console.error("runAiStream error:", err.message);
        io.to(roomId).emit("ai:error", {
            roomId,
            streamId,
            reason: entry.abortReason === "timeout" ? "timeout" : entry.abortReason === "cancel" ? "cancelled" : "error"
        });
    } finally {
        clearTimeout(timer);
        await releaseAiLock(roomId, streamId);
    }
};
export const abortLocalAiStream = (roomId) => {
    const entry = activeRooms.get(roomId);
    if (!entry?.controller) return false;
    entry.abortReason = "cancel";
    entry.controller.abort();
    return true;
};