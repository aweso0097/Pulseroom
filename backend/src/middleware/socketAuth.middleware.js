import jwt from "jsonwebtoken";

export const socketAuth = (socket, next) => {
    let token = socket.handshake.auth?.token;

    if (!token) {
        const authHeader = socket.handshake.headers?.authorization;
        if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
            token = authHeader.slice(7).trim();
        }
    }

    if (!token || typeof token !== "string") {
        return next(new Error("Authentication error: token required"));
    }

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        socket.user = {
            id: payload.sub,
            username: payload.username
        };
        return next();
    } catch (err) {
        return next(new Error("Authentication error: invalid token"));
    }
};
