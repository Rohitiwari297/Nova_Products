import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import { addReview, getReviews, getMyReviews } from "./review.controller.js";

const router = express.Router();

// 1. GET /api/v1/reviews - Public reviews & rating breakdown (?type=appointment|product&service_id=&min_rating=)
router.get("/", getReviews);

// 2. GET /api/v1/reviews/my - Logged-in customer ke khud ke reviews (Protected)
router.get("/my", verifyToken, getMyReviews);

// 3. POST /api/v1/reviews - Naya review / rating submit karna (Protected)
router.post("/", verifyToken, addReview);

export default router;
