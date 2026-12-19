import { asyncHandler } from "../../utils/asyncHandler.js";
import { UserModel } from "../../models/user.model.js";
import { Db_Pool } from "../../config/db_conn.js";
import { config } from "../../config/config.js";
import { sendOtpSms } from "../../utils/smsService.js";

// Helper: Phone number se clean last-10 digits nikalna
const normalizePhone = (rawPhone) => {
    const digits = String(rawPhone || "").replace(/\D/g, "");
    return digits.length > 10 ? digits.slice(-10) : digits;
};

// Helper: 6-digit random OTP generate karna
const generateSixDigitOtp = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

// ========================================================
// 1. GET USER PROFILE (GET /api/v1/user/profile)
// Logged-in customer ki complete profile details fetch karna
// ========================================================
export const getUserProfile = asyncHandler(async (req, res) => {
    const user = await UserModel.findById(req.user.id);
    if (!user) {
        return res.status(404).json({
            success: false,
            message: "User profile not found"
        });
    }

    res.json({
        success: true,
        user
    });
});

// Helper: Date of Birth ko YYYY-MM-DD format me parse & validate karna
const normalizeDob = (rawDob) => {
    if (rawDob === null || rawDob === "") return null;
    const str = String(rawDob).trim();

    // Already YYYY-MM-DD ya ISO string (YYYY-MM-DDTHH:...)
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        return str.slice(0, 10);
    }

    // DD/MM/YYYY ya DD-MM-YYYY format ko YYYY-MM-DD me convert karna
    const dmyMatch = str.match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})$/);
    if (dmyMatch) {
        return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
    }

    return false;
};

// ========================================================
// 2. UPDATE USER PROFILE (PUT /api/v1/user/profile)
// Logged-in customer apna name, email, phone, city, gender, dob, address, ya profile_pic update kar sakta hai
// ========================================================
export const updateUserProfile = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const body = req.body || {};
    const {
        name,
        email,
        phone,
        city,
        gender,
        dob,
        date_of_birth,
        address,
        address_label,
        profile_pic,
        profile_photo,
        avatar,
        photo,
        image
    } = body;

    // Agar multipart/form-data se image file upload hui hai to uska public URL banayein
    let uploadedPhotoUrl;
    const uploadedFile = (Array.isArray(req.files) && req.files[0]) || req.file;
    if (uploadedFile) {
        uploadedPhotoUrl = `${req.protocol}://${req.get("host")}/uploads/profiles/${uploadedFile.filename}`;
    }

    // Frontend aliases resolve karna (uploaded file OR URL/base64 string, aur dob / date_of_birth)
    const bodyPhoto = [profile_pic, profile_photo, avatar, photo, image].find(v => v !== undefined);
    const resolvedPhoto = uploadedPhotoUrl !== undefined ? uploadedPhotoUrl : bodyPhoto;
    const resolvedDob = dob !== undefined ? dob : date_of_birth;

    // 1. Check karein ki kam se kam ek field update ke liye aayi ho
    const hasUpdates = [name, email, phone, city, gender, resolvedDob, address, address_label, resolvedPhoto].some(
        v => v !== undefined
    );
    if (!hasUpdates) {
        return res.status(400).json({
            success: false,
            message: "Please provide at least one field to update (name, email, phone, city, gender, dob, address, profile_pic)"
        });
    }

    // 2. Gender validation & formatting
    let cleanGender = undefined;
    if (gender !== undefined) {
        if (gender === null || String(gender).trim() === "") {
            cleanGender = null;
        } else {
            const g = String(gender).trim().toLowerCase();
            if (["male", "female", "other", "prefer_not_to_say"].includes(g)) {
                cleanGender = g === "prefer_not_to_say" ? "Prefer not to say" : g.charAt(0).toUpperCase() + g.slice(1);
            } else {
                return res.status(400).json({
                    success: false,
                    message: "gender must be Male, Female, or Other"
                });
            }
        }
    }

    // 3. DOB validation & YYYY-MM-DD normalization
    let cleanDob = undefined;
    if (resolvedDob !== undefined) {
        cleanDob = normalizeDob(resolvedDob);
        if (cleanDob === false || (cleanDob !== null && isNaN(Date.parse(cleanDob)))) {
            return res.status(400).json({
                success: false,
                message: "dob must be a valid date in YYYY-MM-DD (or DD/MM/YYYY) format"
            });
        }
    }

    // 4. Agar email update ho raha hai to duplicate check karein
    if (email !== undefined && email !== null && String(email).trim() !== "") {
        const cleanEmail = String(email).trim();
        const existingEmailUser = await UserModel.findOtherByEmail(cleanEmail, userId);
        if (existingEmailUser) {
            return res.status(400).json({
                success: false,
                message: "This email is already associated with another account"
            });
        }
    }

    // 5. Agar phone update ho raha hai to duplicate check karein
    if (phone !== undefined && phone !== null && String(phone).trim() !== "") {
        const cleanPhone = String(phone).trim();
        const existingPhoneUser = await UserModel.findOtherByPhone(cleanPhone, userId);
        if (existingPhoneUser) {
            return res.status(400).json({
                success: false,
                message: "This phone number is already associated with another account"
            });
        }
    }

    // 6. Profile update karein aur latest user data return karein
    await UserModel.updateProfile(userId, {
        name: name !== undefined ? String(name).trim() : undefined,
        email: email !== undefined ? (email ? String(email).trim() : null) : undefined,
        phone: phone !== undefined ? String(phone).trim() : undefined,
        city,
        gender: cleanGender,
        dob: cleanDob,
        address,
        address_label,
        profile_pic: resolvedPhoto !== undefined ? (resolvedPhoto ? String(resolvedPhoto).trim() : null) : undefined
    });

    const updatedUser = await UserModel.findById(userId);

    res.json({
        success: true,
        message: "Profile updated successfully",
        user: updatedUser
    });
});

