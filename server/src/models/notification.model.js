import { Db_Pool } from "../config/db_conn.js";

export const NotificationModel = {
    // 1. Customer ka FCM token save/update karna (user_fcm_tokens + users.fcm_token)
    saveFcmToken: async ({ userId, role = "customer", token, platform = "android" }) => {
        const cleanToken = String(token).trim();
        const cleanPlatform = ["android", "ios", "web"].includes(String(platform).toLowerCase())
            ? String(platform).toLowerCase()
            : "android";

        await Db_Pool.query(
            `INSERT INTO user_fcm_tokens (user_id, role, token, platform)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                role = VALUES(role),
                platform = VALUES(platform),
                updated_at = CURRENT_TIMESTAMP`,
            [userId, role, cleanToken, cleanPlatform]
        );

        // Legacy users.fcm_token column me bhi latest token sync rakhein
        await Db_Pool.query(
            "UPDATE users SET fcm_token = ? WHERE id = ?",
            [cleanToken, userId]
        );

        return { user_id: userId, role, token: cleanToken, platform: cleanPlatform };
    },

    // 2. Logout par user ka specific FCM token (ya saare tokens) remove karna
    removeFcmToken: async ({ userId, token }) => {
        if (token) {
            const [res] = await Db_Pool.query(
                "DELETE FROM user_fcm_tokens WHERE user_id = ? AND token = ?",
                [userId, String(token).trim()]
            );
            await Db_Pool.query(
                "UPDATE users SET fcm_token = NULL WHERE id = ? AND fcm_token = ?",
                [userId, String(token).trim()]
            );
            return res.affectedRows > 0;
        }

        const [res] = await Db_Pool.query("DELETE FROM user_fcm_tokens WHERE user_id = ?", [userId]);
        await Db_Pool.query("UPDATE users SET fcm_token = NULL WHERE id = ?", [userId]);
        return res.affectedRows > 0;
    },

    // 3. Logged-in user ke in-app notifications aur unread_count fetch karna
    getUserNotifications: async (userId, { unreadOnly = false, page = 1, limit = 20 }) => {
        const offset = (Number(page) - 1) * Number(limit);
        const whereClauses = ["user_id = ?"];
        const params = [userId];

        if (unreadOnly) {
            whereClauses.push("is_read = 0");
        }

        const whereSQL = "WHERE " + whereClauses.join(" AND ");

        const [unreadRows] = await Db_Pool.query(
            "SELECT COUNT(*) AS unread_count FROM notifications WHERE user_id = ? AND is_read = 0",
            [userId]
        );

        const [countRows] = await Db_Pool.query(
            `SELECT COUNT(*) AS total FROM notifications ${whereSQL}`,
            params
        );

        const [rows] = await Db_Pool.query(
            `SELECT id, user_id, title, message, appointment_id, product_order_id, type, is_read, is_pushed, created_at
             FROM notifications
             ${whereSQL}
             ORDER BY id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        const total = Number(countRows[0]?.total) || 0;

        return {
            unread_count: Number(unreadRows[0]?.unread_count) || 0,
            total,
            page: Number(page),
            limit: Number(limit),
            totalPages: Math.ceil(total / Number(limit)),
            notifications: rows.map(n => ({
                ...n,
                is_read: Boolean(n.is_read),
                is_pushed: Boolean(n.is_pushed)
            }))
        };
    },

    // 4. Ek ya sabhi notifications ko read mark karna
    markAsRead: async (notificationId, userId) => {
        if (String(notificationId).toLowerCase() === "all") {
            const [res] = await Db_Pool.query(
                "UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0",
                [userId]
            );
            return { updatedCount: res.affectedRows };
        }

        const [res] = await Db_Pool.query(
            "UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?",
            [notificationId, userId]
        );
        return { updatedCount: res.affectedRows };
    }
};
