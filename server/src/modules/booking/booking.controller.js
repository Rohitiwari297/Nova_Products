import { asyncHandler } from "../../utils/asyncHandler.js";
import { BookingModel } from "../../models/booking.model.js";
import { AddressModel } from "../../models/address.model.js";
import { UserModel } from "../../models/user.model.js";
import { CatalogModel } from "../../models/catalog.model.js";
import { sendPushToUser } from "../../utils/firebasePush.js";
import { Db_Pool } from "../../config/db_conn.js";

// Master Slots List (1-Hour Interval: 09:00 AM se 06:00 PM start tak, i.e., 09:00 AM - 07:00 PM)
const MASTER_SLOTS = [
    "09:00:00",
    "10:00:00",
    "11:00:00",
    "12:00:00",
    "13:00:00",
    "14:00:00",
    "15:00:00",
    "16:00:00",
    "17:00:00",
    "18:00:00"
];

// Helper: 24hr string ("14:00:00") -> 12hr display ("02:00 PM")
const formatDisplayTime = (timeStr) => {
    const [hours, minutes] = timeStr.split(":");
    let h = parseInt(hours, 10);
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${h.toString().padStart(2, "0")}:${minutes} ${ampm}`;
};

// Helper: Current date & time in IST (Asia/Kolkata)
const getCurrentISTInfo = () => {
    const now = new Date();
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istDate = new Date(now.getTime() + istOffsetMs);
    return {
        todayStr: istDate.toISOString().split("T")[0],
        currentHour: istDate.getUTCHours(),
        currentMinute: istDate.getUTCMinutes()
    };
};

// Helper: Date ko invoice PDF format me convert karna (e.g. "15 Dec 2026, 05:34 pm")
export const formatInvoiceDate = (dateVal) => {
    if (!dateVal) return "";
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return String(dateVal);
    return d.toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
};

// ========================================================
// 1. GET AVAILABLE TIME SLOTS (GET /api/v1/bookings/available-slots)
// ========================================================
export const getAvailableSlots = asyncHandler(async (req, res) => {
    const { date, city } = req.query;

    if (!date || !city) {
        return res.status(400).json({
            success: false,
            message: "Both date (YYYY-MM-DD) and city are required query parameters"
        });
    }

    // Operational city availability check (active cities table me hai ya nahi)
    const cityCheck = await CatalogModel.checkCityAvailability(city);
    if (!cityCheck.isAvailable) {
        return res.status(400).json({
            success: false,
            service_available: false,
            message: `Coming soon! Services are not available in '${String(city).trim()}' yet.`,
            available_cities: cityCheck.availableCities
        });
    }
    const canonicalCity = cityCheck.matchedCity;

    // 1. Get capacity & booked slots (grouped by hour for 1-hour time slots)
    const maxCapacity = await BookingModel.getCityBeauticiansCount(canonicalCity);
    const bookedRows = await BookingModel.getBookedSlotsCount(date, canonicalCity);

    const bookedByHour = {};
    bookedRows.forEach(row => {
        bookedByHour[Number(row.slot_hour)] = row.booked_count;
    });

    // 2. Check if date is Today in IST (disable past hours)
    const { todayStr, currentHour } = getCurrentISTInfo();
    const isToday = todayStr === date;

    // 3. Map 1-hour master slots
    const slots = MASTER_SLOTS.map(timeStr => {
        const [slotHour] = timeStr.split(":").map(Number);
        const endHourStr = `${String(slotHour + 1).padStart(2, "0")}:00:00`;
        const bookedCount = bookedByHour[slotHour] || 0;

        let isAvailable = true;
        let reason = "Available";

        // Capacity check
        if (bookedCount >= maxCapacity) {
            isAvailable = false;
            reason = "Fully booked";
        }

        // Past time check for today (agar current hour already start ho chuka ya guzar gaya ho)
        if (isToday && slotHour <= currentHour) {
            isAvailable = false;
            reason = "Time passed";
        }

        const displayStart = formatDisplayTime(timeStr);
        const displayEnd = formatDisplayTime(endHourStr);

        return {
            time: timeStr,
            end_time: endHourStr,
            slot_duration_minutes: 60,
            display_time: displayStart,
            display_range: `${displayStart} - ${displayEnd}`,
            is_available: isAvailable,
            reason
        };
    });

    res.json({
        success: true,
        date,
        city: canonicalCity,
        slot_duration_minutes: 60,
        total_slots: slots.length,
        available_slots_count: slots.filter(s => s.is_available).length,
        slots
    });
});

// ========================================================
// 2A. GET AVAILABLE COUPONS LIST (GET /api/v1/coupons)
// Active & approved promo codes list karna (optional ?city=...&cart_total=...)
// ========================================================
export const getAvailableCoupons = asyncHandler(async (req, res) => {
    const { city, cart_total } = req.query;
    const orderAmount = cart_total !== undefined && cart_total !== "" ? Number(cart_total) : null;

    const coupons = await BookingModel.getAvailableCoupons(city);

    const formattedCoupons = coupons.map(coupon => {
        const minOrder = Number(coupon.min_order_amount) || 0;
        const discountVal = Number(coupon.discount_amount) || 0;
        const maxDiscount = coupon.max_discount_amount !== null ? Number(coupon.max_discount_amount) : null;

        // Points JSON string ko clean array me parse karna
        let pointsList = [];
        if (coupon.points) {
            try {
                const parsed = JSON.parse(coupon.points);
                if (Array.isArray(parsed)) pointsList = parsed;
            } catch {
                pointsList = [];
            }
        }

        // Agar query me cart_total bheja hai to eligibility aur estimated discount calculate karein
        let isApplicable = true;
        let estimatedDiscount = null;
        let amountNeeded = 0;

        if (orderAmount !== null && !isNaN(orderAmount)) {
            if (orderAmount < minOrder) {
                isApplicable = false;
                estimatedDiscount = 0;
                amountNeeded = Math.round((minOrder - orderAmount) * 100) / 100;
            } else {
                if (coupon.discount_type === "percent") {
                    let disc = (orderAmount * discountVal) / 100;
                    if (maxDiscount !== null) {
                        disc = Math.min(disc, maxDiscount);
                    }
                    estimatedDiscount = Math.round(disc * 100) / 100;
                } else {
                    estimatedDiscount = Math.round(Math.min(discountVal, orderAmount) * 100) / 100;
                }
            }
        }

        return {
            id: coupon.id,
            code: coupon.code,
            title: coupon.title || "",
            subtitle: coupon.subtitle || "",
            points: pointsList,
            discount_type: coupon.discount_type,
            discount_amount: discountVal,
            min_order_amount: minOrder,
            max_discount_amount: maxDiscount,
            expires_at: coupon.expires_at,
            is_applicable: isApplicable,
            estimated_discount: estimatedDiscount,
            amount_needed: amountNeeded
        };
    });

    res.json({
        success: true,
        count: formattedCoupons.length,
        coupons: formattedCoupons
    });
});

// ========================================================
// 2. APPLY COUPON CODE (POST /api/v1/coupons/apply)
// ========================================================
export const applyCoupon = asyncHandler(async (req, res) => {
    const { coupon_code, cart_total, city } = req.body;

    if (!coupon_code) {
        return res.status(400).json({ success: false, message: "Coupon code is required" });
    }

    const orderAmount = Number(cart_total);
    if (isNaN(orderAmount) || orderAmount <= 0) {
        return res.status(400).json({ success: false, message: "A valid positive cart_total is required" });
    }

    const coupon = await BookingModel.findCouponByCode(coupon_code);
    if (!coupon) {
        return res.status(404).json({ success: false, message: "Invalid or inactive coupon code" });
    }

    // Check expiration
    if (coupon.expires_at) {
        const expiry = new Date(coupon.expires_at);
        if (expiry < new Date()) {
            return res.status(400).json({ success: false, message: "This coupon code has expired" });
        }
    }

    // Check minimum order amount
    const minOrder = Number(coupon.min_order_amount) || 0;
    if (orderAmount < minOrder) {
        return res.status(400).json({
            success: false,
            message: `Minimum order amount of ₹${minOrder} required to apply this coupon`
        });
    }

    // Check usage limit
    if (coupon.usage_limit && coupon.used_count >= coupon.usage_limit) {
        return res.status(400).json({ success: false, message: "This coupon has reached its maximum usage limit" });
    }

    // Calculate discount
    let discount = 0;
    const discountVal = Number(coupon.discount_amount);

    if (coupon.discount_type === "percent") {
        discount = (orderAmount * discountVal) / 100;
        if (coupon.max_discount_amount) {
            discount = Math.min(discount, Number(coupon.max_discount_amount));
        }
    } else {
        // Flat discount
        discount = Math.min(discountVal, orderAmount);
    }

    discount = Math.round(discount * 100) / 100;
    const finalAmount = Math.max(0, orderAmount - discount);

    res.json({
        success: true,
        message: "Coupon applied successfully",
        coupon: {
            code: coupon.code,
            title: coupon.title || "",
            subtitle: coupon.subtitle || "",
            discount_type: coupon.discount_type,
            discount_percentage: coupon.discount_type === "percent" ? discountVal : null,
            discount_amount: discount,
            original_amount: orderAmount,
            final_amount: finalAmount
        }
    });
});

// ========================================================
// 3. CREATE APPOINTMENT (POST /api/v1/appointments)
// ========================================================
export const createAppointment = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const {
        address_id,
        address: customAddress,
        city: customCity,
        booking_date,
        booking_time,
        services,
        coupon_code,
        payment_method = "Cash on Delivery",
        customer_name,
        customer_phone
    } = req.body;

    // 1. Validation
    if (!booking_date || !booking_time) {
        return res.status(400).json({
            success: false,
            message: "booking_date (YYYY-MM-DD) and booking_time (HH:MM:SS) are required"
        });
    }

    if (!Array.isArray(services) || services.length === 0) {
        return res.status(400).json({
            success: false,
            message: "services must be a non-empty array of { service_id, quantity }"
        });
    }

    // 2. Fetch User Profile
    const user = await UserModel.findById(userId);
    const clientName = customer_name || user?.name || "Customer";
    const clientPhone = customer_phone || user?.phone || "";

    // 3. Address Resolution
    let finalAddress = customAddress || "";
    let finalCity = customCity || user?.city || "";
    let finalLat = null;
    let finalLng = null;

    if (address_id) {
        const savedAddr = await AddressModel.findByIdAndUserId(address_id, userId);
        if (savedAddr) {
            finalAddress = savedAddr.full_address;
            finalCity = savedAddr.city;
            finalLat = savedAddr.lat;
            finalLng = savedAddr.lng;
        }
    }

    if (!finalAddress || !finalCity) {
        return res.status(400).json({
            success: false,
            message: "Doorstep address and city are required. Please select or add an address."
        });
    }

    // Operational city availability check (non-operational city par Coming Soon message return karega)
    const cityCheck = await CatalogModel.checkCityAvailability(finalCity);
    if (!cityCheck.isAvailable) {
        return res.status(400).json({
            success: false,
            service_available: false,
            message: `Coming soon! This service is not available in '${String(finalCity).trim()}' yet.`,
            available_cities: cityCheck.availableCities
        });
    }
    finalCity = cityCheck.matchedCity;

    // 4. Calculate Services Total & Names (duplicate service_id merge karke clean list banana)
    const mergedServiceMap = new Map();
    services.forEach(item => {
        const sid = Number(item.service_id);
        const qty = Math.max(1, Number(item.quantity) || 1);
        if (sid) {
            mergedServiceMap.set(sid, (mergedServiceMap.get(sid) || 0) + qty);
        }
    });

    const serviceIds = [...mergedServiceMap.keys()];
    if (serviceIds.length === 0) {
        return res.status(400).json({ success: false, message: "Valid service IDs are required" });
    }

    const [dbServices] = await Db_Pool.query(
        "SELECT id, name, price, image, gst_percentage FROM services WHERE id IN (?)",
        [serviceIds]
    );

    const serviceMap = {};
    dbServices.forEach(s => {
        serviceMap[s.id] = s;
    });

    let subtotal = 0;
    const serviceNames = [];
    const bookedServicesList = [];

    for (const [sid, qty] of mergedServiceMap.entries()) {
        const s = serviceMap[sid];
        if (s) {
            const cleanName = normalizeServiceName(s.name);
            const unitPrice = Number(s.price);
            subtotal += unitPrice * qty;
            serviceNames.push(qty > 1 ? `${cleanName} (x${qty})` : cleanName);
            bookedServicesList.push({
                service_id: s.id,
                name: cleanName,
                quantity: qty,
                price: unitPrice,
                image: s.image || null
            });
        }
    }

    if (serviceNames.length === 0) {
        return res.status(400).json({ success: false, message: "None of the selected services exist" });
    }

    const serviceNameStr = serviceNames.join(", ");

    // 5. Apply Coupon (if provided)
    let couponDiscount = 0;
    let validCouponCode = "";

    if (coupon_code) {
        const coupon = await BookingModel.findCouponByCode(coupon_code);
        if (coupon) {
            const minOrder = Number(coupon.min_order_amount) || 0;
            if (subtotal >= minOrder) {
                const discountVal = Number(coupon.discount_amount);
                if (coupon.discount_type === "percent") {
                    couponDiscount = (subtotal * discountVal) / 100;
                    if (coupon.max_discount_amount) {
                        couponDiscount = Math.min(couponDiscount, Number(coupon.max_discount_amount));
                    }
                } else {
                    couponDiscount = Math.min(discountVal, subtotal);
                }
                couponDiscount = Math.round(couponDiscount * 100) / 100;
                validCouponCode = coupon.code;
                await BookingModel.incrementCouponUsage(coupon.id);
            }
        }
    }

    // 5b. Admin Panel ki `vendor_additional_charges` table aur existing `gst` setting se charges calculate karein
    const charges = await BookingModel.calculateCharges({ subtotal, city: finalCity });
    const gstPercentage = charges.gst_percentage;
    const gstAmount = charges.gst_amount;
    const additionalChargesTotal = charges.additional_charges_total;
    const finalAmount = Math.max(
        0,
        Math.round((subtotal + gstAmount + additionalChargesTotal - couponDiscount) * 100) / 100
    );

    // 6. Generate IDs
    const bookingId = BookingModel.generateBookingId();
    const serviceOtp = BookingModel.generateServiceOTP();

    // 7. Insert Appointment
    const appointmentPayload = {
        booking_id: bookingId,
        user_id: userId,
        beautician_id: null, // Vendor khud panel se beautician assign karega (booking par Unassigned rahega)
        service_id: serviceIds[0] || null,
        service_name: serviceNameStr,
        services_json: JSON.stringify(bookedServicesList),
        customer_name: clientName,
        customer_phone: clientPhone,
        booking_date: booking_date,
        booking_time: booking_time,
        amount: finalAmount,
        subtotal: subtotal,
        gst_percentage: gstPercentage,
        gst_amount: gstAmount,
        extra_price: additionalChargesTotal,
        extra_reason: charges.additional_charges.map(c => c.name).join(", "),
        service_extra_price: additionalChargesTotal,
        additional_charges_total: additionalChargesTotal,
        additional_charges_details: JSON.stringify(charges.additional_charges),
        address: finalAddress,
        city: finalCity,
        lat: finalLat,
        lng: finalLng,
        payment_method: payment_method,
        status: "pending",
        otp: serviceOtp,
        coupon_code: validCouponCode,
        coupon_discount: couponDiscount
    };

    const newAppointmentId = await BookingModel.createAppointment(appointmentPayload);
    const appointmentDetails = await BookingModel.getAppointmentDetails(newAppointmentId, userId);

    // Non-blocking push notification & DB notification log
    sendPushToUser({
        userId,
        title: "Booking Confirmed 🌸",
        body: `Your appointment ${bookingId} for ${serviceNameStr} is booked for ${booking_date} at ${formatDisplayTime(booking_time)}.`,
        type: "booking",
        appointmentId: newAppointmentId,
        data: { booking_id: bookingId, status: "pending", type: "appointment_created" }
    }).catch(err => console.error("Booking Push Error:", err.message));

    res.status(201).json({
        success: true,
        message: "Appointment booked successfully!",
        booking: {
            id: newAppointmentId,
            booking_id: bookingId,
            status: "pending",
            otp: serviceOtp,
            booking_date,
            booking_time: formatDisplayTime(booking_time),
            service_name: serviceNameStr,
            services: bookedServicesList,
            customer_name: clientName,
            customer_phone: clientPhone,
            address: finalAddress,
            city: finalCity,
            subtotal,
            coupon_code: validCouponCode,
            coupon_discount: couponDiscount,
            total_amount: finalAmount,
            payment_method
        }
    });
});

// ========================================================
// 4. GET MY APPOINTMENTS (GET /api/v1/appointments)
// ========================================================
export const getMyAppointments = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { status } = req.query; // optional: upcoming, completed, cancelled

    const appointments = await BookingModel.getUserAppointments(userId, status);

    // Services ke ID/Name aur Image hydrate karne ke liye ek batch lookup prepare karein
    const idsToLookup = [];
    const namesToLookup = [];

    appointments.forEach(a => {
        if (a.services_json) {
            try {
                const parsed = JSON.parse(a.services_json);
                if (Array.isArray(parsed)) {
                    parsed.forEach(item => {
                        if (item.image === undefined) {
                            if (item.service_id) idsToLookup.push(item.service_id);
                            else if (item.name) namesToLookup.push(item.name);
                        }
                    });
                }
            } catch {
                // fallback below
            }
        } else if (a.service_name) {
            parseBookedServices(a.service_name).forEach(item => namesToLookup.push(item.name));
        }
    });

    const lookupServices = (idsToLookup.length > 0 || namesToLookup.length > 0)
        ? await BookingModel.findActiveServicesByNamesOrId([...new Set(idsToLookup)], [...new Set(namesToLookup)])
        : [];
    const idLookupMap = {};
    const nameLookupMap = {};
    lookupServices.forEach(s => {
        idLookupMap[s.id] = s;
        nameLookupMap[normalizeServiceName(s.name).toLowerCase()] = s;
    });

    res.json({
        success: true,
        count: appointments.length,
        appointments: appointments.map(a => {
            const { services_json, ...rest } = a;
            return {
                ...rest,
                services: extractAppointmentServices(a, idLookupMap, nameLookupMap),
                formatted_date: a.booking_date ? new Date(a.booking_date).toISOString().split("T")[0] : "",
                formatted_time: a.booking_time ? formatDisplayTime(a.booking_time) : ""
            };
        })
    });
});

// ========================================================
// 5. GET APPOINTMENT DETAILS (GET /api/v1/appointments/:bookingId)
// ========================================================
export const getAppointmentDetails = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { bookingId } = req.params;

    const appointment = await BookingModel.getAppointmentDetails(bookingId, userId);

    if (!appointment) {
        return res.status(404).json({
            success: false,
            message: `Appointment with ID ${bookingId} not found`
        });
    }

    const idsToLookup = [];
    const namesToLookup = [];

    if (appointment.services_json) {
        try {
            const parsed = JSON.parse(appointment.services_json);
            if (Array.isArray(parsed)) {
                parsed.forEach(item => {
                    if (item.image === undefined) {
                        if (item.service_id) idsToLookup.push(item.service_id);
                        else if (item.name) namesToLookup.push(item.name);
                    }
                });
            }
        } catch {
            // fallback below
        }
    } else if (appointment.service_name) {
        parseBookedServices(appointment.service_name).forEach(p => namesToLookup.push(p.name));
    }

    const idLookupMap = {};
    const nameLookupMap = {};
    if (idsToLookup.length > 0 || namesToLookup.length > 0) {
        const lookupServices = await BookingModel.findActiveServicesByNamesOrId(
            [...new Set(idsToLookup)],
            [...new Set(namesToLookup)]
        );
        lookupServices.forEach(s => {
            idLookupMap[s.id] = s;
            nameLookupMap[normalizeServiceName(s.name).toLowerCase()] = s;
        });
    }

    const { services_json, ...rest } = appointment;

    res.json({
        success: true,
        appointment: {
            ...rest,
            services: extractAppointmentServices(appointment, idLookupMap, nameLookupMap),
            formatted_date: appointment.booking_date ? new Date(appointment.booking_date).toISOString().split("T")[0] : "",
            formatted_time: appointment.booking_time ? formatDisplayTime(appointment.booking_time) : ""
        }
    });
});

// ========================================================
// 6. CANCEL APPOINTMENT (POST /api/v1/appointments/:bookingId/cancel)
// Customer apni upcoming/pending appointment cancel kar sakta hai
// ========================================================
export const cancelAppointment = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { bookingId } = req.params;
    const { reason } = req.body || {};

    // 1. Appointment verify karna (ownership check ke sath)
    const appointment = await BookingModel.getAppointmentDetails(bookingId, userId);
    if (!appointment) {
        return res.status(404).json({
            success: false,
            message: `Appointment with ID ${bookingId} not found`
        });
    }

    // 2. Status check: completed ya already cancelled appointment cancel nahi ho sakti
    const currentStatus = (appointment.status || "").toLowerCase();
    if (currentStatus === "completed") {
        return res.status(400).json({
            success: false,
            message: "Completed appointment cannot be cancelled"
        });
    }
    if (currentStatus === "cancelled") {
        return res.status(400).json({
            success: false,
            message: "Appointment is already cancelled"
        });
    }

    // 3. Database me transaction ke sath cancel + wallet refund (agar Online/Wallet payment thi)
    const cancelResult = await BookingModel.cancelAppointment(appointment.id, userId);

    if (cancelResult.error) {
        return res.status(cancelResult.statusCode || 400).json({
            success: false,
            message: cancelResult.error
        });
    }

    const message = cancelResult.refunded_to_wallet
        ? `Appointment cancelled successfully and ₹${cancelResult.refund_amount} refunded to your wallet`
        : "Appointment cancelled successfully";

    // Non-blocking cancellation / wallet refund push notification
    sendPushToUser({
        userId,
        title: "Appointment Cancelled",
        body: cancelResult.refunded_to_wallet
            ? `Your booking ${appointment.booking_id} was cancelled & ₹${cancelResult.refund_amount} has been credited to your wallet.`
            : `Your booking ${appointment.booking_id} has been cancelled.`,
        type: "alert",
        appointmentId: appointment.id,
        data: { booking_id: appointment.booking_id, status: "cancelled", type: "appointment_cancelled" }
    }).catch(err => console.error("Cancel Push Error:", err.message));

    res.json({
        success: true,
        message,
        appointment: {
            id: appointment.id,
            booking_id: appointment.booking_id,
            status: "cancelled",
            cancellation_reason: reason || "Cancelled by customer",
            payment_method: appointment.payment_method,
            refund_status: cancelResult.refund_status,
            refund_amount: cancelResult.refund_amount,
            refunded_to_wallet: cancelResult.refunded_to_wallet,
            wallet_balance: cancelResult.wallet_balance
        }
    });
});

// ========================================================
// 7. RESCHEDULE APPOINTMENT (POST /api/v1/appointments/:bookingId/reschedule)
// Customer apni appointment ki date aur time slot change kar sakta hai
// ========================================================
export const rescheduleAppointment = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { bookingId } = req.params;
    const newDate = req.body.booking_date || req.body.date;
    let newTime = req.body.booking_time || req.body.time;

    // 1. Required fields validation
    if (!newDate || !newTime) {
        return res.status(400).json({
            success: false,
            message: "Both booking_date (YYYY-MM-DD) and booking_time (HH:MM:SS) are required"
        });
    }

    // Agar time "HH:MM" format me aaya hai to ":00" append kar dena
    if (/^\d{2}:\d{2}$/.test(String(newTime).trim())) {
        newTime = `${String(newTime).trim()}:00`;
    }

    // 2. Appointment verify karna
    const appointment = await BookingModel.getAppointmentDetails(bookingId, userId);
    if (!appointment) {
        return res.status(404).json({
            success: false,
            message: `Appointment with ID ${bookingId} not found`
        });
    }

    // 3. Status check: sirf pending/assigned/confirmed/accepted appointments reschedule ho sakti hain
    const nonReschedulable = ["completed", "cancelled", "in_progress", "arrived"];
    if (nonReschedulable.includes((appointment.status || "").toLowerCase())) {
        return res.status(400).json({
            success: false,
            message: `Appointment cannot be rescheduled when status is '${appointment.status}'`
        });
    }

    // 4. Slot capacity check (city ke beauticians count ke hisaab se)
    if (appointment.city) {
        const maxCapacity = await BookingModel.getCityBeauticiansCount(appointment.city);
        const bookedCount = await BookingModel.getSlotBookedCountExcluding(
            newDate,
            appointment.city,
            newTime,
            appointment.id
        );
        if (bookedCount >= maxCapacity) {
            return res.status(400).json({
                success: false,
                message: "Selected time slot is fully booked. Please choose another slot."
            });
        }
    }

    // 5. Database me nayi date aur time update karna
    await BookingModel.rescheduleAppointment(appointment.id, userId, newDate, newTime);

    res.json({
        success: true,
        message: "Appointment rescheduled successfully",
        appointment: {
            id: appointment.id,
            booking_id: appointment.booking_id,
            status: appointment.status,
            booking_date: newDate,
            booking_time: newTime,
            formatted_date: newDate,
            formatted_time: formatDisplayTime(newTime)
        }
    });
});

// Helper: Service name se extra tabs/spaces clean karna
const normalizeServiceName = (name) => {
    return String(name || "").replace(/\s+/g, " ").trim();
};

// Helper: "FACIAL (x2), WAXING" string ko duplicate merge karke [{ name, quantity }] array me convert karna
const parseBookedServices = (serviceNameStr) => {
    if (!serviceNameStr) return [];
    const mergedMap = new Map();

    serviceNameStr
        .split(",")
        .map(part => part.trim())
        .filter(Boolean)
        .forEach(part => {
            const match = part.match(/^(.*)\s+\(x(\d+)\)$/i);
            const rawName = match ? match[1] : part;
            const qty = match ? Number(match[2]) : 1;
            const cleanName = normalizeServiceName(rawName);
            const key = cleanName.toLowerCase();

            if (mergedMap.has(key)) {
                mergedMap.get(key).quantity += qty;
            } else {
                mergedMap.set(key, { name: cleanName, quantity: qty });
            }
        });

    return [...mergedMap.values()];
};

// Helper: Appointment ke liye structured services array (service_id, name, quantity, price, image) nikalna
const extractAppointmentServices = (appointment, idLookupMap = {}, nameLookupMap = {}) => {
    if (appointment.services_json) {
        try {
            const parsed = JSON.parse(appointment.services_json);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed.map(item => {
                    const dbMatch = (item.service_id && idLookupMap[item.service_id]) ||
                        (item.name && nameLookupMap[normalizeServiceName(item.name).toLowerCase()]);
                    return {
                        ...item,
                        image: item.image ?? (dbMatch ? dbMatch.image : null)
                    };
                });
            }
        } catch {
            // Fallback to string parser agar JSON invalid ho
        }
    }

    return parseBookedServices(appointment.service_name).map(item => {
        const dbMatch = nameLookupMap[item.name.toLowerCase()];
        return {
            service_id: dbMatch ? dbMatch.id : null,
            name: dbMatch ? normalizeServiceName(dbMatch.name) : item.name,
            quantity: item.quantity,
            price: dbMatch ? Number(dbMatch.price) : null,
            image: dbMatch ? dbMatch.image : null
        };
    });
};

// ========================================================
// 8. ADD / REMOVE SERVICE IN BOOKED APPOINTMENT
// PATCH /api/v1/appointments/:bookingId/services
// Booked appointment me nayi service add ya existing service remove karna
// ========================================================
export const updateBookedAppointmentServices = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { bookingId } = req.params;
    const { action, service_id, service_name, quantity } = req.body;

    // 1. Input validation
    if (!["add", "remove"].includes(action) || (!service_id && !service_name)) {
        return res.status(400).json({
            success: false,
            message: "Valid action ('add' or 'remove') and service_id (or service_name) are required"
        });
    }

    if (quantity !== undefined && (isNaN(Number(quantity)) || Number(quantity) <= 0)) {
        return res.status(400).json({
            success: false,
            message: "quantity must be a positive number"
        });
    }

    // 2. Appointment verify karna (ownership check ke sath)
    const appointment = await BookingModel.getAppointmentDetails(bookingId, userId);
    if (!appointment) {
        return res.status(404).json({
            success: false,
            message: `Appointment with ID ${bookingId} not found`
        });
    }

    // 3. Status check: sirf upcoming editable appointments me service badal sakte hain
    const lockedStatuses = ["completed", "cancelled", "in_progress", "arrived"];
    if (lockedStatuses.includes((appointment.status || "").toLowerCase())) {
        return res.status(400).json({
            success: false,
            message: `Cannot modify services when appointment status is '${appointment.status}'`
        });
    }

    // 4. Target service database se fetch karna (ID ya normalized name se)
    const matchedServices = service_id
        ? await BookingModel.findActiveServicesByNamesOrId([Number(service_id)], [])
        : await BookingModel.findActiveServicesByNamesOrId([], [service_name]);
    const targetService = matchedServices[0];
    if (!targetService) {
        return res.status(404).json({
            success: false,
            message: `Active service '${service_id || service_name}' not found`
        });
    }

    const targetCleanName = normalizeServiceName(targetService.name);

    // 5. Existing booked services ko structured format me load karna (aur purane duplicates merge karna)
    let currentList = [];
    if (appointment.services_json) {
        try {
            const parsed = JSON.parse(appointment.services_json);
            if (Array.isArray(parsed)) currentList = parsed;
        } catch {
            currentList = [];
        }
    }

    if (currentList.length === 0) {
        const parsedNames = parseBookedServices(appointment.service_name);
        const existingDb = await BookingModel.findActiveServicesByNamesOrId([], parsedNames.map(p => p.name));
        const dbNameMap = {};
        existingDb.forEach(s => {
            dbNameMap[normalizeServiceName(s.name).toLowerCase()] = s;
        });

        currentList = parsedNames.map(item => {
            const matched = dbNameMap[item.name.toLowerCase()];
            return {
                service_id: matched ? matched.id : null,
                name: matched ? normalizeServiceName(matched.name) : item.name,
                quantity: item.quantity,
                price: matched ? Number(matched.price) : 0,
                image: matched ? matched.image : null
            };
        });
    }

    // Target service ko ID ya normalized name se dhoondhna
    const existingIndex = currentList.findIndex(s =>
        (s.service_id && Number(s.service_id) === Number(targetService.id)) ||
        normalizeServiceName(s.name).toLowerCase() === targetCleanName.toLowerCase()
    );

    if (action === "add") {
        const addQty = Number(quantity) || 1;
        if (existingIndex >= 0) {
            currentList[existingIndex].service_id = targetService.id;
            currentList[existingIndex].name = targetCleanName;
            currentList[existingIndex].price = Number(targetService.price);
            currentList[existingIndex].image = targetService.image || null;
            currentList[existingIndex].quantity += addQty;
        } else {
            currentList.push({
                service_id: targetService.id,
                name: targetCleanName,
                quantity: addQty,
                price: Number(targetService.price),
                image: targetService.image || null
            });
        }
    } else if (action === "remove") {
        if (existingIndex < 0) {
            return res.status(404).json({
                success: false,
                message: `'${targetCleanName}' is not present in this appointment`
            });
        }

        const removeQty = quantity !== undefined ? Number(quantity) : currentList[existingIndex].quantity;
        if (removeQty < currentList[existingIndex].quantity) {
            currentList[existingIndex].quantity -= removeQty;
        } else {
            currentList.splice(existingIndex, 1);
        }

        // Kam se kam 1 service booking me rehni chahiye
        if (currentList.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Cannot remove the last service. Please cancel the appointment instead."
            });
        }
    }

    // 6. Sabhi bachi hui services ka fresh price nikal kar subtotal recalculate karna
    const allIds = currentList.map(s => s.service_id).filter(Boolean);
    const allNames = currentList.filter(s => !s.service_id).map(s => s.name);
    const dbServices = await BookingModel.findActiveServicesByNamesOrId(allIds, allNames);

    const idMap = {};
    const nameMap = {};
    dbServices.forEach(s => {
        idMap[s.id] = s;
        nameMap[normalizeServiceName(s.name).toLowerCase()] = s;
    });

    let newSubtotal = 0;
    let firstServiceId = appointment.service_id;

    currentList = currentList.map((item, idx) => {
        const info = (item.service_id && idMap[item.service_id]) || nameMap[normalizeServiceName(item.name).toLowerCase()];
        const unitPrice = info ? Number(info.price) : (Number(item.price) || 0);
        const cleanName = info ? normalizeServiceName(info.name) : normalizeServiceName(item.name);
        const sid = info ? info.id : item.service_id;

        if (idx === 0 && sid) firstServiceId = sid;
        newSubtotal += unitPrice * item.quantity;

        return {
            service_id: sid,
            name: cleanName,
            quantity: item.quantity,
            price: unitPrice,
            image: info ? (info.image || null) : (item.image || null)
        };
    });

    const formattedNames = currentList.map(item =>
        item.quantity > 1 ? `${item.name} (x${item.quantity})` : item.name
    );

    newSubtotal = Math.round(newSubtotal * 100) / 100;

    // 7. Agar pehle se coupon apply tha to naye subtotal par discount recalculate karna
    let newCouponDiscount = 0;
    let appliedCoupon = appointment.coupon_code || "";
    if (appliedCoupon) {
        const coupon = await BookingModel.findCouponByCode(appliedCoupon);
        const minOrder = Number(coupon?.min_order_amount) || 0;
        if (coupon && newSubtotal >= minOrder) {
            const val = Number(coupon.discount_amount);
            newCouponDiscount = coupon.discount_type === "percent"
                ? (newSubtotal * val) / 100
                : Math.min(val, newSubtotal);
            if (coupon.discount_type === "percent" && coupon.max_discount_amount) {
                newCouponDiscount = Math.min(newCouponDiscount, Number(coupon.max_discount_amount));
            }
            newCouponDiscount = Math.round(newCouponDiscount * 100) / 100;
        } else {
            appliedCoupon = "";
            newCouponDiscount = 0;
        }
    }

    const newServiceNameStr = formattedNames.join(", ");
    const gstAmount = Number(appointment.gst_amount) || 0;
    const additionalChargesTotal = Number(appointment.additional_charges_total) || 0;
    const newFinalAmount = Math.max(0, Math.round((newSubtotal + gstAmount + additionalChargesTotal - newCouponDiscount) * 100) / 100);

    // 8. Database me appointment update karna (remove par agar prepaid booking hai to exact difference wallet me refund hoga)
    const updateResult = await BookingModel.updateAppointmentServices(
        appointment.id,
        userId,
        {
            service_id: firstServiceId,
            service_name: newServiceNameStr,
            services_json: JSON.stringify(currentList),
            subtotal: newSubtotal,
            coupon_code: appliedCoupon,
            coupon_discount: newCouponDiscount,
            amount: newFinalAmount
        },
        {
            refundIfPrepaid: action === "remove",
            removedLabel: targetCleanName
        }
    );

    const responseMessage = action === "add"
        ? "Service added to appointment"
        : updateResult.refunded_to_wallet
            ? `Service removed from appointment. ₹${updateResult.refund_amount} refunded to your wallet.`
            : "Service removed from appointment";

    res.json({
        success: true,
        message: responseMessage,
        refunded_to_wallet: updateResult.refunded_to_wallet,
        refund_amount: updateResult.refund_amount,
        ...(updateResult.wallet_balance !== null ? { wallet_balance: updateResult.wallet_balance } : {}),
        appointment: {
            id: appointment.id,
            booking_id: appointment.booking_id,
            status: appointment.status,
            service_name: newServiceNameStr,
            services: currentList,
            subtotal: newSubtotal,
            coupon_code: appliedCoupon,
            coupon_discount: newCouponDiscount,
            total_amount: newFinalAmount
        }
    });
});

// ========================================================
// 1B. GET BOOKING CHARGES PREVIEW (GET /api/v1/bookings/charges?subtotal=1529&city=Etawah)
// Admin Panel ki `vendor_additional_charges` table aur existing `gst` setting se breakdown
// ========================================================
export const getBookingCharges = asyncHandler(async (req, res) => {
    const subtotal = Number(req.query.subtotal ?? req.query.amount ?? 0);
    const city = req.query.city || null;
    if (isNaN(subtotal) || subtotal < 0) {
        return res.status(400).json({
            success: false,
            message: "subtotal must be a valid non-negative number"
        });
    }

    const charges = await BookingModel.calculateCharges({ subtotal, city });

    res.json({
        success: true,
        charges
    });
});

// ========================================================
// 9. GET APPOINTMENT BILL & INVOICE (GET /api/v1/appointments/:bookingId/invoice & /bill)
// PDF Invoice format ke hisaab se poora itemized bill JSON return karta hai
// ========================================================
export const getAppointmentInvoice = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { bookingId } = req.params;

    const appointment = await BookingModel.getAppointmentDetails(bookingId, userId);
    if (!appointment) {
        return res.status(404).json({
            success: false,
            message: `Appointment with ID ${bookingId} not found`
        });
    }

    // Services ko hydrate karke PDF table rows (description, qty, price, total) banana
    const idsToLookup = [];
    const namesToLookup = [];

    if (appointment.services_json) {
        try {
            const parsed = JSON.parse(appointment.services_json);
            if (Array.isArray(parsed)) {
                parsed.forEach(item => {
                    if (item.image === undefined || item.price === undefined) {
                        if (item.service_id) idsToLookup.push(item.service_id);
                        else if (item.name) namesToLookup.push(item.name);
                    }
                });
            }
        } catch {
            // fallback below
        }
    } else if (appointment.service_name) {
        parseBookedServices(appointment.service_name).forEach(p => namesToLookup.push(p.name));
    }

    const idLookupMap = {};
    const nameLookupMap = {};
    if (idsToLookup.length > 0 || namesToLookup.length > 0) {
        const lookupServices = await BookingModel.findActiveServicesByNamesOrId(
            [...new Set(idsToLookup)],
            [...new Set(namesToLookup)]
        );
        lookupServices.forEach(s => {
            idLookupMap[s.id] = s;
            nameLookupMap[normalizeServiceName(s.name).toLowerCase()] = s;
        });
    }

    const hydratedServices = extractAppointmentServices(appointment, idLookupMap, nameLookupMap);

    const items = hydratedServices.map(s => {
        const qty = Number(s.quantity) || 1;
        const unitPrice = Number(s.price) || 0;
        return {
            service_id: s.service_id || null,
            description: s.name,
            qty,
            price: unitPrice,
            total: Math.round(unitPrice * qty * 100) / 100
        };
    });

    // Additional charges (agar booking me extra charges add hue ho)
    let additionalCharges = [];
    if (appointment.additional_charges_details) {
        try {
            const parsed = JSON.parse(appointment.additional_charges_details);
            if (Array.isArray(parsed)) additionalCharges = parsed;
        } catch {
            additionalCharges = [];
        }
    }

    const subtotal = Number(appointment.subtotal) || items.reduce((sum, i) => sum + i.total, 0);
    const gstPercentage = Number(appointment.gst_percentage) || 0;
    const gstAmount = Number(appointment.gst_amount) || 0;
    const couponDiscount = Number(appointment.coupon_discount) || 0;
    const extraPrice = Number(appointment.extra_price) || 0;
    const additionalChargesTotal = Number(appointment.additional_charges_total) || 0;
    const total = Number(appointment.amount) || Math.max(0, subtotal + gstAmount + extraPrice + additionalChargesTotal - couponDiscount);

    res.json({
        success: true,
        invoice: {
            company: {
                name: "NOVA BEAUTY",
                tagline: "SALON FEEL AT HOME",
                footer_note: "Thank you for choosing Nova Beauty Salon. This is a computer-generated invoice."
            },
            invoice_number: `INV-${appointment.booking_id}`,
            invoice_date: formatInvoiceDate(appointment.created_at),
            invoice_date_iso: appointment.created_at,
            appointment_id: appointment.booking_id,
            booking_date: appointment.booking_date ? new Date(appointment.booking_date).toISOString().split("T")[0] : null,
            booking_time: appointment.booking_time ? formatDisplayTime(appointment.booking_time) : null,
            status: String(appointment.status || "pending").toUpperCase(),
            raw_status: appointment.status || "pending",
            bill_to: {
                name: appointment.customer_name || "Customer",
                address: appointment.address || "",
                city: appointment.city || "",
                phone: appointment.customer_phone || "",
                email: appointment.customer_email || "N/A"
            },
            payment_method: appointment.payment_method || "Cash on Delivery",
            items,
            additional_charges: additionalCharges,
            summary: {
                subtotal: Math.round(subtotal * 100) / 100,
                gst_percentage: gstPercentage,
                gst_amount: Math.round(gstAmount * 100) / 100,
                coupon_code: appointment.coupon_code || "",
                coupon_discount: Math.round(couponDiscount * 100) / 100,
                extra_price: Math.round(extraPrice * 100) / 100,
                additional_charges_total: Math.round(additionalChargesTotal * 100) / 100,
                total: Math.round(total * 100) / 100
            }
        }
    });
});