import { asyncHandler } from "../../utils/asyncHandler.js";
import { UserModel } from "../../models/user.model.js";
import { ReferralModel } from "../../models/referral.model.js";
import { config } from "../../config/config.js";
import { sendOtpSms } from "../../utils/smsService.js";
import { getFirebaseAuth } from "../../utils/firebasePush.js";
import bcrypt from "bcryptjs";
import { genToken } from "../../utils/genToken.js";
import { rolesConst, userStatus } from "../../utils/constaint.js";

// ==========================================
// 1. REGISTER (Naya Customer Account Banana + Referral Bonus)
// ==========================================
export const register = asyncHandler(async (req, res) => {
    try {
        const { name, email, phone, password, city, referral_code } = req.body;

        // Validation
        if (!name || !email || !password || !phone) {
            return res.status(400).json({ success: false, message: "Please provide all required fields" });
        }

        // Check if user already exists
        const existingUser = await UserModel.findByEmail(email);
        if (existingUser) {
            return res.status(400).json({ success: false, message: "Email is already registered" });
        }

        // Agar referral_code bheja gaya hai to pehle validate karein
        let referrer = null;
        if (referral_code && String(referral_code).trim() !== "") {
            referrer = await ReferralModel.findReferrerByCode(referral_code);
            if (!referrer) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid referral code"
                });
            }
        }

        // Hash Password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // Naye user ke liye unique REFXXXXXX code generate karein
        const ownReferralCode = await ReferralModel.generateUniqueCode();

        // Save user to MySQL (role default 'customer')
        const userId = await UserModel.create({
            name,
            email,
            phone,
            password: hashedPassword,
            city: city || null,
            referral_code: ownReferralCode,
            referred_by: referrer ? referrer.id : null,
            role: rolesConst.CUSTOMER,
            status: userStatus.ACTIVE
        });

        // Agar referral code valid tha to first-time signup ₹50 wallet bonus credit karein
        let referralResult = { applied: false, reward_amount: 0 };
        if (referrer) {
            referralResult = await ReferralModel.applySignupReferral({
                newUserId: userId,
                newUserName: name,
                newUserRole: rolesConst.CUSTOMER,
                referrer
            });
        }

        const freshUser = await UserModel.findById(userId);

        // JWT Token generate karein
        const token = genToken(userId, rolesConst.CUSTOMER);

        res.status(201).json({
            success: true,
            message: referralResult.applied
                ? `Registration successful! ₹${referralResult.reward_amount} referral bonus added to your wallet.`
                : "Registration successful",
            token,
            referral_bonus_applied: referralResult.applied,
            referral_bonus_amount: referralResult.reward_amount,
            user: {
                id: userId,
                name: freshUser?.name || name,
                email: freshUser?.email || email,
                phone: freshUser?.phone || phone,
                role: rolesConst.CUSTOMER,
                city: freshUser?.city || city || null,
                referral_code: ownReferralCode,
                wallet_balance: Number(freshUser?.wallet_balance) || 0
            }
        });
    } catch (error) {
        console.error("Register Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Helper: JS Date ya string ko bina timezone shift ke YYYY-MM-DD me convert karna
const formatDateOnly = (val) => {
    if (!val) return null;
    if (val instanceof Date) {
        return [
            val.getFullYear(),
            String(val.getMonth() + 1).padStart(2, "0"),
            String(val.getDate()).padStart(2, "0")
        ].join("-");
    }
    return String(val).slice(0, 10);
};

// ==========================================
// 2. LOGIN (Email & Password se Login)
// ==========================================
export const login = asyncHandler(async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ success: false, message: "Email and password are required" });
        }

        // User find karein
        const user = await UserModel.findByEmail(email);
        if (!user) {
            return res.status(401).json({ success: false, message: "Invalid email or password" });
        }

        // Password verify karein
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ success: false, message: "Invalid email or password" });
        }

        // Token banayein
        const token = genToken(user.id, user.role);

        res.json({
            success: true,
            message: "Login successful",
            token,
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                phone: user.phone,
                role: user.role,
                city: user.city,
                gender: user.gender || null,
                dob: formatDateOnly(user.dob),
                profile_pic: user.profile_pic || null,
                referral_code: user.referral_code || null,
                wallet_balance: Number(user.wallet_balance) || 0
            }
        });
    } catch (error) {
        console.error("Login Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// ==========================================
// 3. LOGOUT (User Logout)
// ==========================================
export const logout = asyncHandler(async (req, res) => {
    // JWT client-side (Frontend / App) par store hota hai
    res.json({
        success: true,
        message: "Logged out successfully"
    });
});

// ==========================================
// 4. GET ME (Current Logged-in User Data)
// ==========================================
export const getMe = asyncHandler(async (req, res) => {
    try {
        const user = await UserModel.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        res.json({ success: true, user });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// Helper: Phone number se clean last-10 digits nikalna (e.g., +91 9876543210 -> 9876543210)
const normalizePhone = (rawPhone) => {
    const digits = String(rawPhone || "").replace(/\D/g, "");
    return digits.length > 10 ? digits.slice(-10) : digits;
};

// Helper: 6-digit random OTP generate karna
const generateSixDigitOtp = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

// ==========================================
// 5. FORGOT PASSWORD (POST /api/v1/auth/forgot-password)
// Registered email (ya phone) par 6-digit password reset OTP generate karta hai
// ==========================================
export const forgotPassword = asyncHandler(async (req, res) => {
    const { email, phone } = req.body;

    if (!email && !phone) {
        return res.status(400).json({
            success: false,
            message: "Registered email or phone number is required"
        });
    }

    // User lookup email ya phone se karein
    const user = email
        ? await UserModel.findByEmail(String(email).trim())
        : await UserModel.findByPhone(String(phone).trim());

    if (!user) {
        return res.status(404).json({
            success: false,
            message: "No account found with this email or phone number"
        });
    }

    if (!user.email) {
        return res.status(400).json({
            success: false,
            message: "This account has no email linked. Please login via Phone OTP."
        });
    }

    // 6-digit reset OTP generate karke 15 minute ki expiry ke sath DB me save karna
    const resetOtp = generateSixDigitOtp();
    const expiresAt = Math.floor(Date.now() / 1000) + 15 * 60;
    await UserModel.savePasswordResetToken(user.email, resetOtp, expiresAt);

    // Note: Production me Email/SMTP ya SMS gateway se bhejein; testing ke liye response me return kiya gaya hai
    res.json({
        success: true,
        message: "Password reset OTP generated successfully (valid for 15 minutes)",
        email: user.email,
        expires_in_seconds: 900,
        reset_otp: resetOtp
    });
});

// ==========================================
// 6. RESET PASSWORD (POST /api/v1/auth/reset-password)
// Reset OTP verify karke user ka password update karta hai
// ==========================================
export const resetPassword = asyncHandler(async (req, res) => {
    const { email, otp, token, new_password, password } = req.body;
    const resetToken = otp || token;
    const updatedPassword = new_password || password;

    if (!email || !resetToken || !updatedPassword) {
        return res.status(400).json({
            success: false,
            message: "email, otp (or token), and new_password are required"
        });
    }

    if (String(updatedPassword).length < 6) {
        return res.status(400).json({
            success: false,
            message: "New password must be at least 6 characters long"
        });
    }

    const cleanEmail = String(email).trim();
    const record = await UserModel.findPasswordResetToken(cleanEmail, String(resetToken).trim());

    if (!record) {
        return res.status(400).json({
            success: false,
            message: "Invalid reset OTP or email"
        });
    }

    // Expiry check (Unix timestamp seconds)
    const nowUnix = Math.floor(Date.now() / 1000);
    if (record.expires_at < nowUnix) {
        await UserModel.deletePasswordResetTokens(cleanEmail);
        return res.status(400).json({
            success: false,
            message: "Reset OTP has expired. Please request a new one."
        });
    }

    // Naya password hash karke users table me update karna
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(updatedPassword, salt);
    await UserModel.updatePasswordByEmail(cleanEmail, hashedPassword);

    // Used reset token delete karein
    await UserModel.deletePasswordResetTokens(cleanEmail);

    res.json({
        success: true,
        message: "Password reset successfully. You can now login with your new password."
    });
});

// ==========================================
// 7. SEND PHONE OTP (POST /api/v1/auth/send-otp)
// Mobile number par login ke liye 6-digit OTP generate karke real SMS gateway se bhejta hai
// ==========================================
export const sendOtp = asyncHandler(async (req, res) => {
    const { phone } = req.body;
    const cleanPhone = normalizePhone(phone);

    if (!cleanPhone || cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
        return res.status(400).json({
            success: false,
            message: "Please provide a valid 10-digit Indian mobile number"
        });
    }

    // 1. 6-digit OTP generate karke 10 minute expiry ke sath phone_otps table me save karna
    const otp = generateSixDigitOtp();
    const expiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
    await UserModel.savePhoneOtp(cleanPhone, otp, expiresAt);

    // 2. Saakshi Software Bulk SMS Gateway ke through real OTP SMS bhejna
    const smsResult = await sendOtpSms(cleanPhone, otp);

    if (!smsResult.success) {
        console.error("SMS Gateway Error:", smsResult);
        return res.status(502).json({
            success: false,
            message: "Failed to send OTP SMS. Please try again.",
            gateway_error: smsResult.errorMessage
        });
    }

    const responsePayload = {
        success: true,
        message: `OTP sent successfully to +91${cleanPhone} (valid for 10 minutes)`,
        phone: cleanPhone,
        expires_in_seconds: 600,
        sms_job_id: smsResult.jobId
    };

    // Security: Production me OTP response me hide rehta hai; sirf OTP_EXPOSE_IN_RESPONSE=true par dikhega
    if (config.sms.exposeOtpInResponse) {
        responsePayload.otp = otp;
    }

    res.json(responsePayload);
});

// ==========================================
// 8. VERIFY PHONE OTP & LOGIN (POST /api/v1/auth/verify-otp)
// OTP verify karke existing customer ko login karta hai ya first-time registration + ₹50 referral bonus deta hai
// ==========================================
export const verifyOtp = asyncHandler(async (req, res) => {
    const { phone, otp, name, city, referral_code } = req.body;
    const cleanPhone = normalizePhone(phone);

    if (!cleanPhone || !otp) {
        return res.status(400).json({
            success: false,
            message: "phone and otp are required"
        });
    }

    // 1. Database me valid (non-expired & unverified) OTP verify karna
    const otpRecord = await UserModel.findValidPhoneOtp(cleanPhone, String(otp).trim());
    if (!otpRecord) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired OTP"
        });
    }

    // 2. Phone se existing user check karna; na milne par first-time registration flow chalega
    let user = await UserModel.findByPhone(cleanPhone);
    let isNewUser = false;
    let referralResult = { applied: false, reward_amount: 0 };

    if (!user) {
        isNewUser = true;

        // First-time registration ke time agar referral_code diya gaya hai to pehle validate karein
        let referrer = null;
        if (referral_code && String(referral_code).trim() !== "") {
            referrer = await ReferralModel.findReferrerByCode(referral_code);
            if (!referrer) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid referral code"
                });
            }
        }

        // OTP ko verified mark karna ab safe hai
        await UserModel.markPhoneOtpVerified(otpRecord.id);

        const salt = await bcrypt.genSalt(10);
        const randomHash = await bcrypt.hash(`otp_${cleanPhone}_${Date.now()}`, salt);
        const ownReferralCode = await ReferralModel.generateUniqueCode();
        // const displayName = name ? String(name).trim() : `Nova User ${cleanPhone.slice(-4)}`;
        const displayName = name ? String(name).trim() : "";

        const newUserId = await UserModel.create({
            name: displayName,
            email: null,
            phone: cleanPhone,
            password: randomHash,
            city: city || null,
            referral_code: ownReferralCode,
            referred_by: referrer ? referrer.id : null,
            role: rolesConst.CUSTOMER,
            status: userStatus.ACTIVE
        });

        // Agar valid referral code use hua to first-time registration par ₹50 bonus credit karein
        if (referrer) {
            referralResult = await ReferralModel.applySignupReferral({
                newUserId,
                newUserName: displayName,
                newUserRole: rolesConst.CUSTOMER,
                referrer
            });
        }

        user = await UserModel.findById(newUserId);
    } else {
        // Existing user OTP login
        await UserModel.markPhoneOtpVerified(otpRecord.id);
        if (!user.referral_code) {
            const ensured = await ReferralModel.ensureUserReferralCode(user.id);
            if (ensured) user.referral_code = ensured.referral_code;
        }
    }

    // 3. JWT Token generate karna
    const token = genToken(user.id, user.role || rolesConst.CUSTOMER);

    let msg = "OTP login successful";
    if (isNewUser) {
        msg = referralResult.applied
            ? `Account created & ₹${referralResult.reward_amount} referral bonus credited to your wallet!`
            : "Account created & logged in via OTP successfully";
    }

    res.json({
        success: true,
        message: msg,
        is_new_user: isNewUser,
        referral_bonus_applied: referralResult.applied,
        referral_bonus_amount: referralResult.reward_amount,
        token,
        user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
            city: user.city,
            gender: user.gender || null,
            dob: formatDateOnly(user.dob),
            profile_pic: user.profile_pic || null,
            referral_code: user.referral_code,
            wallet_balance: Number(user.wallet_balance) || 0
        }
    });
});

