import { asyncHandler } from "../../utils/asyncHandler.js";
import { ReviewModel } from "../../models/review.model.js";

// ========================================================
// 1. ADD / SUBMIT REVIEW (POST /api/v1/reviews, /appointments/:bookingId/rate, /orders/:id/rate)
// Customer completed service appointment ya delivered product order ko 1-5 rating & review de sakta hai
// ========================================================
export const addReview = asyncHandler(async (req, res) => {
    const userId = req.user.id;

    // Booking/Order ID params se ya body se le sakte hain
    const identifier = req.params.bookingId || req.params.id || req.body.booking_id || req.body.order_id;
    const rawRating = req.body.rating;
    const reviewText = req.body.review_text ?? req.body.review ?? req.body.comment ?? "";

    if (!identifier) {
        return res.status(400).json({
            success: false,
            message: "booking_id (or order_id) is required"
        });
    }

    const rating = Number(rawRating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({
            success: false,
            message: "rating must be an integer between 1 and 5"
        });
    }

    // Type auto-detect karna: URL path, explicit type, ya 'PRD-' prefix se
    let targetType = (req.body.type || "").toLowerCase();
    if (!targetType) {
        if (req.baseUrl.includes("/orders") || String(identifier).toUpperCase().startsWith("PRD-")) {
            targetType = "product";
        } else {
            targetType = "appointment";
        }
    }

    if (!["appointment", "product"].includes(targetType)) {
        return res.status(400).json({
            success: false,
            message: "type must be either 'appointment' or 'product'"
        });
    }

    const cleanReviewText = String(reviewText).trim() || null;

    const result = targetType === "product"
        ? await ReviewModel.submitProductOrderReview({
            orderIdentifier: identifier,
            userId,
            rating,
            reviewText: cleanReviewText
        })
        : await ReviewModel.submitAppointmentReview({
            bookingIdentifier: identifier,
            userId,
            rating,
            reviewText: cleanReviewText
        });

    if (result.error) {
        return res.status(result.statusCode || 400).json({
            success: false,
            message: result.error
        });
    }

    res.status(201).json({
        success: true,
        message: "Thank you! Your review has been submitted successfully.",
        review: result.review
    });
});

// ========================================================
// 2. GET REVIEWS LIST (GET /api/v1/reviews)
// Sabhi reviews & rating breakdown fetch karna (?type=appointment|product&service_id=&min_rating=&page=&limit=)
// ========================================================
export const getReviews = asyncHandler(async (req, res) => {
    const {
        type = "appointment",
        service_id,
        service_name,
        product_name,
        beautician_id,
        city,
        min_rating = 1,
        only_with_text,
        page = 1,
        limit = 20
    } = req.query;

    const result = await ReviewModel.getReviews({
        type,
        service_id,
        service_name,
        product_name,
        beautician_id,
        city,
        min_rating,
        only_with_text: only_with_text === "true" || only_with_text === "1",
        page,
        limit
    });

    res.json({
        success: true,
        count: result.reviews.length,
        ...result
    });
});

// ========================================================
// 3. GET TESTIMONIALS (GET /api/v1/testimonials)
// Homepage social proof ke liye 4+ star reviews with text return karta hai
// ========================================================
export const getTestimonials = asyncHandler(async (req, res) => {
    const { city, limit = 10, page = 1 } = req.query;

    const result = await ReviewModel.getReviews({
        type: "appointment",
        city,
        min_rating: 4,
        only_with_text: true,
        page,
        limit
    });

    res.json({
        success: true,
        count: result.reviews.length,
        average_rating: result.summary.average_rating,
        testimonials: result.reviews
    });
});

// ========================================================
// 4. GET MY REVIEWS (GET /api/v1/reviews/my)
// Logged-in customer ke khud ke diye gaye sabhi reviews dekhna
// ========================================================
export const getMyReviews = asyncHandler(async (req, res) => {
    const reviews = await ReviewModel.getUserReviews(req.user.id);

    res.json({
        success: true,
        count: reviews.length,
        reviews
    });
});
