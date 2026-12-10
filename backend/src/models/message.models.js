import mongoose from "mongoose";

const messageSchema = new mongoose.Schema(
    {
        roomId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Room",
            required: true
        },
        senderId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        },
        senderType: {
            type: String,
            enum: ["user", "ai"],
            default: "user"
        },
        content: {
            type: String,
            required: true,
            trim: true,
            maxlength: 4000
        },
        clientMsgId: {
            type: String,
            default: null
        }
    },
    { timestamps: true }
);

messageSchema.index({ roomId: 1, createdAt: -1 });

const Message = mongoose.model("Message", messageSchema);
export default Message;
