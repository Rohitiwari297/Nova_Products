import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import {
    saveFcmToken,
    removeFcmToken,
    sendNotification,
    getMyNotifications,
    markNotificationRead
} from "./notification.controller.js";

const router = express.Router();

// Sabhi notification endpoints ke liye JWT authentication zaroori hai
router.use(verifyToken);

// 1. POST /api/v1/notifications/fcm-token - Device ka FCM token save/update karna
router.post("/fcm-token", saveFcmToken);

// 2. DELETE /api/v1/notifications/fcm-token - Logout par FCM token remove karna
router.delete("/fcm-token", removeFcmToken);

// 3. POST /api/v1/notifications/send - Push notification send karna
router.post("/send", sendNotification);

// 4. GET /api/v1/notifications - Customer ke in-app notifications dekhna
router.get("/", getMyNotifications);

// 5. PUT /api/v1/notifications/:id/read - Notification read mark karna (:id ya 'all')
router.put("/:id/read", markNotificationRead);

export default router;
