import jwt from "jsonwebtoken"

export const requireAuth = async (req, res, next) => {
    const authHeader = req.headers.authorization

    if(!authHeader || !authHeader.startsWith("Bearer ")) {
        return res .status(401).json({
            message : "Missing or Invalid authorization Header"
        })
    }

    const token = authHeader.slice(7)

    try {
        const payload = jwt.verify(token,process.env.JWT_SECRET)
        req.user = {
            id : payload.sub,
            username : payload.username
        }
        next()
    }
    catch(err) {
        return res.status(401).json({message : "Invalid or expired token"})
    }
};