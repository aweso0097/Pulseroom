import User from "../models/user.models.js";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";

function signToken(user) {
    return jwt.sign(
        {
            sub: user._id.toString(),
            username: user.username
        },
        process.env.JWT_SECRET,
        {
            expiresIn: process.env.JWT_EXPIRES_IN || "1d"
        }
    );
}

export const register = async (req, res) => {
    const { username, email, password } = req.body || {};

    if (!username || !email || !password) {
        return res.status(400).json({ message: "All fields are required" });
    }
    if (typeof password !== "string" || password.length < 6) {
        return res.status(400).json({ message: "Password must be at least 6 characters" });
    }

    try {
        const passwordHash = await bcrypt.hash(password, 10);
        const user = await User.create({
            username,
            email,
            passwordHash
        });

        const token = signToken(user);
        return res.status(201).json({
            token,
            user: {
                id: user._id,
                username: user.username,
                email: user.email
            }
        });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(409).json({
                message: "Username or email already exists"
            });
        }
        console.error("register error:", err);
        return res.status(500).json({
            message: "Internal server error"
        });
    }
};
export const login = async (req, res) => {
    const { email, password } = req.body || {};

    if (!email || typeof email !== "string" || !password || typeof password !== "string") {
        return res.status(400).json({ message: "Email and password are required" });
    }

    try {
        const user = await User.findOne({
            email: email.toLowerCase().trim()
        }).select("+passwordHash");

        if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
            return res.status(401).json({ message: "Invalid credentials" });
        }

        const token = signToken(user);
        return res.status(200).json({
            token,
            user: {
                id: user._id,
                username: user.username,
                email: user.email
            }
        });
    } catch (err) {
        console.error("login error:", err);
        return res.status(500).json({ message: "Internal server error" });
    }
};

