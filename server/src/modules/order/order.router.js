import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import {
    placeProductOrder,
    getProductOrders,
    trackProductOrder,
    getProductOrderById,
    getProductOrderInvoice
} from "./order.controller.js";
import { addReview } from "../review/review.controller.js";

const router = express.Router();

// Sabhi product order endpoints ke liye customer JWT authentication zaroori hai
router.use(verifyToken);

// 1. POST /api/v1/orders - Naya product order place karna
router.post("/", placeProductOrder);

// 2. GET /api/v1/orders - Logged-in user ke sabhi product orders ki list
router.get("/", getProductOrders);

// 3. GET /api/v1/orders/:id/track - Product order ki live tracking & timeline dekhna
router.get("/:id/track", trackProductOrder);

// 4. GET /api/v1/orders/:id - Single product order details
router.get("/:id", getProductOrderById);

// 5. POST /api/v1/orders/:id/rate - Delivered product order ko rating & review dena
router.post("/:id/rate", addReview);

// 6. GET /api/v1/orders/:id/invoice & /bill - Product order ka itemized PDF invoice JSON
router.get("/:id/invoice", getProductOrderInvoice);
router.get("/:id/bill", getProductOrderInvoice);

export default router;
