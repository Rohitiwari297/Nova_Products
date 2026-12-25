import { Db_Pool } from "../config/db_conn.js";
import crypto from "crypto";

// Helper: Website (`extra_price`/`service_extra_price`) aur API (`additional_charges_details`/`additional_charges_total`)
// dono formats ko normalize karke consistent `additional_charges` array & labels return karna
const normalizeAppointmentCharges = (row) => {
    let parsedCharges = [];
    if (row.additional_charges_details) {
        try {
            const p = JSON.parse(row.additional_charges_details);
            if (Array.isArray(p)) parsedCharges = p;
        } catch {
            parsedCharges = [];
        }
    }

    const storedTotal = Number(row.additional_charges_total) || 0;
    const serviceExtra = Number(row.service_extra_price) || 0;
    const extraPrice = Number(row.extra_price) || 0;

    if (parsedCharges.length === 0 && (serviceExtra > 0 || extraPrice > 0)) {
        const fallbackAmt = Math.round((serviceExtra > 0 ? serviceExtra : extraPrice) * 100) / 100;
        const fallbackName = row.extra_reason && String(row.extra_reason).trim()
            ? String(row.extra_reason).trim()
            : "Service Extra Charges";
        parsedCharges = [{
            id: null,
            name: fallbackName,
            description: "",
            amount: fallbackAmt
        }];
    }

    const formattedCharges = parsedCharges.map(c => {
        const amt = Math.round((Number(c.amount) || 0) * 100) / 100;
        return {
            ...c,
            amount: amt,
            label: `${c.name}: ₹${amt.toFixed(2)}`
        };
    });

    const total = Math.round(
        (storedTotal > 0 ? storedTotal : (serviceExtra > 0 ? serviceExtra : extraPrice)) * 100
    ) / 100;

    return {
        additional_charges_total: total,
        service_extra_price: total,
        additional_charges: formattedCharges,
        extra_charges_label: total > 0 ? `+ ₹${total.toFixed(2)} extra` : null
    };
};

