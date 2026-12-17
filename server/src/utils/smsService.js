import { config } from "../config/config.js";

/**
 * Saakshi Software DLT SMS Gateway ke through customer ko 6-digit login OTP SMS bhejta hai.
 * Template exact DLT approved format me bhejna zaroori hai.
 */
export const sendOtpSms = async (phone10Digits, otp) => {
    const { apiUrl, user, password, senderId, channel, templateId, route, peid } = config.sms;

    if (!apiUrl || !user || !password || !senderId || !templateId) {
        return {
            success: false,
            errorCode: "CONFIG_MISSING",
            errorMessage: "SMS gateway credentials are not configured in .env"
        };
    }

    // DLT Approved Message Template (exact wording & punctuation match)
    const message = `Dear Customer, your Nova Beauty login OTP is ${otp}. This OTP is valid for 10 minutes. Please do not share it with anyone. - NOVA BEAUTY`;

    // Indian mobile number me 91 country code prefix lagana
    const digits = String(phone10Digits || "").replace(/\D/g, "");
    const formattedNumber = digits.length === 10 ? `91${digits}` : digits;

    const params = new URLSearchParams({
        user,
        password,
        senderid: senderId,
        channel,
        DCS: "0",
        flashsms: "0",
        number: formattedNumber,
        text: message,
        DLTTemplateId: templateId
    });

    if (route) params.append("route", route);
    if (peid) params.append("PEID", peid);

    const requestUrl = `${apiUrl}?${params.toString()}`;

    try {
        const response = await fetch(requestUrl, {
            method: "GET",
            signal: AbortSignal.timeout(10000)
        });

        const rawText = await response.text();
        let parsed = null;
        try {
            parsed = JSON.parse(rawText);
        } catch {
            parsed = null;
        }

        // SmartSMS gateway success check: ErrorCode "0" or "000" (ya valid JobId)
        const errorCode = parsed?.ErrorCode ? String(parsed.ErrorCode) : null;
        const isSuccess = response.ok && (errorCode === "0" || errorCode === "000");

        if (!isSuccess) {
            return {
                success: false,
                errorCode: errorCode || `HTTP_${response.status}`,
                errorMessage: parsed?.ErrorMessage || parsed?.Message || rawText || "SMS gateway rejected request",
                raw: parsed || rawText
            };
        }

        return {
            success: true,
            jobId: parsed?.JobId || null,
            errorCode,
            errorMessage: parsed?.ErrorMessage || "Done",
            raw: parsed
        };
    } catch (error) {
        return {
            success: false,
            errorCode: "NETWORK_ERROR",
            errorMessage: error.message
        };
    }
};
