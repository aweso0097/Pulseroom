import {redis, isRedisReady} from "../config/redis.js"

const RECENT_LIMIT = 50
const RECENT_TTL_SECONDS = 3600

const recentKey = (roomId) => {
    return `room:${roomId}:recent`
}


export const getRecentMessages = async (roomId) => {
    if (!isRedisReady()) {
        return null;
    }
    const key = recentKey(roomId);
    try {
        const raw = await redis.lrange(key, 0, -1);
        if (raw.length === 0) return null;
        return raw.map((item) => JSON.parse(item));
    } catch (err) {
        console.warn("getRecentMessages cache error:", err.message);
        if (err instanceof SyntaxError) {
            redis.del(key).catch(() => {});
        }
        return null;
    }
};

export const cacheRecentMessages = async (roomId, messages) => {
    if (!isRedisReady()) return;
    if (!Array.isArray(messages) || messages.length === 0) {
        return;
    }
    const key = recentKey(roomId);
    const serialized = messages.map((m) => JSON.stringify(m));
    try {
        await redis
            .multi()
            .del(key)
            .rpush(key, ...serialized)
            .ltrim(key, -RECENT_LIMIT, -1)
            .expire(key, RECENT_TTL_SECONDS)
            .exec();
    } catch (err) {
        console.warn("cacheRecentMessages error:", err.message);
    }
};

export const appendRecentMessage = async (roomId, message) => {
    if (!isRedisReady() || !message) {
        return;
    }
    const key = recentKey(roomId);
    const serialized = JSON.stringify(message);
    try {
        await redis
            .multi()
            .rpushx(key, serialized)
            .ltrim(key, -RECENT_LIMIT, -1)
            .expire(key, RECENT_TTL_SECONDS)
            .exec();
    } catch (err) {
        console.warn("appendRecentMessage error:", err.message);
    }
};