export const BookingModel = {
    // 1. Get beauticians count for capacity check
    getCityBeauticiansCount: async (city) => {
        const [rows] = await Db_Pool.query(
            "SELECT COUNT(*) as count FROM users WHERE role = 'beautician' AND city = ? AND status = 'active'",
            [city]
        );
        return rows[0]?.count || 3;
    },

    // 2. Get booked slots for a specific date and city (grouped by hour for 1-hour slots)
    getBookedSlotsCount: async (date, city) => {
        const [rows] = await Db_Pool.query(
            `SELECT HOUR(booking_time) as slot_hour, COUNT(*) as booked_count 
             FROM appointments 
             WHERE booking_date = ? 
               AND LOWER(TRIM(city)) = LOWER(TRIM(?)) 
               AND status != 'cancelled'
             GROUP BY HOUR(booking_time)`,
            [date, city]
        );
        return rows;
    },

    // 3. Find coupon by code
    findCouponByCode: async (code) => {
        const [rows] = await Db_Pool.query(
            `SELECT * FROM vendor_coupons 
             WHERE LOWER(TRIM(code)) = LOWER(TRIM(?)) 
               AND status = 'active' 
               AND (approval_status = 'approved' OR approval_status IS NULL) 
             LIMIT 1`,
            [code]
        );
        return rows[0] || null;
    },

    // 3b. Sabhi active, approved aur non-expired coupons fetch karna (optional city filter ke sath)
    getAvailableCoupons: async (city) => {
        const [rows] = await Db_Pool.query(
            `SELECT id, code, title, subtitle, points, discount_type, discount_amount,
                    min_order_amount, max_discount_amount, usage_limit, used_count,
                    expires_at, target_cities, order_rank
             FROM vendor_coupons
             WHERE status = 'active'
               AND (approval_status = 'approved' OR approval_status IS NULL)
               AND (expires_at IS NULL OR expires_at >= CURDATE())
               AND (usage_limit IS NULL OR COALESCE(used_count, 0) < usage_limit)
             ORDER BY COALESCE(order_rank, 999) ASC, id DESC`
        );

        if (!city) return rows;

        const targetCity = String(city).trim().toLowerCase();
        return rows.filter(coupon => {
            if (!coupon.target_cities) return true;
            try {
                const parsed = JSON.parse(coupon.target_cities);
                if (!Array.isArray(parsed) || parsed.length === 0) return true;
                return parsed.some(c => {
                    const val = String(c).trim().toLowerCase();
                    return val === "all" || val === targetCity;
                });
            } catch {
                // Fallback agar target_cities plain comma-separated string ho
                const raw = String(coupon.target_cities).toLowerCase();
                return raw.includes("all") || raw.includes(targetCity);
            }
        });
    },

    // 4. Increment coupon usage count
    incrementCouponUsage: async (couponId) => {
        await Db_Pool.query(
            "UPDATE vendor_coupons SET used_count = COALESCE(used_count, 0) + 1 WHERE id = ?",
            [couponId]
        );
    },

    // 5. Create new appointment
    createAppointment: async (appointmentData) => {
        const [result] = await Db_Pool.query(
            "INSERT INTO appointments SET ?",
            [appointmentData]
        );
        return result.insertId;
    },

    // 6. Get user appointments with optional status filter
    getUserAppointments: async (userId, statusFilter) => {
        let query = `
            SELECT id, booking_id, user_id, beautician_id, service_id, service_name, services_json,
                   customer_name, customer_phone, booking_date, booking_time, amount, subtotal,
                   gst_amount, extra_price, extra_reason, service_extra_price,
                   additional_charges_total, additional_charges_details,
                   address, city, payment_method, status, otp, rating, coupon_code,
                   coupon_discount, created_at
            FROM appointments
            WHERE user_id = ?
        `;
        const params = [userId];

        if (statusFilter === "upcoming") {
            query += " AND status IN ('pending', 'assigned', 'in_progress', 'confirmed')";
        } else if (statusFilter === "completed") {
            query += " AND status = 'completed'";
        } else if (statusFilter === "cancelled") {
            query += " AND status = 'cancelled'";
        }

        query += " ORDER BY id DESC";
        const [rows] = await Db_Pool.query(query, params);
        return rows.map(row => ({
            ...row,
            ...normalizeAppointmentCharges(row)
        }));
    },

    // 7. Get single appointment details by ID or booking_id
    getAppointmentDetails: async (bookingIdentifier, userId) => {
        const isNumeric = /^\d+$/.test(bookingIdentifier);
        const whereClause = isNumeric
            ? "(a.id = ? OR a.booking_id = ?) AND a.user_id = ?"
            : "a.booking_id = ? AND a.user_id = ?";
        const params = isNumeric
            ? [bookingIdentifier, bookingIdentifier, userId]
            : [bookingIdentifier, userId];

        const [rows] = await Db_Pool.query(
            `SELECT a.*, 
                    u.email as customer_email,
                    b.name as beautician_name, 
                    b.phone as beautician_phone, 
                    b.rating as beautician_rating, 
                    b.profile_pic as beautician_image,
                    b.experience as beautician_experience
             FROM appointments a
             LEFT JOIN users u ON a.user_id = u.id
             LEFT JOIN users b ON a.beautician_id = b.id
             WHERE ${whereClause}
             LIMIT 1`,
            params
        );
        const appt = rows[0] || null;
        if (!appt) return null;

        // Assigned beautician ki skills (beautician_service_assignments -> services.category)
        let beauticianSkills = [];
        if (appt.beautician_id && Number(appt.beautician_id) > 0) {
            const [skillRows] = await Db_Pool.query(
                `SELECT DISTINCT TRIM(s.category) AS category
                 FROM beautician_service_assignments bsa
                 INNER JOIN services s ON s.id = bsa.service_id
                 WHERE bsa.beautician_id = ? AND bsa.status = 'active'
                   AND s.category IS NOT NULL AND TRIM(s.category) != ''
                 ORDER BY category ASC`,
                [appt.beautician_id]
            );
            beauticianSkills = skillRows.map(r => r.category);
        }

        const cleanPhoto = appt.beautician_image && String(appt.beautician_image).trim()
            ? String(appt.beautician_image).trim()
            : null;
        const expYears = appt.beautician_experience !== null && appt.beautician_experience !== undefined
            ? Number(appt.beautician_experience)
            : 0;

        return {
            ...appt,
            ...normalizeAppointmentCharges(appt),
            beautician_image: cleanPhoto,
            beautician_experience: expYears,
            beautician_skills: beauticianSkills,
            beautician: appt.beautician_id && Number(appt.beautician_id) > 0
                ? {
                    id: appt.beautician_id,
                    name: appt.beautician_name || null,
                    phone: appt.beautician_phone || null,
                    rating: Number(appt.beautician_rating) || 0,
                    profile_pic: cleanPhoto,
                    experience: expYears,
                    skills: beauticianSkills
                }
                : null
        };
    },

    // 8. Generate unique booking ID (e.g. ORD-42BA24)
    generateBookingId: () => {
        const randomHex = crypto.randomBytes(3).toString("hex").toUpperCase();
        return `ORD-${randomHex}`;
    },

    // 9. Generate 6-digit service OTP
    generateServiceOTP: () => {
        return Math.floor(100000 + Math.random() * 900000).toString();
    },

    // 10. Specific slot me booked count check karna (current appointment ko chhod kar)
    getSlotBookedCountExcluding: async (date, city, time, excludeAppointmentId) => {
        const [rows] = await Db_Pool.query(
            `SELECT COUNT(*) as booked_count
             FROM appointments
             WHERE booking_date = ?
               AND city = ?
               AND booking_time = ?
               AND status != 'cancelled'
               AND id != ?`,
            [date, city, time, excludeAppointmentId]
        );
        return rows[0]?.booked_count || 0;
    },

    // 11. Appointment cancel karna (Online / Wallet payment hone par atomic transaction me wallet refund bhi karega)
    cancelAppointment: async (id, userId) => {
        const conn = await Db_Pool.getConnection();
        try {
            await conn.beginTransaction();

            // Row lock lein taaki ek hi booking par double-refund kabhi na ho sake
            const [rows] = await conn.query(
                `SELECT id, booking_id, amount, payment_method, status, refund_status
                 FROM appointments
                 WHERE id = ? AND user_id = ?
                 FOR UPDATE`,
                [id, userId]
            );

            const appt = rows[0];
            if (!appt) {
                await conn.rollback();
                return { error: "Appointment not found", statusCode: 404 };
            }

            const currentStatus = (appt.status || "").toLowerCase();
            if (currentStatus === "completed") {
                await conn.rollback();
                return { error: "Completed appointment cannot be cancelled", statusCode: 400 };
            }
            if (currentStatus === "cancelled") {
                await conn.rollback();
                return { error: "Appointment is already cancelled", statusCode: 400 };
            }

            // Check karein ki payment prepaid (Online / Wallet / Card / UPI / PayU) thi ya COD
            const pm = (appt.payment_method || "").trim().toLowerCase();
            const codMethods = ["", "cash on delivery", "cod", "cash", "pay on service", "pay after service"];
            const isPrepaid = !codMethods.includes(pm);
            const paidAmount = Math.round((Number(appt.amount) || 0) * 100) / 100;
            const currentRefundStatus = (appt.refund_status || "none").toLowerCase();

            let refundedToWallet = false;
            let refundAmount = 0;
            let newRefundStatus = appt.refund_status || "none";

            if (isPrepaid && paidAmount > 0 && currentRefundStatus === "none") {
                refundedToWallet = true;
                refundAmount = paidAmount;
                newRefundStatus = "refunded_wallet";

                // 1. User ke wallet_balance me paise credit karein
                await conn.query(
                    "UPDATE users SET wallet_balance = COALESCE(wallet_balance, 0) + ? WHERE id = ?",
                    [refundAmount, userId]
                );

                // 2. wallet_transactions table me credit passbook entry insert karein
                await conn.query(
                    "INSERT INTO wallet_transactions (user_id, amount, type, reason, reference_id) VALUES (?, ?, 'credit', ?, ?)",
                    [userId, refundAmount, "Refund for cancelled booking", appt.booking_id]
                );

                // 3. Appointment status 'cancelled' aur refund_status 'refunded_wallet' update karein
                await conn.query(
                    "UPDATE appointments SET status = 'cancelled', refund_status = 'refunded_wallet' WHERE id = ? AND user_id = ?",
                    [id, userId]
                );
            } else {
                // COD ya 0 amount booking sirf cancel hogi
                await conn.query(
                    "UPDATE appointments SET status = 'cancelled' WHERE id = ? AND user_id = ?",
                    [id, userId]
                );
            }

            // Updated wallet balance fetch karein
            const [userRows] = await conn.query(
                "SELECT wallet_balance FROM users WHERE id = ? LIMIT 1",
                [userId]
            );
            const updatedWalletBalance = Number(userRows[0]?.wallet_balance) || 0;

            await conn.commit();

            return {
                success: true,
                refunded_to_wallet: refundedToWallet,
                refund_amount: refundAmount,
                refund_status: newRefundStatus,
                wallet_balance: updatedWalletBalance
            };
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    },

    // 12. Appointment reschedule karna (nayi booking_date aur booking_time set karna)
    rescheduleAppointment: async (id, userId, bookingDate, bookingTime) => {
        const [result] = await Db_Pool.query(
            "UPDATE appointments SET booking_date = ?, booking_time = ? WHERE id = ? AND user_id = ?",
            [bookingDate, bookingTime, id, userId]
        );
        return result.affectedRows > 0;
    },

    // 13. Service ID ya normalized Name se active services fetch karna
    findActiveServicesByNamesOrId: async (ids = [], names = []) => {
        const conditions = [];
        const params = [];

        if (ids.length > 0) {
            conditions.push("id IN (?)");
            params.push(ids);
        }

        const cleanNames = names
            .map(n => String(n || "").replace(/\s+/g, " ").trim().toLowerCase())
            .filter(Boolean);

        if (cleanNames.length > 0) {
            // DB me agar kisi service name ke aage/peeche space ya tab (CHAR(9)) ho to use clean karke match karein
            conditions.push("LOWER(TRIM(REPLACE(name, CHAR(9), ''))) IN (?)");
            params.push(cleanNames);
        }
        if (conditions.length === 0) return [];

        const [rows] = await Db_Pool.query(
            `SELECT id, name, price, image FROM services WHERE (${conditions.join(" OR ")}) AND status = 'active'`,
            params
        );
        return rows;
    },

    // 14. Update service & amount of appointment (Prepaid booking se service remove hone par atomic wallet refund bhi karega)
    updateAppointmentServices: async (id, userId, updateData, { refundIfPrepaid = false, removedLabel = "" } = {}) => {
        if (!refundIfPrepaid) {
            const [result] = await Db_Pool.query(
                "UPDATE appointments SET ? WHERE id = ? AND user_id = ?",
                [updateData, id, userId]
            );
            return {
                updated: result.affectedRows > 0,
                refunded_to_wallet: false,
                refund_amount: 0,
                wallet_balance: null
            };
        }

        const conn = await Db_Pool.getConnection();
        try {
            await conn.beginTransaction();

            // Row lock lein taaki concurrent remove calls par double-refund na ho sake
            const [rows] = await conn.query(
                `SELECT id, booking_id, amount, payment_method, status
                 FROM appointments
                 WHERE id = ? AND user_id = ?
                 LIMIT 1 FOR UPDATE`,
                [id, userId]
            );

            const appt = rows[0];
            if (!appt) {
                await conn.rollback();
                return { updated: false, refunded_to_wallet: false, refund_amount: 0, wallet_balance: null };
            }

            const pm = (appt.payment_method || "").trim().toLowerCase();
            const codMethods = ["", "cash on delivery", "cod", "cash", "pay on service", "pay after service"];
            const isPrepaid = !codMethods.includes(pm);

            const oldAmount = Math.round((Number(appt.amount) || 0) * 100) / 100;
            const newAmount = Math.round((Number(updateData.amount) || 0) * 100) / 100;
            const diffAmount = Math.round((oldAmount - newAmount) * 100) / 100;

            await conn.query(
                "UPDATE appointments SET ? WHERE id = ? AND user_id = ?",
                [updateData, id, userId]
            );

            let refundedToWallet = false;
            let refundAmount = 0;

            if (isPrepaid && diffAmount > 0) {
                refundedToWallet = true;
                refundAmount = diffAmount;

                // 1. User ke wallet_balance me removed service ka exact difference credit karein
                await conn.query(
                    "UPDATE users SET wallet_balance = COALESCE(wallet_balance, 0) + ? WHERE id = ?",
                    [refundAmount, userId]
                );

                // 2. wallet_transactions table me credit passbook entry insert karein
                const reason = removedLabel
                    ? `Partial refund for removed service (${removedLabel})`
                    : "Partial refund for removed service";
                await conn.query(
                    "INSERT INTO wallet_transactions (user_id, amount, type, reason, reference_id) VALUES (?, ?, 'credit', ?, ?)",
                    [userId, refundAmount, reason, appt.booking_id]
                );
            }

            const [userRows] = await conn.query(
                "SELECT wallet_balance FROM users WHERE id = ? LIMIT 1",
                [userId]
            );
            const updatedWalletBalance = Number(userRows[0]?.wallet_balance) || 0;

            await conn.commit();

            return {
                updated: true,
                refunded_to_wallet: refundedToWallet,
                refund_amount: refundAmount,
                wallet_balance: updatedWalletBalance
            };
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    },

    // 15. Admin Panel ki `vendor_additional_charges` table aur existing `gst` setting se charges calculate karna
    // Koi extra settings key add nahi ki gayi — exact Admin Panel "Additional Charges" table use hoti hai
    calculateCharges: async ({ subtotal = 0, city = null } = {}) => {
        const cleanSubtotal = Math.max(0, Math.round((Number(subtotal) || 0) * 100) / 100);

        // Existing `gst` setting read karein
        const [gstRows] = await Db_Pool.query(
            "SELECT setting_value FROM settings WHERE setting_key = 'gst' LIMIT 1"
        );
        const gstPercentage = Math.max(0, Number(gstRows[0]?.setting_value) || 0);

        // City ka active vendor find karein (agar city pass hui ho)
        let vendorId = null;
        const cleanCity = city ? String(city).trim() : "";
        if (cleanCity) {
            const [vRows] = await Db_Pool.query(
                `SELECT id FROM vendors
                 WHERE LOWER(TRIM(city)) = LOWER(TRIM(?)) AND status = 'active'
                 ORDER BY id ASC LIMIT 1`,
                [cleanCity]
            );
            vendorId = vRows[0]?.id || null;
        }

        // Active & Approved additional charges fetch karein
        const [chargeRows] = await Db_Pool.query(
            `SELECT id, vendor_id, name, description, amount, target_cities, target_vendor_ids, source_charge_id
             FROM vendor_additional_charges
             WHERE LOWER(status) = 'active' AND LOWER(approval_status) = 'approved'
             ORDER BY id ASC`
        );

        const parseJsonList = (val) => {
            if (!val) return [];
            try {
                const parsed = JSON.parse(val);
                return Array.isArray(parsed) ? parsed : [];
            } catch {
                return [];
            }
        };

        // City/vendor match filter
        const cityLower = cleanCity.toLowerCase();
        const matched = chargeRows.filter(c => {
            const targetCities = parseJsonList(c.target_cities).map(x => String(x).trim().toLowerCase());
            const targetVendors = parseJsonList(c.target_vendor_ids).map(x => String(x).trim());

            if (!cleanCity) {
                // Bina city ke sirf global admin charges ya saari active charges
                return Number(c.vendor_id) === 0;
            }

            if (vendorId && Number(c.vendor_id) === Number(vendorId)) return true;
            if (targetCities.includes("all") || targetCities.includes(cityLower)) return true;
            if (vendorId && targetVendors.includes(String(vendorId))) return true;
            if (Number(c.vendor_id) === 0 && targetCities.length === 0 && targetVendors.length === 0) return true;
            return false;
        });

        // Deduplicate: agar vendor-specific copy (source_charge_id) maujood hai to parent global row double-count na ho
        const overriddenSourceIds = new Set(
            matched
                .map(c => c.source_charge_id)
                .filter(Boolean)
                .map(Number)
        );
        const uniqueCharges = matched.filter(c => !overriddenSourceIds.has(Number(c.id)));

        const additionalCharges = uniqueCharges.map(c => ({
            id: c.id,
            name: c.name,
            description: c.description || "",
            amount: Math.round((Number(c.amount) || 0) * 100) / 100
        }));

        const additionalChargesTotal = Math.round(
            additionalCharges.reduce((sum, c) => sum + c.amount, 0) * 100
        ) / 100;

        const gstAmount = cleanSubtotal > 0 && gstPercentage > 0
            ? Math.round(((cleanSubtotal * gstPercentage) / 100) * 100) / 100
            : 0;

        const totalExtraCharges = Math.round((additionalChargesTotal + gstAmount) * 100) / 100;

        return {
            subtotal: cleanSubtotal,
            city: cleanCity || null,
            additional_charges: additionalCharges,
            additional_charges_total: additionalChargesTotal,
            gst_percentage: gstPercentage,
            gst_amount: gstAmount,
            total_extra_charges: totalExtraCharges,
            estimated_total: Math.round((cleanSubtotal + totalExtraCharges) * 100) / 100
        };
    }
};
