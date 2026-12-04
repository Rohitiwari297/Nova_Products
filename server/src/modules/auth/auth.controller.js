import { asyncHandler } from "../../utils/asyncHandler.js";
import { UserModel } from "../../models/user.model.js";
import bcrypt from "bcryptjs";
import { genToken } from "../../utils/genToken.js";
import { rolesConst, userStatus } from "../../utils/constaint.js";

// ==========================================
// 1. REGISTER (Naya Customer Account Banana)
// ==========================================
export const register = asyncHandler(async (req, res) => {
    try {
        const { name, email, phone, password, city } = req.body;

        // Validation
        if (!name || !email || !password || !phone) {
            return res.status(400).json({ success: false, message: "Please provide all required fields" });
        }

        // Check if user already exists
        const existingUser = await UserModel.findByEmail(email);
        if (existingUser) {
            return res.status(400).json({ success: false, message: "Email is already registered" });
        }

        // Hash Password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // Save user to MySQL (role default 'customer')
        const userId = await UserModel.create({
            name,
            email,
            phone,
            password: hashedPassword,
            city: city || null,
            role: rolesConst.CUSTOMER,
            status: userStatus.ACTIVE
        });

        // JWT Token generate karein
        const token = genToken(userId, rolesConst.CUSTOMER);

        res.status(201).json({
            success: true,
            message: "Registration successful",
            token,
            user: { id: userId, name, email, phone, role: rolesConst.CUSTOMER, city }
        });
    } catch (error) {
        console.error("Register Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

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
                wallet_balance: user.wallet_balance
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
// Mobile number par login ke liye 6-digit OTP generate karta hai
// ==========================================
export const sendOtp = asyncHandler(async (req, res) => {
    const { phone } = req.body;
    const cleanPhone = normalizePhone(phone);

    if (!cleanPhone || cleanPhone.length < 10) {
        return res.status(400).json({
            success: false,
            message: "Please provide a valid 10-digit mobile number"
        });
    }

    // 6-digit OTP generate karke 10 minute expiry ke sath phone_otps table me save karna
    const otp = generateSixDigitOtp();
    const expiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
    await UserModel.savePhoneOtp(cleanPhone, otp, expiresAt);

    // Note: Production me SMS gateway (MSG91 / Fast2SMS / Twilio) yahan call hoga
    res.json({
        success: true,
        message: "OTP sent successfully (valid for 10 minutes)",
        phone: cleanPhone,
        expires_in_seconds: 600,
        otp
    });
});

// ==========================================
// 8. VERIFY PHONE OTP & LOGIN (POST /api/v1/auth/verify-otp)
// OTP verify karke existing customer ko login karta hai ya naya customer account create karta hai
// ==========================================
export const verifyOtp = asyncHandler(async (req, res) => {
    const { phone, otp, name, city } = req.body;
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

    // 2. OTP ko verified mark karna taaki dubara reuse na ho sake
    await UserModel.markPhoneOtpVerified(otpRecord.id);

    // 3. Phone se existing user check karna; na milne par auto-register karna
    let user = await UserModel.findByPhone(cleanPhone);
    let isNewUser = false;

    if (!user) {
        isNewUser = true;
        const salt = await bcrypt.genSalt(10);
        const randomHash = await bcrypt.hash(`otp_${cleanPhone}_${Date.now()}`, salt);

        const newUserId = await UserModel.create({
            name: name ? String(name).trim() : `Nova User ${cleanPhone.slice(-4)}`,
            email: null,
            phone: cleanPhone,
            password: randomHash,
            city: city || null,
            role: rolesConst.CUSTOMER,
            status: userStatus.ACTIVE
        });

        user = await UserModel.findById(newUserId);
    }

    // 4. JWT Token generate karna
    const token = genToken(user.id, user.role || rolesConst.CUSTOMER);

    res.json({
        success: true,
        message: isNewUser ? "Account created & logged in via OTP successfully" : "OTP login successful",
        is_new_user: isNewUser,
        token,
        user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
            city: user.city,
            wallet_balance: user.wallet_balance
        }
    });
});
