import { asyncHandler } from "../../utils/asyncHandler.js";
import { UserModel } from "../../models/user.model.js";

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
// 3. DELETE USER ACCOUNT (DELETE /api/v1/user/account & /api/v1/user/profile)
// Play Store / App Store compliant soft-delete & PII anonymization (with password / confirm_delete check)
// ========================================================
export const deleteUserAccount = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { password, confirm_delete } = req.body || {};
    const result = await UserModel.deleteCustomerAccount(userId, { password, confirm_delete });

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

    res.json({
        success: true,
        message: "Your account has been deleted successfully."
    });
});
