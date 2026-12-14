import { Router } from "express";
import { createRoom, getMyRooms, joinRoom, getRoomMessages } from "../controllers/room.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";

const router = Router();
router.use(requireAuth);

router.post("/", createRoom);
router.get("/", getMyRooms);
router.post("/:id/join", joinRoom);
router.get("/:id/messages", getRoomMessages);

export default router;
