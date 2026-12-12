import { asyncHandler } from "../../utils/asyncHandler.js";
import { BookingModel } from "../../models/booking.model.js";
import { AddressModel } from "../../models/address.model.js";
import { UserModel } from "../../models/user.model.js";
import { Db_Pool } from "../../config/db_conn.js";

// Master Slots List (09:00 AM se 06:30 PM tak, 30 min interval)
const MASTER_SLOTS = [
    "09:00:00", "09:30:00",
    "10:00:00", "10:30:00",
    "11:00:00", "11:30:00",
    "12:00:00", "12:30:00",
    "13:00:00", "13:30:00",
    "14:00:00", "14:30:00",
    "15:00:00", "15:30:00",
    "16:00:00", "16:30:00",
    "17:00:00", "17:30:00",
    "18:00:00", "18:30:00"
];

// Helper: 24hr string ("14:30:00") -> 12hr display ("02:30 PM")
const formatDisplayTime = (timeStr) => {
    const [hours, minutes] = timeStr.split(":");
    let h = parseInt(hours, 10);
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${h.toString().padStart(2, "0")}:${minutes} ${ampm}`;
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

    // 1. Get capacity & booked slots
    const maxCapacity = await BookingModel.getCityBeauticiansCount(city);
    const bookedRows = await BookingModel.getBookedSlotsCount(date, city);

    const bookedMap = {};
    bookedRows.forEach(row => {
        bookedMap[row.booking_time] = row.booked_count;
    });

    // 2. Check if date is Today (disable past hours)
    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];
    const isToday = todayStr === date;
    const currentHour = now.getHours();
    const currentMinute = now.getMinutes();

    // 3. Map master slots
    const slots = MASTER_SLOTS.map(timeStr => {
        const [slotHour, slotMin] = timeStr.split(":").map(Number);
        const bookedCount = bookedMap[timeStr] || 0;

        let isAvailable = true;
        let reason = "Available";

        // Capacity check
        if (bookedCount >= maxCapacity) {
            isAvailable = false;
            reason = "Fully booked";
        }

        // Past time check for today
        if (isToday) {
            if (slotHour < currentHour || (slotHour === currentHour && slotMin <= currentMinute)) {
                isAvailable = false;
                reason = "Time passed";
            }
        }

        return {
            time: timeStr,
            display_time: formatDisplayTime(timeStr),
            is_available: isAvailable,
            reason
        };
    });

    res.json({
        success: true,
        date,
        city,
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

    // 4. Calculate Services Total & Names
    const serviceIds = services.map(s => s.service_id).filter(Boolean);
    if (serviceIds.length === 0) {
        return res.status(400).json({ success: false, message: "Valid service IDs are required" });
    }

    const [dbServices] = await Db_Pool.query(
        "SELECT id, name, price, gst_percentage FROM services WHERE id IN (?)",
        [serviceIds]
    );

    const serviceMap = {};
    dbServices.forEach(s => {
        serviceMap[s.id] = s;
    });

    let subtotal = 0;
    const serviceNames = [];

    services.forEach(item => {
        const s = serviceMap[item.service_id];
        if (s) {
            const qty = Number(item.quantity) || 1;
            subtotal += Number(s.price) * qty;
            serviceNames.push(qty > 1 ? `${s.name} (x${qty})` : s.name);
        }
    });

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

    const gstPercentage = 0.00;
    const gstAmount = 0.00;
    const finalAmount = Math.max(0, subtotal + gstAmount - couponDiscount);

    // 6. Generate IDs
    const bookingId = BookingModel.generateBookingId();
    const serviceOtp = BookingModel.generateServiceOTP();

    // 7. Insert Appointment
    const appointmentPayload = {
        booking_id: bookingId,
        user_id: userId,
        beautician_id: null,
        service_id: serviceIds[0] || null,
        service_name: serviceNameStr,
        customer_name: clientName,
        customer_phone: clientPhone,
        booking_date: booking_date,
        booking_time: booking_time,
        amount: finalAmount,
        subtotal: subtotal,
        gst_percentage: gstPercentage,
        gst_amount: gstAmount,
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

    res.json({
        success: true,
        count: appointments.length,
        appointments: appointments.map(a => ({
            ...a,
            formatted_date: a.booking_date ? new Date(a.booking_date).toISOString().split("T")[0] : "",
            formatted_time: a.booking_time ? formatDisplayTime(a.booking_time) : ""
        }))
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

    res.json({
        success: true,
        appointment: {
            ...appointment,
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

    // 3. Database me status 'cancelled' update karna
    await BookingModel.cancelAppointment(appointment.id, userId);

    res.json({
        success: true,
        message: "Appointment cancelled successfully",
        appointment: {
            id: appointment.id,
            booking_id: appointment.booking_id,
            status: "cancelled",
            cancellation_reason: reason || "Cancelled by customer",
            refund_status: appointment.refund_status || "none"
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

// Helper: "FACIAL (x2), WAXING" string ko [{ name, qty }] array me convert karna
const parseBookedServices = (serviceNameStr) => {
    if (!serviceNameStr) return [];
    return serviceNameStr
        .split(",")
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => {
            const match = part.match(/^(.*)\s+\(x(\d+)\)$/i);
            if (match) {
                return { name: match[1].trim(), qty: Number(match[2]) };
            }
            return { name: part, qty: 1 };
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
    const { action, service_id, quantity } = req.body;

    // 1. Input validation
    if (!["add", "remove"].includes(action) || !service_id) {
        return res.status(400).json({
            success: false,
            message: "Valid action ('add' or 'remove') and service_id are required"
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

    // 4. Target service database se fetch karna
    const matchedServices = await BookingModel.findActiveServicesByNamesOrId([Number(service_id)], []);
    const targetService = matchedServices[0];
    if (!targetService) {
        return res.status(404).json({
            success: false,
            message: `Active service with ID ${service_id} not found`
        });
    }

    // 5. Current service_name string ko parse karke add/remove apply karna
    let currentList = parseBookedServices(appointment.service_name);
    const existingIndex = currentList.findIndex(
        s => s.name.toLowerCase() === targetService.name.toLowerCase()
    );

    if (action === "add") {
        const addQty = Number(quantity) || 1;
        if (existingIndex >= 0) {
            currentList[existingIndex].qty += addQty;
        } else {
            currentList.push({ name: targetService.name, qty: addQty });
        }
    } else if (action === "remove") {
        if (existingIndex < 0) {
            return res.status(404).json({
                success: false,
                message: `'${targetService.name}' is not present in this appointment`
            });
        }

        const removeQty = quantity !== undefined ? Number(quantity) : currentList[existingIndex].qty;
        if (removeQty < currentList[existingIndex].qty) {
            currentList[existingIndex].qty -= removeQty;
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

    // 6. Bachi hui sabhi services ka fresh price nikal kar subtotal recalculate karna
    const allNames = currentList.map(s => s.name);
    const dbServices = await BookingModel.findActiveServicesByNamesOrId([], allNames);

    const priceMap = {};
    dbServices.forEach(s => {
        priceMap[s.name.toLowerCase()] = { id: s.id, price: Number(s.price) };
    });

    let newSubtotal = 0;
    let firstServiceId = appointment.service_id;
    const formattedNames = currentList.map((item, idx) => {
        const info = priceMap[item.name.toLowerCase()];
        if (idx === 0 && info) firstServiceId = info.id;
        if (info) newSubtotal += info.price * item.qty;
        return item.qty > 1 ? `${item.name} (x${item.qty})` : item.name;
    });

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
    const newFinalAmount = Math.max(0, Math.round((newSubtotal + gstAmount - newCouponDiscount) * 100) / 100);

    // 8. Database me appointment update karna
    await BookingModel.updateAppointmentServices(appointment.id, userId, {
        service_id: firstServiceId,
        service_name: newServiceNameStr,
        subtotal: newSubtotal,
        coupon_code: appliedCoupon,
        coupon_discount: newCouponDiscount,
        amount: newFinalAmount
    });

    res.json({
        success: true,
        message: action === "add" ? "Service added to appointment" : "Service removed from appointment",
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