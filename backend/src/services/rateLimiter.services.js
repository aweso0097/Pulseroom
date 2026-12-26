import { redis,isRedisReady } from "../config/redis.js"

const RATE_LIMIT_LUA = `
    local current = redis.call("INCR", KEYS[1])
    local ttl = redis.call("TTL", KEYS[1])
    if current == 1 or ttl < 0 then
        redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
        ttl = tonumber(ARGV[1])
    end
    return { current, ttl }
`;
const checkRateLimit = async(key,maxRequests,windowSeconds) => {
    if(!isRedisReady()) {
        return {
            allowed : true,
            retryAfterSec : 0
        }
    }
    try {
        const [current,ttl]  =await redis.eval(RATE_LIMIT_LUA,1,key,windowSeconds);
        if(current > maxRequests) {
            return {
                allowed : false,
                retryAfterSec: Math.max(1,ttl)
            }
        }
        return {
            allowed : true,
            retryAfterSec:0
        }
    }catch(err) {
        console.warn("checkRateLimit error: ",err.message)
        return {
            allowed:true,
            retryAfterSec:0
        }
    }
};
export const checkMessageRateLimit = (userId) => {
    return checkRateLimit(`rl:msg:${userId}`, 15, 10);
};

export const checkAiRateLimit = async (userId) => {
    const userLimit = await checkRateLimit(`rl:ai:${userId}`, 4, 60);
    if (!userLimit.allowed) {
        return userLimit;
    }
    return checkRateLimit("rl:ai:global", 20, 60);
};