// Helper: Firebase ID token ya direct Google OAuth ID token verify karna
const verifyGoogleOrFirebaseToken = async (rawToken) => {
    // 1. Pehle Firebase Admin Auth se verify karein (agar app Firebase Auth + Google Sign-In use kar rahi ho)
    const fbAuth = getFirebaseAuth();
    if (fbAuth) {
        try {
            const decoded = await fbAuth.verifyIdToken(rawToken);
            if (decoded?.email) {
                return {
                    email: decoded.email.trim().toLowerCase(),
                    name: decoded.name || null,
                    picture: decoded.picture || null,
                    email_verified: Boolean(decoded.email_verified),
                    provider: "firebase_google"
                };
            }
        } catch {
            // Direct Google OAuth ID token ke liye fallback try karein
        }
    }

    // 2. Fallback: Google OAuth2 tokeninfo endpoint (agar app seedha google_sign_in idToken bhej rahi ho)
    const res = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(rawToken)}`,
        { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;

    const info = await res.json();
    if (!info?.email) return null;

    // Optional audience check agar .env me GOOGLE_CLIENT_ID set ho
    if (process.env.GOOGLE_CLIENT_ID && info.aud !== process.env.GOOGLE_CLIENT_ID) {
        return null;
    }

    return {
        email: String(info.email).trim().toLowerCase(),
        name: info.name || null,
        picture: info.picture || null,
        email_verified: info.email_verified === true || info.email_verified === "true",
        provider: "google_oauth"
    };
};

// ==========================================
// 9. CONTINUE WITH GOOGLE (POST /api/v1/auth/google)
// Mobile app ke Firebase / Google ID token ko verify karke Login ya Auto-Register karta hai
// ==========================================
export const googleLogin = asyncHandler(async (req, res) => {
    const rawToken = req.body.id_token || req.body.idToken || req.body.token;
    const { phone, name, city, referral_code } = req.body;

    if (!rawToken || !String(rawToken).trim()) {
        return res.status(400).json({
            success: false,
            message: "id_token (Firebase or Google ID token) is required"
        });
    }

    // 1. Token verify karna
    let googleUser;
    try {
        googleUser = await verifyGoogleOrFirebaseToken(String(rawToken).trim());
    } catch (err) {
        console.error("Google token verify error:", err.message);
        googleUser = null;
    }

    if (!googleUser || !googleUser.email) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired Google/Firebase ID token"
        });
    }

    const cleanPhone = phone ? normalizePhone(phone) : "";

    // 2. Existing user check (pehle email se, phir optional phone se)
    let user = await UserModel.findByEmail(googleUser.email);
    if (!user && cleanPhone && cleanPhone.length === 10) {
        user = await UserModel.findByPhone(cleanPhone);
    }

    let isNewUser = false;
    let referralResult = { applied: false, reward_amount: 0 };

    if (!user) {
        // First-time Google registration
        isNewUser = true;

        let referrer = null;
        if (referral_code && String(referral_code).trim() !== "") {
            referrer = await ReferralModel.findReferrerByCode(referral_code);
            if (!referrer) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid referral code"
                });
            }
        }

        const salt = await bcrypt.genSalt(10);
        const randomHash = await bcrypt.hash(`google_${googleUser.email}_${Date.now()}`, salt);
        const ownReferralCode = await ReferralModel.generateUniqueCode();
        const displayName = name
            ? String(name).trim()
            : (googleUser.name || googleUser.email.split("@")[0]);

        const newUserId = await UserModel.create({
            name: displayName,
            email: googleUser.email,
            phone: cleanPhone || "",
            password: randomHash,
            city: city || null,
            profile_pic: googleUser.picture || null,
            referral_code: ownReferralCode,
            referred_by: referrer ? referrer.id : null,
            role: rolesConst.CUSTOMER,
            status: userStatus.ACTIVE
        });

        // Agar valid referral code diya hai to ₹50 bonus credit karein
        if (referrer) {
            referralResult = await ReferralModel.applySignupReferral({
                newUserId,
                newUserName: displayName,
                newUserRole: rolesConst.CUSTOMER,
                referrer
            });
        }

        user = await UserModel.findById(newUserId);
    } else {
        // Existing user login: missing email / profile_pic / referral_code sync karein
        const updates = {};
        if (!user.email && googleUser.email) updates.email = googleUser.email;
        if (!user.profile_pic && googleUser.picture) updates.profile_pic = googleUser.picture;
        if (!user.phone && cleanPhone && cleanPhone.length === 10) updates.phone = cleanPhone;

        if (Object.keys(updates).length > 0) {
            await UserModel.updateProfile(user.id, updates);
        }

        if (!user.referral_code) {
            await ReferralModel.ensureUserReferralCode(user.id);
        }

        user = await UserModel.findById(user.id);
    }

    // 3. JWT Token generate karna
    const token = genToken(user.id, user.role || rolesConst.CUSTOMER);

    let msg = "Google login successful";
    if (isNewUser) {
        msg = referralResult.applied
            ? `Account created with Google & ₹${referralResult.reward_amount} referral bonus added to your wallet!`
            : "Account created & logged in with Google successfully";
    }

    res.status(isNewUser ? 201 : 200).json({
        success: true,
        message: msg,
        is_new_user: isNewUser,
        needs_phone: !user.phone || String(user.phone).trim() === "",
        referral_bonus_applied: referralResult.applied,
        referral_bonus_amount: referralResult.reward_amount,
        token,
        user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
            city: user.city,
            gender: user.gender || null,
            dob: formatDateOnly(user.dob),
            profile_pic: user.profile_pic || null,
            referral_code: user.referral_code,
            wallet_balance: Number(user.wallet_balance) || 0
        }
    });
});
