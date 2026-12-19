import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import { getAuth } from "firebase-admin/auth";
import fs from "fs";
import path from "path";
import { config } from "../config/config.js";
import { Db_Pool } from "../config/db_conn.js";

let firebaseInitialized = false;

// Firebase Admin SDK ko ek hi baar safely initialize karna
const ensureFirebaseApp = () => {
    if (!firebaseInitialized && getApps().length === 0) {
        const keyPath = path.resolve(config.firebase.serviceAccountPath);
        if (!fs.existsSync(keyPath)) {
            console.warn(`Firebase service account file not found at ${keyPath}. Firebase features disabled.`);
            return false;
        }

        const serviceAccount = JSON.parse(fs.readFileSync(keyPath, "utf8"));
        initializeApp({
            credential: cert(serviceAccount)
        });
        firebaseInitialized = true;
        console.log(`Firebase Admin SDK initialized for project: ${serviceAccount.project_id}`);
    }

    return getApps().length > 0;
};

export const getFirebaseMessaging = () => {
    return ensureFirebaseApp() ? getMessaging() : null;
};

export const getFirebaseAuth = () => {
    return ensureFirebaseApp() ? getAuth() : null;
};

// FCM data payload ko string key-value map me convert karna (FCM requirement)
const stringifyData = (data = {}) => {
    const out = {};
    Object.entries(data || {}).forEach(([k, v]) => {
        if (v !== undefined && v !== null) {
            out[k] = typeof v === "string" ? v : JSON.stringify(v);
        }
    });
    return out;
};

/**
 * Specific FCM tokens list par push notification bhejta hai
 */
export const sendPushToTokens = async ({ tokens = [], title, body, data = {} }) => {
    const uniqueTokens = [...new Set(tokens.map(t => String(t || "").trim()).filter(Boolean))];
    if (uniqueTokens.length === 0) {
        return {
            success: false,
            pushed: false,
            successCount: 0,
            failureCount: 0,
            invalidTokens: [],
            reason: "No FCM tokens found"
        };
    }

    const messaging = getFirebaseMessaging();
    if (!messaging) {
        return {
            success: false,
            pushed: false,
            successCount: 0,
            failureCount: uniqueTokens.length,
            invalidTokens: [],
            reason: "Firebase Admin SDK is not initialized"
        };
    }

    const response = await messaging.sendEachForMulticast({
        tokens: uniqueTokens,
        notification: {
            title: String(title || "Nova Beauty"),
            body: String(body || "")
        },
        data: stringifyData(data),
        android: {
            priority: "high",
            notification: {
                sound: "default",
                channelId: "nova_beauty_default"
            }
        },
        apns: {
            payload: {
                aps: {
                    sound: "default"
                }
            }
        }
    });

    const invalidTokens = [];
    const errors = [];

    response.responses.forEach((resp, idx) => {
        if (!resp.success && resp.error) {
            const code = resp.error.code || "";
            errors.push({ token: uniqueTokens[idx].slice(0, 20) + "...", code, message: resp.error.message });
            if (
                code === "messaging/registration-token-not-registered" ||
                code === "messaging/invalid-registration-token"
            ) {
                invalidTokens.push(uniqueTokens[idx]);
            }
        }
    });

    // Dead / unregistered tokens ko DB se clean kar dena
    if (invalidTokens.length > 0) {
        await Db_Pool.query("DELETE FROM user_fcm_tokens WHERE token IN (?)", [invalidTokens]);
    }

    return {
        success: response.successCount > 0,
        pushed: response.successCount > 0,
        successCount: response.successCount,
        failureCount: response.failureCount,
        invalidTokensRemoved: invalidTokens.length,
        errors
    };
};

/**
 * User ID ke sabhi registered devices par push notification bhejta hai aur notifications table me save karta hai
 */
export const sendPushToUser = async ({
    userId,
    title,
    body,
    data = {},
    saveToDb = true,
    type = "info",
    appointmentId = null,
    productOrderId = null
}) => {
    // 1. User ke sabhi FCM tokens fetch karna (user_fcm_tokens + fallback users.fcm_token)
    const [tokenRows] = await Db_Pool.query(
        "SELECT token FROM user_fcm_tokens WHERE user_id = ?",
        [userId]
    );
    const [userRows] = await Db_Pool.query(
        "SELECT fcm_token FROM users WHERE id = ? LIMIT 1",
        [userId]
    );

    const tokens = tokenRows.map(r => r.token);
    if (userRows[0]?.fcm_token) {
        tokens.push(userRows[0].fcm_token);
    }

    // 2. Push notification bhejna
    const pushResult = await sendPushToTokens({ tokens, title, body, data });

    // 3. In-app notification record save karna
    let notificationId = null;
    if (saveToDb) {
        const [insertRes] = await Db_Pool.query(
            `INSERT INTO notifications (user_id, title, message, appointment_id, product_order_id, type, is_read, is_pushed)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
            [userId, title, body, appointmentId, productOrderId, type, pushResult.pushed ? 1 : 0]
        );
        notificationId = insertRes.insertId;
    }

    return {
        notification_id: notificationId,
        ...pushResult
    };
};
