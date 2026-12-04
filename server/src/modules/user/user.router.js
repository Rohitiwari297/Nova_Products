import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import { getUserProfile, updateUserProfile } from "./user.controller.js";

const router = express.Router();

// Sabhi user profile routes ke liye JWT authentication zaroori hai
router.use(verifyToken);

// 1. GET /api/v1/user/profile - Current user ki profile fetch karna
router.get("/profile", getUserProfile);

// 2. PUT & PATCH /api/v1/user/profile - User profile update karna
router.put("/profile", updateUserProfile);
router.patch("/profile", updateUserProfile);

export default router;
