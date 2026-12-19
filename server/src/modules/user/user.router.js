import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import { uploadProfilePhoto } from "../../middleware/upload.middleware.js";
import {
    getUserProfile,
    updateUserProfile,
    sendDeleteAccountOtp,
    deleteUserAccount
} from "./user.controller.js";
import { saveFcmToken } from "../notification/notification.controller.js";

const router = express.Router();

// Sabhi user profile routes ke liye JWT authentication zaroori hai
router.use(verifyToken);

// 1. GET /api/v1/user/profile - Current user ki profile fetch karna
router.get("/profile", getUserProfile);

// 2. PUT & PATCH /api/v1/user/profile - User profile update karna (form-data image file ya JSON dono support)
router.put("/profile", uploadProfilePhoto, updateUserProfile);
router.patch("/profile", uploadProfilePhoto, updateUserProfile);

// 3. POST /api/v1/user/profile/photo - Dedicated profile photo upload endpoint
router.post("/profile/photo", uploadProfilePhoto, updateUserProfile);

// 4. POST /api/v1/user/fcm-token - Device FCM token save karne ka alias endpoint
router.post("/fcm-token", saveFcmToken);

// 5. POST /api/v1/user/account/send-delete-otp - Account delete confirm karne ke liye OTP bhejna
router.post("/account/send-delete-otp", sendDeleteAccountOtp);

// 6. DELETE /api/v1/user/account & /profile - OTP verify karke account soft-delete + anonymize
router.delete("/account", deleteUserAccount);
router.delete("/profile", deleteUserAccount);

export default router;
