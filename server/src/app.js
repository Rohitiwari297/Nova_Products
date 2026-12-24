import express from "express";
import cors from "cors";
import path from "path";
import { connectDB } from "./config/db_conn.js";
import { config } from "./config/config.js";
import authRouter from "./modules/auth/auth.router.js";
import catalogRouter from "./modules/catalog/catalog.router.js";
import addressRouter from "./modules/address/address.router.js";
import userRouter from "./modules/user/user.router.js";
import bookingRouter from "./modules/booking/booking.router.js";
import productRouter from "./modules/product/product.router.js";
import cartRouter from "./modules/cart/cart.router.js";
import orderRouter from "./modules/order/order.router.js";
import reviewRouter from "./modules/review/review.router.js";
import walletRouter from "./modules/wallet/wallet.router.js";
import referralRouter from "./modules/referral/referral.router.js";
import notificationRouter from "./modules/notification/notification.router.js";
import beauticianRouter from "./modules/beautician/beautician.router.js";
import { getTestimonials } from "./modules/review/review.controller.js";

const app = express();
app.set("trust proxy", true);

// Database connect karein
connectDB();

// CORS - Sabhi origins aur methods allow karein
app.use(cors({
    origin: "*",
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Uploaded images (profile photos etc.) ko static URL par serve karein
app.use("/uploads", express.static(path.resolve("uploads")));

// Health check endpoint
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Nova Beauty Backend API is running successfully!",
        version: "1.0.0"
    });
});

app.get("/api/v1/health", (req, res) => {
    res.json({ success: true, status: "healthy", timestamp: new Date().toISOString() });
});

// Auth Routes mount karein
app.use("/api/v1/auth", authRouter);

// Catalog & Services Routes mount karein
app.use("/api/v1", catalogRouter);

// Products (Retail Shop) Routes mount karein
app.use("/api/v1/products", productRouter);

// Customer Saved Addresses Routes mount karein
app.use("/api/v1/user/addresses", addressRouter);

// Customer User Profile Routes mount karein
app.use("/api/v1/user", userRouter);

// Cart Routes mount karein
app.use("/api/v1/cart", cartRouter);

// Product Orders & Tracking Routes mount karein
app.use("/api/v1/orders", orderRouter);

// Reviews & Testimonials Routes mount karein
app.use("/api/v1/reviews", reviewRouter);
app.get("/api/v1/testimonials", getTestimonials);

// Customer Wallet & Passbook Routes mount karein
app.use("/api/v1/wallet", walletRouter);

// Referral Share & Bonus Routes mount karein
app.use("/api/v1/referrals", referralRouter);

// Push Notifications & FCM Token Routes mount karein
app.use("/api/v1/notifications", notificationRouter);

// Beauticians (City-wise Profiles & Ratings) Routes mount karein
app.use("/api/v1/beauticians", beauticianRouter);

// Booking, Coupon & Appointment Routes mount karein
app.use("/api/v1", bookingRouter);

// 404 Handler
app.use((req, res) => {
    res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` });
});

export default app;