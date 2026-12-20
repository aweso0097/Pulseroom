import { redis, isRedisReady } from "../config/redis.js";

const TYPING_TTL_SECONDS = 5;

const onlineKey = (roomId) => `room:${roomId}:online`;
const countsKey = (roomId) => `room:${roomId}:online:counts`;
const typingKey = (roomId, userId) => `room:${roomId}:typing:${userId}`;

const serializeUser = (user) =>
    JSON.stringify({
        id: user.id,
        username: user.username
    });

export const getOnlineUsers = async (roomId) => {
    if (!isRedisReady()) {
        return [];
    }
    try {
        const members = await redis.smembers(onlineKey(roomId));
        return members.map((m) => JSON.parse(m));
    } catch (err) {
        console.warn("getOnlineUsers error:", err.message);
        return [];
    }
};

export const markUserOnline = async (roomId, user) => {
    if (!isRedisReady() || !user?.id) {
        return { changed: false, users: [] };
    }
    try {
        const count = await redis.hincrby(countsKey(roomId), user.id, 1);
        if (count === 1) {
            await redis.sadd(onlineKey(roomId), serializeUser(user));
        }
        const users = await getOnlineUsers(roomId);
        return {
            changed: count === 1,
            users
        };
    } catch (err) {
        console.warn("markUserOnline error:", err.message);
        return { changed: false, users: [] };
    }
};

export const markUserOffline = async (roomId, user) => {
    if (!isRedisReady() || !user?.id) {
        return { changed: false, users: [] };
    }
    try {
        const count = await redis.hincrby(countsKey(roomId), user.id, -1);
        if (count <= 0) {
            await redis
                .multi()
                .hdel(countsKey(roomId), user.id)
                .srem(onlineKey(roomId), serializeUser(user))
                .exec();
            const users = await getOnlineUsers(roomId);
            return {
                changed: true,
                users
            };
        }
        return { changed: false, users: [] };
    } catch (err) {
        console.warn("markUserOffline error:", err.message);
        return { changed: false, users: [] };
    }
};

export const setUserTyping = async (roomId, user) => {
    if (!isRedisReady() || !user?.id) {
        return;
    }
    try {
        await redis.set(
            typingKey(roomId, user.id),
            user.username,
            "EX",
            TYPING_TTL_SECONDS
        );
    } catch (err) {
        console.warn("setUserTyping error:", err.message);
    }
};

export const clearUserTyping = async (roomId, user) => {
    if (!isRedisReady() || !user?.id) {
        return false;
    }
    try {
        const deleted = await redis.del(typingKey(roomId, user.id));
        return deleted > 0;
    } catch (err) {
        console.warn("clearUserTyping error:", err.message);
        return false;
    }
};
