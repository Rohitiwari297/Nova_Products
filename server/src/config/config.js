import dotenv from "dotenv";
dotenv.config();

export const config = {
    port: process.env.PORT || 3001,
    db: {
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        port: Number(process.env.DB_PORT) || 3306,
    },
    sms: {
        apiUrl: process.env.SMS_API_URL || "http://bulksms.saakshisoftware.com/api/mt/SendSMS",
        user: process.env.SMS_USER,
        password: process.env.SMS_PASSWORD,
        senderId: process.env.SMS_SENDER_ID || "NOVANB",
        channel: process.env.SMS_CHANNEL || "Trans",
        templateId: process.env.SMS_TEMPLATE_ID,
        route: process.env.SMS_ROUTE || "",
        peid: process.env.SMS_PEID || "",
        exposeOtpInResponse: process.env.OTP_EXPOSE_IN_RESPONSE === "true",
    },
    firebase: {
        serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || "./src/config/firebase-adminsdk.json",
    },
};