import express from "express";
import {
    register,
    login,
    logout,
    getMe,
    forgotPassword,
    resetPassword,
    sendOtp,
    verifyOtp,
    googleLogin
} from "./auth.controller.js";
import { verifyToken } from "../../middleware/auth.middleware.js";

const router = express.Router();

// Standard Auth (Register, Login, Logout, Me)
router.post("/register", register);
router.post("/login", login);
router.post("/logout", logout);
router.get("/me", verifyToken, getMe);

// Forgot & Reset Password Routes
router.post("/forgot-password", forgotPassword);
router.post("/reset-password", resetPassword);

// Phone OTP Login Routes
router.post("/send-otp", sendOtp);
router.post("/verify-otp", verifyOtp);

// Continue with Google (Mobile App Firebase / Google OAuth ID Token)
router.post("/google", googleLogin);

export default router;