// ========================================================
// 3A. SEND DELETE ACCOUNT OTP (POST /api/v1/user/account/send-delete-otp)
// Account delete confirm karne ke liye registered mobile number par SMS OTP bhejta hai
// ========================================================
export const sendDeleteAccountOtp = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const user = await UserModel.findById(userId);

    if (!user || (user.status || "").toLowerCase() === "deleted") {
        return res.status(404).json({
            success: false,
            message: "User account not found or already deleted"
        });
    }

    // Active booking/order ho to SMS credit bachane ke liye pehle hi block karein
    const [activeAppts] = await Db_Pool.query(
        `SELECT COUNT(*) AS cnt FROM appointments
         WHERE user_id = ?
           AND status IN ('pending', 'confirmed', 'assigned', 'accepted', 'arrived', 'in_progress')`,
        [userId]
    );
    const [activeOrders] = await Db_Pool.query(
        `SELECT COUNT(*) AS cnt FROM product_orders
         WHERE user_id = ?
           AND status IN ('pending', 'confirmed', 'assigned', 'packed', 'shipped', 'out_for_delivery')`,
        [userId]
    );

    const activeApptCount = Number(activeAppts[0]?.cnt) || 0;
    const activeOrderCount = Number(activeOrders[0]?.cnt) || 0;
    if (activeApptCount > 0 || activeOrderCount > 0) {
        return res.status(400).json({
            success: false,
            message: "Please cancel or complete your active bookings/orders before deleting your account.",
            active_appointments: activeApptCount,
            active_orders: activeOrderCount
        });
    }

    const cleanPhone = normalizePhone(user.phone);
    if (!cleanPhone || cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
        return res.status(400).json({
            success: false,
            message: "No valid 10-digit mobile number linked to this account. Delete using { \"confirm_delete\": true }."
        });
    }

    // 6-digit OTP save (10 minute expiry) aur real SMS gateway se bhejna
    const otp = generateSixDigitOtp();
    const expiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
    await UserModel.savePhoneOtp(cleanPhone, otp, expiresAt);

    const smsResult = await sendOtpSms(cleanPhone, otp);
    if (!smsResult.success) {
        console.error("Delete Account SMS Error:", smsResult);
        return res.status(502).json({
            success: false,
            message: "Failed to send OTP SMS. Please try again.",
            gateway_error: smsResult.errorMessage
        });
    }

    const maskedPhone = `${"*".repeat(6)}${cleanPhone.slice(-4)}`;
    const payload = {
        success: true,
        message: `Delete account OTP sent to +91${maskedPhone} (valid for 10 minutes)`,
        phone: maskedPhone,
        expires_in_seconds: 600,
        sms_job_id: smsResult.jobId
    };

    if (config.sms.exposeOtpInResponse) {
        payload.otp = otp;
    }

    res.json(payload);
});

// ========================================================
// 3. DELETE USER ACCOUNT (DELETE /api/v1/user/account & /api/v1/user/profile)
// OTP verify karke Play Store / App Store compliant soft-delete & PII anonymization
// ========================================================
export const deleteUserAccount = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { otp, confirm_delete } = req.body || {};

    const user = await UserModel.findById(userId);
    if (!user) {
        return res.status(404).json({
            success: false,
            message: "User account not found"
        });
    }
    if ((user.status || "").toLowerCase() === "deleted") {
        return res.status(400).json({
            success: false,
            message: "Account is already deleted"
        });
    }

    // Agar user ke paas valid mobile number linked hai to OTP verify karna mandatory hai
    const cleanPhone = normalizePhone(user.phone);
    const hasValidPhone = cleanPhone && cleanPhone.length === 10 && /^[6-9]\d{9}$/.test(cleanPhone);

    let otpRecord = null;
    if (hasValidPhone) {
        if (!otp || !String(otp).trim()) {
            return res.status(400).json({
                success: false,
                message: "OTP is required to delete your account. Please request OTP from /api/v1/user/account/send-delete-otp first."
            });
        }

        otpRecord = await UserModel.findValidPhoneOtp(cleanPhone, String(otp).trim());
        if (!otpRecord) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired OTP"
            });
        }
    } else if (confirm_delete !== true && confirm_delete !== "true") {
        // Bina phone wale Google users ke liye fallback confirmation
        return res.status(400).json({
            success: false,
            message: "Please pass { \"confirm_delete\": true } to confirm account deletion."
        });
    }

    // Soft-delete + PII anonymization (active booking/order check transaction ke andar bhi hota hai)
    const result = await UserModel.deleteCustomerAccount(userId);

    if (result.error) {
        return res.status(result.statusCode || 400).json({
            success: false,
            message: result.error,
            ...(result.active_appointments !== undefined ? {
                active_appointments: result.active_appointments,
                active_orders: result.active_orders
            } : {})
        });
    }

    if (otpRecord) {
        await UserModel.markPhoneOtpVerified(otpRecord.id);
    }

    res.json({
        success: true,
        message: "Your account has been deleted successfully."
    });
});
