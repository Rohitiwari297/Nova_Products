import express from "express";
import { verifyToken } from "../../middleware/auth.middleware.js";
import { getWallet } from "./wallet.controller.js";

const router = express.Router();

// Sabhi wallet routes ke liye customer JWT authentication zaroori hai
router.use(verifyToken);

// 1. GET /api/v1/wallet - Wallet balance, summary aur passbook transactions
router.get("/", getWallet);

// 2. GET /api/v1/wallet/transactions - Roadmap alias (Wallet transactions passbook)
router.get("/transactions", getWallet);

export default router;
