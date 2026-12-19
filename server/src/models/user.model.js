import { Db_Pool } from "../config/db_conn.js";
import bcrypt from "bcryptjs";

export const UserModel = {
    // 1. Email se user find karna
    findByEmail: async (email) => {
        const [rows] = await Db_Pool.query("SELECT * FROM users WHERE email = ? LIMIT 1", [email]);
        return rows[0] || null;
    },

    // 2. Phone number se user find karna (exact ya last 10 digits match)
    findByPhone: async (phone) => {
        const digits = String(phone || "").replace(/\D/g, "");
        const last10 = digits.length > 10 ? digits.slice(-10) : digits;
        const [rows] = await Db_Pool.query(
            "SELECT * FROM users WHERE phone = ? OR RIGHT(REPLACE(REPLACE(phone, '+', ''), ' ', ''), 10) = ? LIMIT 1",
            [phone, last10]
        );
        return rows[0] || null;
    },

    // 3. Email collision check (profile update ke waqt kisi aur user ka email to nahi hai)
    findOtherByEmail: async (email, excludeUserId) => {
        const [rows] = await Db_Pool.query(
            "SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1",
            [email, excludeUserId]
        );
        return rows[0] || null;
    },

    // 4. Phone collision check (profile update ke waqt kisi aur user ka phone to nahi hai)
    findOtherByPhone: async (phone, excludeUserId) => {
        const digits = String(phone || "").replace(/\D/g, "");
        const last10 = digits.length > 10 ? digits.slice(-10) : digits;
        const [rows] = await Db_Pool.query(
            "SELECT id FROM users WHERE (phone = ? OR RIGHT(phone, 10) = ?) AND id != ? LIMIT 1",
            [phone, last10, excludeUserId]
        );
        return rows[0] || null;
    },

    // 5. User ID se safe profile fields fetch karna (gender, dob aur profile_pic ke sath)
    findById: async (id) => {
        const [rows] = await Db_Pool.query(
            `SELECT id, name, email, phone, city, gender, DATE_FORMAT(dob, '%Y-%m-%d') AS dob,
                    address, address_label, profile_pic,
                    role, status, wallet_balance, referral_code, created_at
             FROM users
             WHERE id = ?
             LIMIT 1`,
            [id]
        );
        return rows[0] || null;
    },

    // 6. Naya user create karna
    create: async (data) => {
        const [result] = await Db_Pool.query("INSERT INTO users SET ?", [data]);
        return result.insertId;
    },

    // 7. Customer profile update karna (sirf allowed fields)
    updateProfile: async (userId, fields) => {
        const allowedKeys = ["name", "email", "phone", "city", "gender", "dob", "address", "address_label", "profile_pic"];
        const updateData = {};

        allowedKeys.forEach(key => {
            if (fields[key] !== undefined) {
                updateData[key] = fields[key];
            }
        });

        if (Object.keys(updateData).length === 0) {
            return false;
        }

        const [result] = await Db_Pool.query("UPDATE users SET ? WHERE id = ?", [updateData, userId]);
        return result.affectedRows > 0;
    },

    // 8. Email ke basis par user ka password update karna
    updatePasswordByEmail: async (email, hashedPassword) => {
        const [result] = await Db_Pool.query("UPDATE users SET password = ? WHERE email = ?", [hashedPassword, email]);
        return result.affectedRows > 0;
    },

    // ========================================================
    // PASSWORD RESET HELPERS (password_resets table)
    // ========================================================
    savePasswordResetToken: async (email, token, expiresAtUnix) => {
        // Purane tokens delete karein taaki sirf latest OTP valid rahe
        await Db_Pool.query("DELETE FROM password_resets WHERE email = ?", [email]);
        await Db_Pool.query(
            "INSERT INTO password_resets (email, token, expires_at) VALUES (?, ?, ?)",
            [email, token, expiresAtUnix]
        );
    },

    findPasswordResetToken: async (email, token) => {
        const [rows] = await Db_Pool.query(
            "SELECT * FROM password_resets WHERE email = ? AND token = ? ORDER BY id DESC LIMIT 1",
            [email, token]
        );
        return rows[0] || null;
    },

    deletePasswordResetTokens: async (email) => {
        await Db_Pool.query("DELETE FROM password_resets WHERE email = ?", [email]);
    },

    // ========================================================
    // PHONE OTP LOGIN HELPERS (phone_otps table)
    // ========================================================
    savePhoneOtp: async (phone, otp, expiresAtUnix) => {
        // Purane unverified OTP clean karein
        await Db_Pool.query("DELETE FROM phone_otps WHERE phone = ?", [phone]);
        await Db_Pool.query(
            "INSERT INTO phone_otps (phone, otp, expires_at) VALUES (?, ?, ?)",
            [phone, otp, expiresAtUnix]
        );
    },

    findValidPhoneOtp: async (phone, otp) => {
        const nowUnix = Math.floor(Date.now() / 1000);
        const [rows] = await Db_Pool.query(
            `SELECT * FROM phone_otps 
             WHERE phone = ? AND otp = ? AND verified = 0 AND expires_at >= ?
             ORDER BY id DESC LIMIT 1`,
            [phone, otp, nowUnix]
        );
        return rows[0] || null;
    },

    markPhoneOtpVerified: async (otpId) => {
        await Db_Pool.query("UPDATE phone_otps SET verified = 1 WHERE id = ?", [otpId]);
    },

    // ========================================================
    // DELETE ACCOUNT (Soft Delete + Anonymize in Transaction)
    // Play Store / App Store compliant: order/invoice history preserve rakhta hai
    // ========================================================
    deleteCustomerAccount: async (userId, { password, confirm_delete } = {}) => {
        const conn = await Db_Pool.getConnection();
        try {
            await conn.beginTransaction();

            const [userRows] = await conn.query(
                "SELECT id, email, phone, password, status FROM users WHERE id = ? FOR UPDATE",
                [userId]
            );
            const user = userRows[0];
            if (!user) {
                await conn.rollback();
                return { error: "User account not found", statusCode: 404 };
            }
            if ((user.status || "").toLowerCase() === "deleted") {
                await conn.rollback();
                return { error: "Account is already deleted", statusCode: 400 };
            }

            // Security confirmation: password verify (email/password users) ya confirm_delete: true (OTP/Google users)
            const hasPassword = password !== undefined && password !== null && String(password) !== "";
            const isExplicitConfirm = confirm_delete === true || confirm_delete === "true";

            if (hasPassword) {
                const isMatch = await bcrypt.compare(String(password), user.password || "");
                if (!isMatch) {
                    await conn.rollback();
                    return { error: "Invalid password. Account deletion cancelled.", statusCode: 401 };
                }
            } else if (!isExplicitConfirm) {
                await conn.rollback();
                return {
                    error: "Confirmation required: provide your password (or confirm_delete: true for OTP/Google accounts).",
                    statusCode: 400
                };
            }

            // Active bookings / product orders check (taaki ongoing service/order break na ho)
            const [activeAppts] = await conn.query(
                `SELECT COUNT(*) AS cnt FROM appointments
                 WHERE user_id = ?
                   AND status IN ('pending', 'confirmed', 'assigned', 'accepted', 'arrived', 'in_progress')`,
                [userId]
            );
            const [activeOrders] = await conn.query(
                `SELECT COUNT(*) AS cnt FROM product_orders
                 WHERE user_id = ?
                   AND status IN ('pending', 'confirmed', 'assigned', 'packed', 'shipped', 'out_for_delivery')`,
                [userId]
            );

            const activeApptCount = Number(activeAppts[0]?.cnt) || 0;
            const activeOrderCount = Number(activeOrders[0]?.cnt) || 0;
            if (activeApptCount > 0 || activeOrderCount > 0) {
                await conn.rollback();
                return {
                    error: "Please cancel or complete your active bookings/orders before deleting your account.",
                    statusCode: 400,
                    active_appointments: activeApptCount,
                    active_orders: activeOrderCount
                };
            }

            // Ephemeral / personal data cleanup
            await conn.query("DELETE FROM user_cart WHERE user_id = ?", [userId]);
            await conn.query("DELETE FROM user_fcm_tokens WHERE user_id = ?", [userId]);
            await conn.query("DELETE FROM addresses WHERE user_id = ?", [userId]);

            if (user.email) {
                await conn.query("DELETE FROM password_resets WHERE email = ?", [user.email]);
            }
            if (user.phone) {
                const digits = String(user.phone).replace(/\D/g, "");
                const last10 = digits.length > 10 ? digits.slice(-10) : digits;
                await conn.query("DELETE FROM phone_otps WHERE phone = ? OR phone = ?", [user.phone, last10]);
            }

            // Soft delete & anonymize PII (keeps appointments/orders/invoices history intact)
            const anonymizedPhone = `del_${userId}`.slice(0, 20);
            await conn.query(
                `UPDATE users
                 SET name = 'Deleted User',
                     email = NULL,
                     phone = ?,
                     city = NULL,
                     gender = NULL,
                     dob = NULL,
                     address = NULL,
                     address_label = NULL,
                     profile_pic = NULL,
                     fcm_token = NULL,
                     referral_code = NULL,
                     status = 'deleted'
                 WHERE id = ?`,
                [anonymizedPhone, userId]
            );

            await conn.commit();
            return { success: true };
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    }
};
