import express from "express";
import {
    getHomeScreen,
    getCities,
    checkCityAvailability,
    getBanners,
    getCategories,
    getServices,
    getServiceById
} from "./catalog.controller.js";

const router = express.Router();

// 0. Home Screen Unified API (Categories, Top/Middle/Bottom Banners, 2 Services per Category, Nearby Services)
router.get("/home", getHomeScreen);

// 1. Operational Cities
router.get("/cities", getCities);

// 1b. Check City Availability (Coming soon check)
router.get("/cities/check", checkCityAvailability);

// 2. Promotional Banners
router.get("/banners", getBanners);

// 3. Service Categories
router.get("/categories", getCategories);

// 4. Services list with filters (?category=...&city=...&search=...&page=...&limit=...)
router.get("/services", getServices);

// 5. Single service details by ID
router.get("/services/:id", getServiceById);

export default router;

