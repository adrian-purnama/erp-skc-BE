import { model, Schema, Types } from "mongoose";

export interface OtpInterface {
    otp?: string;
    userId?: Types.ObjectId;
    email?: string;
    /** Wrong guesses so far; the OTP is burned at `OTP_MAX_ATTEMPTS`. */
    attempts?: number;
    createdAt?: Date;
}

const otpSchema = new Schema<OtpInterface>({
    otp: {
        type: String,
        required: true,
    },
    userId: {
        type: Types.ObjectId,
        ref: "User",
    },
    email: {
        type: String,
        index: true,
    },
    attempts: {
        type: Number,
        default: 0,
    },
    createdAt: {
        type: Date,
        default: Date.now,
        expires: 300, // TTL: delete after 5 minutes
    },
});

export const OtpModel = model<OtpInterface>("Otp", otpSchema);
