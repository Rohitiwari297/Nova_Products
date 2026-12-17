import { asyncHandler } from "../../utils/asyncHandler.js";
import { NotificationModel } from "../../models/notification.model.js";
import { sendPushToUser, sendPushToTokens } from "../../utils/firebasePush.js";

// ========================================================
// 1. SAVE / UPDATE FCM TOKEN (POST /api/v1/notifications/fcm-token)
// App start ya login ke baad user ka Firebase device token save karta hai
// ========================================================
export const saveFcmToken = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const role = req.user.role || "customer";
    const token = req.body.token || req.body.fcm_token;
    const platform = req.body.platform || req.body.device_type || "android";

    if (!token || !String(token).trim()) {
        return res.status(400).json({
            success: false,
            message: "FCM token (token or fcm_token) is required"
        });
    }

    const saved = await NotificationModel.saveFcmToken({
        userId,
        role,
        token,
        platform
    });

    res.json({
        success: true,
        message: "FCM token saved successfully",
        fcm: saved
    });
});

// ========================================================
// 2. REMOVE FCM TOKEN (DELETE /api/v1/notifications/fcm-token)
// Logout ke waqt device token remove karne ke liye
// ========================================================
export const removeFcmToken = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const token = req.body?.token || req.body?.fcm_token || req.query?.token;

    await NotificationModel.removeFcmToken({ userId, token });

    res.json({
        success: true,
        message: "FCM token removed successfully"
    });
});

// ========================================================
// 3. SEND PUSH NOTIFICATION (POST /api/v1/notifications/send)
// User ID ya direct FCM token par Firebase push notification bhejta hai
// ========================================================
export const sendNotification = asyncHandler(async (req, res) => {
    const {
        user_id,
        token,
        fcm_token,
        title,
        body,
        message,
        type = "info",
        data = {},
        appointment_id = null,
        product_order_id = null
    } = req.body;

    const notifBody = body || message;

    if (!title || !notifBody) {
        return res.status(400).json({
            success: false,
            message: "Both title and message (or body) are required"
        });
    }

    const directToken = token || fcm_token;
    const targetUserId = user_id || req.user.id;

    // Agar direct token bheja gaya hai to usi token par send karein
    if (directToken && !user_id) {
        const pushRes = await sendPushToTokens({
            tokens: [directToken],
            title,
            body: notifBody,
            data
        });

        return res.json({
            success: pushRes.success,
            message: pushRes.pushed
                ? "Push notification sent successfully"
                : `Push delivery failed: ${pushRes.reason || pushRes.errors?.[0]?.message || "Unknown error"}`,
            delivery: pushRes
        });
    }

    // User ID ke sabhi saved FCM tokens par push bhejein aur DB me log karein
    const result = await sendPushToUser({
        userId: Number(targetUserId),
        title,
        body: notifBody,
        data,
        saveToDb: true,
        type,
        appointmentId: appointment_id,
        productOrderId: product_order_id
    });

    res.status(201).json({
        success: true,
        message: result.pushed
            ? "Notification saved & push sent successfully"
            : "Notification saved to DB (no active FCM token delivered)",
        notification_id: result.notification_id,
        delivery: {
            pushed: result.pushed,
            successCount: result.successCount,
            failureCount: result.failureCount,
            errors: result.errors || []
        }
    });
});

// ========================================================
// 4. GET MY NOTIFICATIONS (GET /api/v1/notifications)
// Logged-in customer ki notifications list aur unread_count
// ========================================================
export const getMyNotifications = asyncHandler(async (req, res) => {
    const { unread_only, page = 1, limit = 20 } = req.query;

    const result = await NotificationModel.getUserNotifications(req.user.id, {
        unreadOnly: unread_only === "true" || unread_only === "1",
        page,
        limit
    });

    res.json({
        success: true,
        count: result.notifications.length,
        ...result
    });
});

// ========================================================
// 5. MARK NOTIFICATION AS READ (PUT /api/v1/notifications/:id/read)
// Single notification ya 'all' ko read mark karta hai
// ========================================================
export const markNotificationRead = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { updatedCount } = await NotificationModel.markAsRead(id, req.user.id);

    if (String(id).toLowerCase() !== "all" && updatedCount === 0) {
        return res.status(404).json({
            success: false,
            message: "Notification not found or already read"
        });
    }

    res.json({
        success: true,
        message: String(id).toLowerCase() === "all"
            ? "All notifications marked as read"
            : "Notification marked as read",
        updated_count: updatedCount
    });
});
