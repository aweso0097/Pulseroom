import { redis, isRedisReady } from "../config/redis.js";
import Message from "../models/message.models.js";
import { getRecentMessages, appendRecentMessage } from "./messageCache.services.js";

const LOCK_TTL_SECONDS = 45;
const CONTEXT_LIMIT  =20;

const aiLockKey = (roomId) => {
    return `room:${roomId}:ai:lock`;
}

const activeRooms = new Set();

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
    activeRooms.add(roomId);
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
    activeRooms.delete(roomId)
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