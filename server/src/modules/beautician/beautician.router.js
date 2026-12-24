import express from "express";
import { getBeauticians, getBeauticianById } from "./beautician.controller.js";

const router = express.Router();

// 1. GET /api/v1/beauticians?city=Bhind&page=1&limit=20 (City-wise, highest rating first)
router.get("/", getBeauticians);

// 2. GET /api/v1/beauticians/:id (Single beautician profile + recent reviews)
router.get("/:id", getBeauticianById);

export default router;
