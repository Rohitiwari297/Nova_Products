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

// ========================================================
// 2. UPDATE USER PROFILE (PUT /api/v1/user/profile)
// Logged-in customer apna name, email, phone, city, address, ya profile_pic update kar sakta hai
// ========================================================
export const updateUserProfile = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { name, email, phone, city, address, address_label, profile_pic } = req.body;

    // 1. Check karein ki kam se kam ek field update ke liye aayi ho
    const hasUpdates = [name, email, phone, city, address, address_label, profile_pic].some(
        v => v !== undefined
    );
    if (!hasUpdates) {
        return res.status(400).json({
            success: false,
            message: "Please provide at least one field to update (name, email, phone, city, address, profile_pic)"
        });
    }

    // 2. Agar email update ho raha hai to duplicate check karein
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

    // 3. Agar phone update ho raha hai to duplicate check karein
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

    // 4. Profile update karein aur latest user data return karein
    await UserModel.updateProfile(userId, {
        name: name !== undefined ? String(name).trim() : undefined,
        email: email !== undefined ? (email ? String(email).trim() : null) : undefined,
        phone: phone !== undefined ? String(phone).trim() : undefined,
        city,
        address,
        address_label,
        profile_pic
    });

    const updatedUser = await UserModel.findById(userId);

    res.json({
        success: true,
        message: "Profile updated successfully",
        user: updatedUser
    });
});
