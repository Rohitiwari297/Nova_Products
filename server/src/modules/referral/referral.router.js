import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import { getMyReferrals, validateReferralCode } from "./referral.controller.js";

const router = express.Router();

// 1. GET /api/v1/referrals - Customer ka referral code, share message/link & history (Protected)
router.get("/", verifyToken, getMyReferrals);

// 2. POST /api/v1/referrals/validate - Registration ke waqt referral code verify karna (Public)
router.post("/validate", validateReferralCode);

export default router;
