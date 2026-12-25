import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import {
    getAvailableSlots,
    getBookingCharges,
    getAvailableCoupons,
    applyCoupon,
    createAppointment,
    getMyAppointments,
    getAppointmentDetails,
    cancelAppointment,
    rescheduleAppointment,
    updateBookedAppointmentServices,
    getAppointmentInvoice
} from "./booking.controller.js";
import { addReview } from "../review/review.controller.js";

const router = express.Router();

// 1. GET /api/v1/bookings/available-slots (Public/Protected: date & city slots)
router.get("/bookings/available-slots", getAvailableSlots);

// 1B. GET /api/v1/bookings/charges?subtotal=1529 (Dynamic Convenience Fee & GST preview)
router.get("/bookings/charges", getBookingCharges);

// 2A. GET /api/v1/coupons (List all active & approved coupons)
router.get("/coupons", getAvailableCoupons);

// 2. POST /api/v1/coupons/apply (Validate & calculate discount)
router.post("/coupons/apply", applyCoupon);

// 3. POST /api/v1/appointments (Book new appointment - Requires Customer JWT)
router.post("/appointments", verifyToken, createAppointment);

// 4. GET /api/v1/appointments (List customer's bookings - Requires Customer JWT)
router.get("/appointments", verifyToken, getMyAppointments);

// 5. GET /api/v1/appointments/:bookingId (Single booking details - Requires Customer JWT)
router.get("/appointments/:bookingId", verifyToken, getAppointmentDetails);

// 6. POST /api/v1/appointments/:bookingId/cancel (Cancel appointment - Requires Customer JWT)
router.post("/appointments/:bookingId/cancel", verifyToken, cancelAppointment);

// 7. POST /api/v1/appointments/:bookingId/reschedule (Reschedule appointment - Requires Customer JWT)
router.post("/appointments/:bookingId/reschedule", verifyToken, rescheduleAppointment);

// 8. PATCH /api/v1/appointments/:bookingId/services (Add or remove service in booked appointment)
router.patch("/appointments/:bookingId/services", verifyToken, updateBookedAppointmentServices);

// 9. POST /api/v1/appointments/:bookingId/rate (Submit rating & review for completed appointment)
router.post("/appointments/:bookingId/rate", verifyToken, addReview);

// 10. GET /api/v1/appointments/:bookingId/invoice & /bill (PDF format Invoice / Bill JSON)
router.get("/appointments/:bookingId/invoice", verifyToken, getAppointmentInvoice);
router.get("/appointments/:bookingId/bill", verifyToken, getAppointmentInvoice);

export default router;
