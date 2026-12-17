import { asyncHandler } from "../../utils/asyncHandler.js";
import { ReferralModel } from "../../models/referral.model.js";

// ========================================================
// 1. GET MY REFERRAL CODE, SHARE LINK & HISTORY (GET /api/v1/referrals)
// App share karne ke liye user ka unique referral code, WhatsApp share message aur earning stats deta hai
// ========================================================
export const getMyReferrals = asyncHandler(async (req, res) => {
    const dashboard = await ReferralModel.getUserReferralDashboard(req.user.id);

    if (!dashboard) {
        return res.status(404).json({
            success: false,
            message: "User not found"
        });
    }

    res.json({
        success: true,
        ...dashboard
    });
});

// ========================================================
// 2. VALIDATE REFERRAL CODE (POST /api/v1/referrals/validate)
// Registration screen par referral code valid hai ya nahi check karne ke liye (Public)
// ========================================================
export const validateReferralCode = asyncHandler(async (req, res) => {
    const { referral_code } = req.body;

    if (!referral_code || !String(referral_code).trim()) {
        return res.status(400).json({
            success: false,
            message: "referral_code is required"
        });
    }

    const settings = await ReferralModel.getReferralSettings();
    if (!settings.enabled || !settings.customer_enabled) {
        return res.status(400).json({
            success: false,
            message: "Referral program is currently paused"
        });
    }

    const referrer = await ReferralModel.findReferrerByCode(referral_code);
    if (!referrer) {
        return res.status(404).json({
            success: false,
            message: "Invalid referral code"
        });
    }

    res.json({
        success: true,
        message: `Valid referral code! You will receive ₹${settings.customer_reward} upon registration.`,
        referral_code: referrer.referral_code,
        referrer_name: referrer.name,
        reward_amount: settings.customer_reward
    });
});
